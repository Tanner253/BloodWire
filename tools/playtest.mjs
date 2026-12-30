import { createServer } from 'node:http'
import { once } from 'node:events'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { lstatSync } from 'node:fs'
import { attachGame } from '../game.mjs'
import { sync } from '../hub.mjs'
import { connectGame } from '../web/client.js'

// Only an omitted scenario selects the transport-only check. An empty or
// misspelled scenario would otherwise silently skip the developer's test.
export function scenarioOptions(scenario) {
  if (scenario === undefined) return {keep:[]}
  if (!scenario || typeof scenario !== 'object' ||
      ![Object.prototype,null].includes(Object.getPrototypeOf(scenario)))
    throw Error('Expected a playtest scenario object with keep, prepare or after')
  for (const key of Reflect.ownKeys(scenario)) {
    if (!['keep','prepare','after'].includes(key))
      throw Error('Unknown playtest option '+String(key)+'. Use keep, prepare or after.')
    if (key !== 'keep' && typeof scenario[key] !== 'function')
      throw Error('Playtest '+key+' must be a function')
  }
  const keep = Object.hasOwn(scenario,'keep') ? scenario.keep : []
  if (!Array.isArray(keep) || [...keep].some(key => typeof key !== 'string' ||
      !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key))) throw Error('keep must name public player fields')
  if (new Set(keep).size !== keep.length) throw Error('Duplicate player field in keep')
  if (!keep.length && !scenario.prepare && !scenario.after)
    throw Error('Empty playtest scenario. Provide fields in keep, prepare or after.')
  return {keep:[...keep], prepare:scenario.prepare, after:scenario.after}
}

// Uses the SDK on two loopback sockets. Only transport interruption touches the
// hub directly. Membership, status, acknowledgements and state come from clients.
export async function playtest(rules, scenario, timeoutMs = 8000) {
  const { keep, prepare, after } = scenarioOptions(scenario)
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120000)
    throw Error('Choose a timeout between 1000 and 120000 ms')
  const server = createServer()
  const hub = attachGame(server, rules, {allowTools:false, maxRooms:1, maxClients:3})
  const clients = []
  const phases = {}
  const failures = []
  const pending = new Set()
  let timer, stage = 'joining two players'
  function wait(client, predicate) {
    return new Promise((ok, fail) => {
      function inspect(frame) {
        if (!frame) return
        try {
          // A Promise, even one resolving to false, is truthy.
          if (!sync(predicate(frame))) return
          done()
          ok(frame)
        } catch (e) { done(); fail(e) }
      }
      const off = client.on('frame', inspect)
      function done(){ off(); pending.delete(done) }
      pending.add(done)
      inspect(client.latest)
    })
  }
  try {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const url = 'ws://127.0.0.1:' + server.address().port + '/wire'
    async function connect(name, room) {
      const client = await connectGame({url, name, room, timeoutMs})
      clients.push(client)
      return client
    }
    const observer = await connect('Observer')
    const player = await connect('Runner',observer.room)
    const id = player.id
    const seat = f => f.players.find(p=>p.id===id)
    const until = predicate => wait(player, f=>seat(f) && predicate(seat(f),f))
    function capture(label, frame) {
      const p = seat(frame)
      if (!p || frame.players.length!==2 || !frame.players.some(x=>x.id===observer.id && x.connected))
        throw Error('Room membership changed at '+label)
      const values = Object.fromEntries(keep.map(key => {
        if (!Object.hasOwn(p,key) && label==='before') throw Error('Missing player field '+key)
        return [key,p[key]]
      }))
      phases[label] = {tick:frame.tick, connected:p.connected, values}
      if (label==='before') return
      for (const key of keep) {
        const expected = phases.before.values[key]
        if (!isDeepStrictEqual(expected,values[key]))
          failures.push({phase:label,tick:frame.tick,field:key,expected,actual:values[key],missing:!Object.hasOwn(p,key)})
      }
    }
    async function exercise(){
      const context = {player,observer,until}
      await until((p,f)=>p.ack>0 && f.players.length===2)
      stage = 'preparing player state'
      if (prepare && await prepare(context) === false) throw Error('Playtest prepare returned false')
      if (pending.size) throw Error('Await until() in prepare before returning')
      const before = player.latest
      capture('before',before)
      const ack = seat(before).ack
      stage = 'waiting for the other client to see the disconnect'
      const offline = wait(observer, f=>f.tick>before.tick && seat(f)?.connected===false)
      hub.rooms.get(observer.room).members.get(id).ws.terminate()
      const away = await offline
      capture('offline',away)
      stage = 'reconnecting and acknowledging fresh input'
      const back = await wait(observer, f=>f.tick>away.tick && seat(f)?.connected && seat(f).ack>ack)
      capture('returned',back)
      await until((p,f)=>f.tick>=back.tick && p.connected && p.ack>ack)
      if (player.id!==id || player.room!==observer.room) throw Error('Reconnect created a new seat or room')
      stage = 'checking the resumed game'
      if (after && await after(context) === false) throw Error('Playtest after returned false')
      if (pending.size) throw Error('Await until() in after before returning')
      const end = await until((p,f)=>f.tick>=back.tick+6 && p.connected && p.ack>seat(back).ack)
      capture('after',end)
      return {ok:failures.length===0, id, phases, failures}
    }
    return await Promise.race([exercise(),new Promise((_,fail)=>{
      timer=setTimeout(()=>fail(Error('Timed out while '+stage)),timeoutMs)
    })])
  } finally {
    clearTimeout(timer)
    for (const unsubscribe of pending) unsubscribe()
    for (const client of clients) client.close()
    server.close()
    await hub.close()
  }
}

export async function loadPlaytest(folder) {
  const file = name=>pathToFileURL(resolve(folder,name))
  const {default:rules} = await import(file('game.mjs'))
  const test = file('playtest.mjs')
  let scenario
  if (lstatSync(test,{throwIfNoEntry:false})) {
    scenario = (await import(test)).default
    if (scenario === undefined) throw Error('playtest.mjs requires a default export with keep, prepare or after')
  }
  return {rules,scenario}
}

export async function playtestCLI(args) {
  if (args.includes('--help')) return console.log('bloodwire playtest trusted-game-folder [--json] [--timeout-ms 8000]')
  const {values, positionals} = parseArgs({args,allowPositionals:true,
    options:{json:{type:'boolean'},'timeout-ms':{type:'string'}}})
  if (positionals.length!==1) throw Error('Choose a trusted game directory. See bloodwire playtest --help.')
  const {rules,scenario} = await loadPlaytest(positionals[0])
  const result = await playtest(rules,scenario,Number(values['timeout-ms'] ?? 8000))
  if (values.json) console.log(JSON.stringify(result))
  else {
    console.log('BloodWire  /  two local clients  /  disconnect '+result.id)
    for (const [phase, {tick,values}] of Object.entries(result.phases))
      console.log('  tick '+String(tick).padStart(4)+'  '+phase.padEnd(9),values)
    const diff=result.failures[0]
    if (diff) console.log('FAIL  '+diff.field+' at tick '+diff.tick+'  expected '+JSON.stringify(diff.expected)+'  got '+(diff.missing?'missing':JSON.stringify(diff.actual)))
    else console.log('PASS  Same room and seat, fresh inputs acknowledged.'+
      (scenario?.keep?.length?' Retained '+scenario.keep.join(', ')+'.':' No custom fields checked.'))
  }
  process.exitCode = result.ok ? 0 : 1
}

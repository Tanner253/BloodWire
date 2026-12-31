import {fork} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {isDeepStrictEqual,parseArgs} from 'node:util'
import {connectGame} from '../web/client.js'
import {sync} from '../hub.mjs'
import {scenarioOptions} from './playtest.mjs'

const usage = 'bloodwire restart-test <trusted-game-folder> [--graceful] [--json] [--timeout-ms 15000]'
const help = usage+'\n'+
  'Run game.mjs in two successive local processes. Requires playtest.mjs with a nonempty keep list.\n'+
  'Default SIGKILL. Use --graceful for a clean stop. Timeout range 1000–120000 ms.\n'+
  'Without a folder, bloodwire restart-test [--graceful] runs the bundled demonstration.'

function options(args) {
  const {values,positionals} = parseArgs({args,allowPositionals:true,options:{
    graceful:{type:'boolean'},json:{type:'boolean'},'timeout-ms':{type:'string'},
  }})
  if (positionals.length!==1 || !positionals[0].trim()) throw Error(usage)
  const raw = values['timeout-ms'] ?? '15000'
  if (!/^\d+$/.test(raw) || Number(raw)<1000 || Number(raw)>120000)
    throw Error('Choose --timeout-ms between 1000 and 120000.')
  return {folder:resolve(positionals[0]),graceful:!!values.graceful,timeoutMs:Number(raw),json:!!values.json}
}

// A scenario runs only in the supervisor. Each game process imports its own
// copy of the trusted rules, so module-scoped state cannot cross the cut.
async function exercise({folder,graceful,timeoutMs}) {
  const mode = graceful ? 'SIGTERM' : 'SIGKILL'
  const report = {ok:false,mode,phases:{},failures:[]}
  const auth = randomBytes(32).toString('hex')
  const key = randomBytes(32).toString('hex')
  const clients = [], views = [new Map(),new Map()], lost = [false,false], resumed = [false,false]
  const waits = new Set()
  const failure = Promise.withResolvers()
  let directory, current, port = 0, stage = 'loading the scenario', replacing = false, finished = false
  let latest, observer, player, room, ids, keep
  const timeout = setTimeout(()=>failure.reject(Error('Timed out after '+timeoutMs+' ms')),timeoutMs)
  const fail = message=>failure.reject(Error(message))
  function active() { if (finished) throw Error('Restart check ended') }

  async function launch(build) {
    active()
    const ready = Promise.withResolvers()
    const child = fork(new URL('./restart-host.mjs',import.meta.url),
      [build,String(port),directory,'project',folder],{
        env:{...process.env,BLOODWIRE_TEST_KEY:auth,BLOODWIRE_RECOVERY_KEY:key},
        windowsHide:true,stdio:['ignore','ignore','ignore','ipc'],execArgv:[],
      })
    const host = current = {child,stopping:false,closed:false}
    host.done = new Promise(done=>child.once('close',(code,signal)=>{
      host.closed = true
      if (!host.stopping) fail('Game host '+build+' exited unexpectedly. Check game.mjs.')
      done({code,signal})
    }))
    child.once('error',err=>fail('Cannot run game host '+build+'. '+err.message))
    child.on('message',msg=>{
      if (msg?.fault) fail('Game host '+build+' failed. '+msg.fault)
      if (msg?.ready) ready.resolve(msg)
    })
    const msg = await ready.promise
    active()
    if (port && port!==msg.ready) throw Error('The replacement bound a different port.')
    port = msg.ready
    if (build==='B') {
      report.restored = {rooms:msg.restoredRooms,seats:msg.restoredSeats}
      if (msg.restoredRooms!==1 || msg.restoredSeats!==2)
        throw Error('Expected the replacement to restore one room and two seats.')
    }
  }

  async function stop(signal) {
    active()
    const {child,done} = current
    current.stopping = true
    if (signal==='SIGTERM' && process.platform==='win32') child.send('stop')
    else child.kill(signal)
    const result = await done
    if (signal==='SIGTERM' ? result.code!==0 : result.signal!=='SIGKILL')
      throw Error('Game host did not stop as requested with '+signal+'.')
  }

  // Only count a tick after both clients have independently received it.
  function onFrame(i,frame) {
    if (!ids || finished || (replacing && !resumed[i])) return
    if (frame.players.length!==2 || !ids.every(id=>frame.players.some(p=>p.id===id && p.connected))) return
    const view = views[i], other = views[1-i]
    if (!other.has(frame.tick)) {
      view.set(frame.tick,frame)
      if (view.size>16) view.delete(view.keys().next().value)
      return
    }
    const pair = other.get(frame.tick)
    other.delete(frame.tick)
    if (!isDeepStrictEqual(frame,pair)) return fail('Clients disagree at tick '+frame.tick+'.')
    if (replacing && !latest) {
      const before = report.phases.before, first = acks(frame)
      if (frame.tick<=before.tick || first.player<before.acks.player || first.observer<before.acks.observer)
        return fail('The first shared snapshot rolled back the tick or acknowledged input.')
    }
    latest = frame
    for (const inspect of waits) inspect()
  }
  async function connect(i,name,code='') {
    const client = await connectGame({url:'ws://127.0.0.1:'+port+'/wire',auth,room:code,name,timeoutMs})
    if (finished) { client.close(); active() }
    clients.push(client)
    client.on('error',message=>fail(name+' connection failed. '+message))
    client.on('status',status=>{
      if (status==='reconnecting') {
        if (!replacing || resumed[i]) return fail('Unexpected disconnect for '+name+'.')
        lost[i] = true
      }
      if (status==='online' && lost[i]) resumed[i] = true
    })
    client.on('frame',frame=>onFrame(i,frame))
    return client
  }
  function wait(predicate) {
    active()
    const result = Promise.withResolvers()
    function inspect() {
      if (!latest) return
      try {
        if (!sync(predicate(latest))) return
        waits.delete(inspect)
        result.resolve(latest)
      } catch (err) {
        waits.delete(inspect)
        result.reject(err)
        failure.reject(err)
      }
    }
    waits.add(inspect)
    inspect()
    result.promise.catch(()=>{}) // A missed await must still fail the check.
    return result.promise
  }
  const seat = (frame,id=ids[1])=>frame.players.find(p=>p.id===id)
  const acks = frame=>({observer:seat(frame,ids[0]).ack,player:seat(frame).ack})
  const fresh = (frame,previous)=>ids.every(id=>seat(frame,id).ack>seat(previous,id).ack)

  function capture(label,frame) {
    if (clients.some((c,i)=>c.id!==ids[i] || c.room!==room || c.status!=='online'))
      throw Error('The original seats or room changed at '+label+'.')
    const p = seat(frame), values = Object.fromEntries(keep.filter(k=>Object.hasOwn(p,k)).map(k=>[k,p[k]]))
    report.phases[label] = {tick:frame.tick,connected:p.connected,acks:acks(frame),values}
    for (const field of keep) {
      const missing = !Object.hasOwn(values,field)
      if (label==='before') {
        if (missing) throw Error('Missing player field '+field+' before restart. Check playtest.mjs keep.')
        continue
      }
      const expected = report.phases.before.values[field]
      if (missing || !isDeepStrictEqual(expected,values[field]))
        report.failures.push({phase:label,tick:frame.tick,field,expected,actual:missing?null:values[field],missing})
    }
  }
  async function runHook(name,hook) {
    if (!hook) return
    const until = predicate=>wait(frame=>{
      const copy = structuredClone(frame)
      return predicate(seat(copy),copy)
    })
    if (await hook({player,observer,until})===false) throw Error('Playtest '+name+' returned false.')
    if (waits.size) throw Error('Await until() in '+name+' before returning.')
    active()
  }
  async function run() {
    if (!existsSync(join(folder,'game.mjs'))) throw Error('Missing game.mjs. Choose a trusted game folder.')
    const file = join(folder,'playtest.mjs')
    if (!existsSync(file)) throw Error('Missing playtest.mjs. Add a default scenario with player fields in keep.')
    const scenario = (await import(pathToFileURL(file))).default
    if (scenario===undefined) throw Error('playtest.mjs requires a default export.')
    const settings = scenarioOptions(scenario)
    keep = settings.keep
    if (!keep.length) throw Error('Restart tests require at least one player field in keep.')
    active()
    stage = 'starting game host A'
    directory = mkdtempSync(join(tmpdir(),'bw-project-'))
    await launch('A')
    stage = 'joining two players and waiting for acknowledged inputs'
    observer = await connect(0,'Observer')
    room = observer.room
    player = await connect(1,'Runner',room)
    ids = [observer.id,player.id]
    if (ids[0]===ids[1]) throw Error('Expected two distinct player seats.')
    await wait(f=>ids.every(id=>seat(f,id).ack>0))
    stage = 'preparing player state'
    await runHook('prepare',settings.prepare)
    // Let an action sent at the end of prepare reach the authority even
    // when the hook did not need to wait for a particular game field.
    const prepared = latest
    const before = await wait(f=>fresh(f,prepared))
    capture('before',before)

    stage = 'replacing the server'
    replacing = true
    latest = null
    for (const view of views) view.clear()
    await stop(mode)
    stage = 'restoring the game on host B'
    await launch('B')
    stage = 'waiting for both original clients to reconnect and acknowledge fresh input'
    const back = await wait(f=>f.tick>before.tick && fresh(f,before))
    capture('returned',back)
    stage = 'checking the resumed game'
    await runHook('after',settings.after)
    const baseline = latest
    const end = await wait(f=>f.tick>=back.tick+6 && fresh(f,baseline))
    capture('after',end)
    stage = 'closing the replacement host'
    for (const client of clients) client.close()
    await stop('SIGTERM')
  }
  try {
    await Promise.race([run(),failure.promise])
    report.ok = report.failures.length===0
  }
  catch (err) {
    report.error = stage+' — '+String(err?.message ?? err).replaceAll(key,'[redacted]').replaceAll(auth,'[redacted]').slice(0,600)
  } finally {
    finished = true
    clearTimeout(timeout)
    waits.clear()
    for (const client of clients) client.close()
    if (current && !current.closed) {
      current.stopping = true
      current.child.kill('SIGKILL')
      await current.done
    }
    if (directory) rmSync(directory,{recursive:true,force:true,maxRetries:3})
  }
  return report
}

function describe(report) {
  console.log('BloodWire  /  '+report.mode+'  /  two local clients')
  for (const [phase,{tick,acks,values}] of Object.entries(report.phases))
    console.log('  tick '+String(tick).padStart(5)+'  '+phase.padEnd(9)+'  acks '+acks.observer+'/'+acks.player,values)
  for (const diff of report.failures)
    console.log('FAIL  '+diff.phase+' tick '+diff.tick+'  '+diff.field+'  expected '+JSON.stringify(diff.expected)+
      '  got '+(diff.missing?'missing':JSON.stringify(diff.actual)))
  if (report.error) console.log('FAIL  '+report.error)
  if (report.ok) console.log('PASS  Both clients reclaimed their seats and acknowledged fresh inputs. Kept fields matched.')
}

export async function restartProjectCLI(args) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(args.includes('--json') ? JSON.stringify({help}) : help)
    return 0
  }
  let config
  try { config = options(args) }
  catch (err) {
    if (args.includes('--json')) console.log(JSON.stringify({ok:false,error:err.message}))
    else console.error(err.message)
    return 2
  }
  // Keep ordinary scenario diagnostics separate from the machine-readable result.
  const previous = {log:console.log,info:console.info,debug:console.debug}
  if (config.json) console.log = console.info = console.debug = console.error
  let report
  try { report = await exercise(config) }
  catch (err) { report = {ok:false,error:'Restart test cleanup failed. '+err.message} }
  finally { if (config.json) Object.assign(console,previous) }
  if (config.json) console.log(JSON.stringify(report))
  else describe(report)
  return report.ok ? 0 : 1
}

import {createServer} from 'node:http'
import {once} from 'node:events'
import {lstatSync, statSync, writeFileSync} from 'node:fs'
import {dirname, resolve} from 'node:path'
import {isDeepStrictEqual, parseArgs} from 'node:util'
import {attachGame} from '../game.mjs'
import {sync} from '../hub.mjs'
import {connectGame} from '../web/client.js'
import {loadPlaytest, scenarioOptions} from './playtest.mjs'

const presets = {clean:[0,0,0], wifi:[80,15,2], mobile:[220,60,12]}
const usage = `bloodwire sweep <trusted-game-folder>
  --players 2,4            Counts to test (default 2 and up to 4, within capacity)
  --profile wifi           Repeat for clean, wifi, mobile, or RTT,jitter,loss
  --seeds 17,31            Unsigned 32-bit seeds (default 17)
  --timeout-ms 8000        Per-case deadline, 1000 to 60000 ms
  --max-recovery-ms 2000   Optional limit until every client confirms recovery
  --max-gap-ms 750         Optional snapshot gap limit for uninterrupted peers
  --json                   Print one JSON report instead of the summary
  --report result.json     Save JSON to a new file
  --junit result.xml       Save JUnit to a new file
By default all three profiles run. Maximum 64 cases. See SWEEP.md.`

function integer(value, label, min, max) {
  if (typeof value==='string' && /^\d+$/.test(value)) value=Number(value)
  if (!Number.isInteger(value) || value<min || value>max)
    throw Error(label+' must be an integer from '+min+' to '+max)
  return value
}

function axis(values, label, convert) {
  if (!Array.isArray(values) || !values.length || values.length>64)
    throw Error(label+' must be a nonempty list with at most 64 entries')
  const result=Array.from(values,convert)
  if (new Set(result.map(v=>v?.name ?? v)).size!==result.length)
    throw Error('Duplicate entry in '+label)
  return result
}

function profile(value) {
  if (typeof value!=='string') throw Error('Expected a network profile')
  const preset=Object.hasOwn(presets,value)
  const parts=preset ? presets[value] : value.split(',')
  if (parts.length!==3) throw Error('Use clean, wifi, mobile or RTT,jitter,loss for --profile')
  const latency=integer(parts[0],'RTT',0,500)
  const jitter=integer(parts[1],'jitter',0,150)
  const loss=integer(parts[2],'loss',0,50)
  return Object.freeze({name:preset ? value : [latency,jitter,loss].join(','),latency,jitter,loss})
}

function matrix(rules, options) {
  if (typeof rules?.move!=='function') throw Error('Provide game rules with move(player,input,dt)')
  const capacity=integer(rules.capacity ?? 8,'Game capacity',2,64)
  for (const key of Object.keys(options)) {
    if (!['players','profiles','seeds','timeoutMs','maxRecoveryMs','maxGapMs'].includes(key))
      throw Error('Unknown sweep option '+key)
  }
  const counts=axis(options.players ?? (capacity===2 ? [2] : [2,Math.min(4,capacity)]),
    'players',v=>integer(v,'players',2,Math.min(16,capacity)))
  const profiles=axis(options.profiles ?? Object.keys(presets),'profiles',profile)
  const seeds=axis(options.seeds ?? [17],'seeds',v=>integer(v,'seed',0,0xffffffff))
  if (counts.length*profiles.length*seeds.length>64) throw Error('Limit the matrix to 64 cases')
  const limits={timeoutMs:integer(options.timeoutMs ?? 8000,'timeout-ms',1000,60000)}
  for (const key of ['maxRecoveryMs','maxGapMs']) {
    if (options[key]!==undefined) limits[key]=integer(options[key],key,1,60000)
  }
  const rows=[]
  for (const players of counts) for (const profile of profiles) for (const seed of seeds)
    rows.push({players,profile,seed})
  return {limits,rows}
}

// A separate Mulberry32 sequence for each seat and transport channel.
// Heartbeats, peers and other rows cannot consume a player's fault samples.
export function transportSchedule(seed) {
  const streams=new Map()
  return function sample(id,channel) {
    const key=id+'/'+channel
    let state=streams.get(key)
    if (state===undefined) {
      state=seed
      for (const c of key) state=Math.imul(state^c.charCodeAt(0),16777619)
    }
    state=(state+0x6D2B79F5)|0
    streams.set(key,state)
    let n=Math.imul(state^(state>>>15),state|1)
    n^=n+Math.imul(n^(n>>>7),n|61)
    return ((n^(n>>>14))>>>0)/4294967296
  }
}

const describe = row=>row.players+' players / '+row.profile.name+' / seed '+row.seed
const message = error=>String(error?.message ?? error).replace(/[\p{Cc}\p{Cs}\ufffe\uffff]/gu,' ').slice(0,320)
const preview = value=>typeof value==='number' || typeof value==='boolean' ? String(value) : '[redacted]'

// A new listener and new room per case. Apply the selected network only once
// all participants have joined. The real hub runs its normal Blood scheduler.
async function exercise(rules, scenario, row, limits) {
  const {players,profile,seed}=row
  const {keep,prepare,after}=scenario
  const started=performance.now()
  const metrics={inputs:0,snapshots:0,dropped:0,stale:0,maxGapMs:0,recoveryMs:null}
  const checks={keep,prepare:!!prepare,after:!!after,confirmed:0,cutTick:null,offlineTick:null,returnedTick:null}
  const result={...row,ok:false,stage:'joining',checks,metrics}
  const server=createServer()
  const clients=[], pending=new Set()
  const abort=new AbortController()
  const failure=Promise.withResolvers()
  const draw=transportSchedule(seed)
  let active=false, room, baseline, faulted=false
  let verifyTick=()=>{}
  const hub=attachGame(server,rules,{
    allowTools:false,maxRooms:1,maxClients:players+1,
    transportRandom(id,channel) {
      if (!active) return 0.5
      // Each delivery consumes one jitter draw and one loss draw.
      if (channel==='input') metrics.inputs+=0.5
      if (channel==='snapshot') metrics.snapshots+=0.5
      return draw(id,channel)
    },
    onFault() {
      faulted=true
      failure.reject(Error('Server rule failed in '+result.stage))
    },
    record(definition) {
      // A short disconnection can fit between two delivered snapshots.
      // Check every authoritative tick, even if the away snapshot is lost.
      // Preserve the original receiver for class-based game definitions.
      const wrapped={}
      for (const hook of ['world','spawn','move','validateAction','action','leave']) {
        if (definition[hook] != null) wrapped[hook]=definition[hook].bind(definition)
      }
      wrapped.tick=ctx=>{
        sync(definition.tick?.(ctx))
        try { verifyTick(ctx) } catch (e) { failure.reject(e) }
      }
      return wrapped
    }
  })

  function waitFor(client,predicate) {
    if (!clients.includes(client) || typeof predicate!=='function')
      throw Error('waitFor requires a participating client and a synchronous predicate')
    const wait=new Promise((ok,fail)=>{
      function inspect(frame) {
        if (!frame) return
        try {
          const p=frame.players.find(p=>p.id===client.id)
          if (!p || !sync(predicate(p,frame))) return
          done()
          ok(frame)
        } catch (e) {done(); fail(e)}
      }
      const off=client.on('frame',inspect)
      function done() {off(); pending.delete(done)}
      pending.add(done)
      inspect(client.latest)
    })
    // A dropped wait with a throwing predicate must still fail the case.
    wait.catch(failure.reject)
    return wait
  }

  function retained(player,tick) {
    if (!player) throw Error('Runner seat disappeared at tick '+tick)
    for (const field of keep) {
      const expected=baseline[field], actual=player[field]
      if (!Object.hasOwn(player,field) || !isDeepStrictEqual(actual,expected)) {
        const observed=Object.hasOwn(player,field) ? preview(actual) : 'missing'
        throw Error(field+' changed at tick '+tick+' (expected '+preview(expected)+', got '+observed+')')
      }
    }
  }

  async function run() {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const url='ws://127.0.0.1:'+server.address().port+'/wire'
    for (let i=0;i<players;i++) {
      abort.signal.throwIfAborted()
      const name=['Observer','Runner'][i] ?? 'Peer '+i
      const client=await connectGame({url,room:clients[0]?.room,name,timeoutMs:limits.timeoutMs})
      if (abort.signal.aborted) { client.close(); return }
      clients.push(client)
      client.on('error',()=>failure.reject(Error(name+' received a server rejection')))
      if (i===1) continue
      let last
      client.on('frame',()=>{
        if (!active) return
        const now=performance.now()
        if (last!==undefined) metrics.maxGapMs=Math.max(metrics.maxGapMs,Math.round(now-last))
        last=now
      })
    }
    const [observer,player]=clients
    const runnerId=player.id
    room=hub.rooms.get(observer.room)
    const ids=clients.map(c=>c.id)
    const {latency,jitter,loss}=profile
    room.network={latency,jitter,loss}
    room.sent=room.dropped=0
    active=true
    result.stage='warmup'
    const warmTick=room.tick
    function progress(frame,acks) {
      return frame.players.length===players && ids.every((id,i)=>
        frame.players.some(p=>p.id===id && p.connected && p.ack>acks[i]))
    }
    const acks=()=>ids.map(id=>room.members.get(id)?.seq ?? 0)
    const first=acks()
    await Promise.all(clients.map(c=>waitFor(c,(_,f)=>f.tick>=warmTick+9 && progress(f,first))))
    const context={
      player,observer,peers:Object.freeze([...clients]),profile,seed,signal:abort.signal,
      waitFor,until:predicate=>waitFor(player,predicate)
    }
    async function hook(name,fn) {
      result.stage=name
      if (fn && await fn(context)===false) throw Error(name+' returned false')
      if (pending.size) throw Error('Await until() and waitFor() in '+name)
      abort.signal.throwIfAborted()
    }
    await hook('prepare',prepare)
    const before=player.latest?.players.find(p=>p.id===runnerId)
    if (!before || !before.connected) throw Error('Runner disconnected before cut')
    baseline=Object.create(null)
    for (const field of keep) {
      if (!Object.hasOwn(before,field)) throw Error('Missing player field '+field)
      baseline[field]=before[field]
    }

    result.stage='recovery'
    const cut=performance.now()
    checks.cutTick=room.tick
    const beforeAck=acks()
    const seat=room.members.get(runnerId)
    const original=seat.ws
    verifyTick=ctx=>{
      const p=ctx.players.find(p=>p.id===runnerId)
      if (p?.connected===false) checks.offlineTick ??= ctx.tick
      else if (checks.offlineTick && p?.ack>beforeAck[1]) checks.returnedTick ??= ctx.tick
      retained(p,ctx.tick)
    }
    original.terminate()
    await Promise.all(clients.map(async c=>{
      await waitFor(c,(_,f)=>checks.returnedTick && f.tick>=checks.returnedTick && progress(f,beforeAck))
      checks.confirmed++
    }))
    metrics.recoveryMs=Math.round(performance.now()-cut)
    if (seat.ws===original || !seat.ws || clients.some((c,i)=>c.id!==ids[i] || c.room!==room.id))
      throw Error('Recovery changed a room or seat')
    await hook('after',after)
    result.stage='settling'
    const final=acks(), finalTick=room.tick+6
    await Promise.all(clients.map(async c=>{
      const frame=await waitFor(c,(_,f)=>f.tick>=finalTick && progress(f,final))
      retained(frame.players.find(p=>p.id===runnerId),frame.tick)
    }))
    if (metrics.recoveryMs>limits.maxRecoveryMs)
      throw Error('Recovery '+metrics.recoveryMs+' ms exceeded '+limits.maxRecoveryMs+' ms')
    if (metrics.maxGapMs>limits.maxGapMs)
      throw Error('Peer gap '+metrics.maxGapMs+' ms exceeded '+limits.maxGapMs+' ms')
    result.stage='passed'
    result.ok=true
  }

  const timer=setTimeout(()=>failure.reject(Error('Timed out after '+limits.timeoutMs+' ms in '+result.stage)),limits.timeoutMs)
  try { await Promise.race([run(),failure.promise]) }
  catch (e) { result.ok=false; result.error=message(e) }
  finally {
    clearTimeout(timer)
    verifyTick=()=>{}
    active=false
    abort.abort()
    for (const unsubscribe of pending) unsubscribe()
    metrics.dropped=room?.dropped ?? 0
    metrics.stale=hub.stats().staleDrops
    for (const client of clients) client.close()
    server.close()
    await hub.close()
    if (faulted && result.ok) Object.assign(result,{ok:false,stage:'shutdown',error:'Server rule failed on shutdown'})
    result.durationMs=Math.round(performance.now()-started)
  }
  return result
}

export async function sweep(rules,scenario,options={}) {
  const validated=scenarioOptions(scenario)
  const {limits,rows}=matrix(rules,options)
  const cases=[]
  for (const row of rows) cases.push(await exercise(rules,validated,row,limits))
  const passed=cases.filter(r=>r.ok).length
  return {ok:passed===cases.length,total:cases.length,passed,failed:cases.length-passed,limits,cases}
}

const escapeXML=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  .replaceAll('"','&quot;').replaceAll("'","&apos;")

export function junit(report) {
  const time=report.cases.reduce((n,c)=>n+c.durationMs,0)/1000
  const xml=['<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuite name="BloodWire" tests="${report.total}" failures="${report.failed}" errors="0" time="${time}">`]
  for (const row of report.cases) {
    xml.push(`  <testcase classname="BloodWire.sweep" name="${escapeXML(describe(row))}" time="${row.durationMs/1000}">`)
    if (!row.ok) xml.push(`    <failure message="${escapeXML(row.stage+' / '+row.error)}"/>`)
    xml.push('  </testcase>')
  }
  return [...xml,'</testsuite>',''].join('\n')
}

export async function sweepCLI(args) {
  if (args.includes('--help') || args.includes('-h')) return console.log(usage)
  const str={type:'string'}
  const {values:v,positionals}=parseArgs({args,allowPositionals:true,options:{
    players:str,profile:{...str,multiple:true},seeds:str,'timeout-ms':str,
    'max-gap-ms':str,'max-recovery-ms':str,json:{type:'boolean'},report:str,junit:str
  }})
  if (positionals.length!==1) throw Error('Choose one trusted game folder. See bloodwire sweep --help.')
  const paths=new Set()
  for (const option of ['report','junit']) {
    if (v[option]===undefined) continue
    const path=resolve(v[option])
    if (!statSync(dirname(path),{throwIfNoEntry:false})?.isDirectory())
      throw Error('Use an existing output directory for --'+option)
    if (!v[option].trim() || paths.has(path) || lstatSync(path,{throwIfNoEntry:false}))
      throw Error('Use a new file for --'+option)
    paths.add(path)
  }
  const {rules,scenario}=await loadPlaytest(positionals[0])
  const report=await sweep(rules,scenario,{
    players:v.players?.split(','),profiles:v.profile,seeds:v.seeds?.split(','),
    timeoutMs:v['timeout-ms'],maxRecoveryMs:v['max-recovery-ms'],maxGapMs:v['max-gap-ms']
  })
  const file={flag:'wx',mode:0o600}
  if (v.report) writeFileSync(v.report,JSON.stringify(report,null,2)+'\n',file)
  if (v.junit) writeFileSync(v.junit,junit(report),file)
  if (v.json) console.log(JSON.stringify(report))
  else {
    for (const row of report.cases) {
      const {recoveryMs,maxGapMs,dropped}=row.metrics
      const detail=row.ok ? `recovered ${recoveryMs} ms / max gap ${maxGapMs} ms / dropped ${dropped}`
        : row.stage+' / '+row.error
      console.log((row.ok?'PASS  ':'FAIL  ')+describe(row)+' / '+detail)
    }
    console.log(report.passed+'/'+report.total+' passed'+(scenario?'':' / no game-specific assertions'))
  }
  process.exitCode=report.ok ? 0 : 1
}

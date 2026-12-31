import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createHistogram, monitorEventLoopDelay } from 'node:perf_hooks'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { attachGame } from '../game.mjs'
import { makeCore } from '../web/core.js'
import { Wire } from '../web/wire.js'

const help = `bloodwire soak [--rooms 4] [--players 4] [--seconds 30] [--cuts 0] [--seed 17]
  One private loopback server. At most 64 rooms, 32 players/room, 256 clients total.
  --seconds N         Timed load, 1–3600 seconds, after a full-roster warm-up
  --cuts N            Abrupt socket cuts per room, at most one per second on average
  --seed N            Unsigned 32-bit seed for seat selection, timing and movement
  --max-gap MS        Maximum active gap between two snapshots
  --max-ack MS        p95 binary input to observed acknowledgement
  --max-recovery MS   Maximum cut to all peers confirming fresh input
  --max-loop MS       p99 event-loop interval, sampled at 10 ms resolution
  --max-rss MIB       Peak sampled process RSS, including clients
  --json              Print one JSON report. See SOAK.md for measurement boundaries.`

const defaults = {rooms:4, players:4, seconds:30, cuts:0, seed:17}
const metrics = {
  'max-gap':['gapMs','max'], 'max-ack':['ackMs','p95'],
  'max-recovery':['recoveryMs','max'], 'max-loop':['loopMs','p99'],
  'max-rss':['resources','rssPeakMiB'],
}
function configure(raw) {
  const options = {...defaults}
  for (const [name,value] of Object.entries(raw)) {
    if (!Object.hasOwn(defaults,name) && !Object.hasOwn(metrics,name)) throw Error('Unknown soak option')
    const n = typeof value==='string' && /^\d+(\.\d+)?$/.test(value) ? Number(value) : value
    if (!Number.isFinite(n) || n<0) throw Error('--'+name+' must be a nonnegative number')
    options[name] = n
  }
  for (const [name,min,max] of [['rooms',1,64],['players',1,32],['seed',0,0xffffffff],
    ['cuts',0,Math.floor(options.seconds)]]) {
    if (!Number.isInteger(options[name]) || options[name]<min || options[name]>max)
      throw Error('--'+name+' must be an integer from '+min+' to '+max)
  }
  if (options.seconds<1 || options.seconds>3600) throw Error('--seconds must be between 1 and 3600')
  if (options.rooms*options.players>256) throw Error('Maximum 256 clients total')
  if (options.cuts && options.players<2) throw Error('Socket cuts require at least two players per room')
  if (!options.cuts && options['max-recovery']!==undefined) throw Error('--max-recovery requires --cuts')
  return options
}

// A small server-owned workload without renderer, pickups or client-owned
// state. The one-time score award would disappear if resume respawned a seat.
const rules = {
  world:room => ({room}),
  spawn:({index}) => ({x:index*2,y:0,steps:0,slot:index,score:0}),
  action({player},name) {
    if (name==='prime') player.score = player.slot+1
  },
  move(player,input,dt) {
    player.x += input.x * 100 * dt
    player.y += input.y * 100 * dt
    if (input.x || input.y) player.steps++
  },
}

const round = n => Math.round(n*1000)/1000
const mib = bytes => round(bytes/1048576)
// HDR percentiles use rounded buckets. Keep exact maxima for hard budgets
// and cap approximate percentiles at the largest actual observation.
const maxima = new WeakMap()
function record(hist,ms) {
  hist.record(Math.max(1,Math.round(ms*1e6)))
  maxima.set(hist,Math.max(ms,maxima.get(hist) ?? 0))
}
function summary(hist) {
  const max = hist.count ? round(maxima.get(hist) ?? hist.max/1e6) : null
  const percentile = p => hist.count ? Math.min(max,round(hist.percentile(p)/1e6)) : null
  return {count:hist.count, p50:percentile(50), p95:percentile(95), p99:percentile(99), max}
}

function schedule(config) {
  let state = config.seed
  const next = () => {
    state = (Math.imul(state,1664525)+1013904223) >>> 0
    return state/4294967296
  }
  const period = config.seconds*1000/Math.max(config.cuts,1)
  return Array.from({length:config.rooms},(_,i)=>({
    index:i+1, peers:[], roster:new Map(), frames:new Map(), started:0, comparisons:0,
    seat:Math.floor(next()*config.players), phase:next()*Math.PI*2,
    offset:150+next()*(period-850), period,
  }))
}

async function exercise(config) {
  const {rooms,players,seconds,seed,cuts} = config
  const result = {ok:false,rooms,players,clients:rooms*players,seed,seconds,
    durationMs:0, snapshots:0, inputs:0, serverFrames:0, comparisons:0,
    plannedCuts:rooms*cuts, completedCuts:0, cutsTruncated:false, cuts:[], errors:[]}
  const groups = schedule(config)
  const peers = []
  const core = makeCore(readFileSync(new URL('../web/wirecore.wasm',import.meta.url)))
  const server = createServer()
  const hub = attachGame(server,rules,{capacity:players,maxRooms:rooms,maxClients:result.clients})
  const loop = monitorEventLoopDelay({resolution:10})
  const gaps = createHistogram(), acks = createHistogram(), recovery = createHistogram()
  let url, active = false, closing = false, start, failure
  const fail = reason => { failure ??= reason }

  function observeCut(room,peer,frame,now) {
    const cut = room.cut
    const seat = frame.players.find(p=>p.id===cut.peer.id)
    if (!seat.connected && peer!==cut.peer) cut.away.add(peer)
    if (seat.connected && cut.fresh && seat.ack>=cut.fresh && seat.steps>cut.steps)
      cut.back.add(peer)
    cut.trace.offlineWitnesses = cut.away.size
    cut.trace.confirmedBy = cut.back.size
    if (cut.back.size===players && cut.away.size===players-1) {
      cut.trace.recoveryMs = round(now-cut.time)
      record(recovery,now-cut.time)
      result.completedCuts++
      room.cut = null
    }
  }

  function observe(room,peer,frame) {
    if (closing || failure) return
    const now = performance.now()
    if (frame.world?.room!==room.code) return fail('Snapshot crossed room boundary')
    if (!Number.isSafeInteger(frame.tick) || frame.tick<=peer.tick) return fail('Invalid snapshot clock')
    peer.tick = frame.tick
    const roster = frame.players
    if (!Array.isArray(roster)) return fail('Missing snapshot roster')
    const me = roster.find(p=>p.id===peer.id)
    const ready = roster.length===players && me?.connected && roster.every(p=>
      p.score===p.slot+1 && p.steps>0 && p.ack>0 && Number.isFinite(p.x) && Number.isFinite(p.y))
    if (!active) { peer.ready = ready; return }
    if (!ready || new Set(roster.map(p=>p.id)).size!==players ||
        roster.some(p=>room.roster.get(p.id)!==p.name))
      return fail('A room lost its roster, movement or server-awarded state')
    if (me.ack<peer.ack || me.steps<peer.steps) return fail('A seat lost acknowledged state')
    peer.ack = me.ack
    peer.steps = me.steps

    // Compare complete same-tick snapshots without keeping a match recording.
    const copy = JSON.stringify(frame)
    const prior = room.frames.get(frame.tick)
    if (prior!==undefined) {
      if (copy!==prior) return fail('Peers disagreed on a same-tick snapshot')
      room.comparisons++
      result.comparisons++
    } else {
      room.frames.set(frame.tick,copy)
      if (room.frames.size>16) room.frames.delete(room.frames.keys().next().value)
    }
    result.snapshots++
    peer.frames++
    if (peer.last!==null) record(gaps,now-peer.last)
    peer.last = now
    if (peer.pending.has(me.ack)) {
      record(acks,now-peer.pending.get(me.ack))
      peer.acks++
      for (const seq of peer.pending.keys()) {
        if (seq>me.ack) break
        peer.pending.delete(seq)
      }
    }
    if (room.cut) observeCut(room,peer,frame,now)
  }

  function join(room,index) {
    const name = 'R'+room.index+'P'+(index+1)
    const wire = new Wire({url,name,room:room.code,core})
    const peer = {wire,index,phase:room.phase+index,tick:-1,frames:0,acks:0,
      ack:0,steps:0,last:null,pending:new Map()}
    room.peers.push(peer)
    peers.push(peer)
    wire.on('error',()=>fail('Server rejected a client'))
      .on('status',status=>{
        if (!closing && status==='reconnecting' && room.cut?.peer!==peer) fail('Unplanned disconnect')
      })
      .on('welcome',msg=>{
        if (closing) return
        if (!msg.binaryInput || !msg.room || !msg.id || (room.code && msg.room!==room.code))
          return fail('Invalid room welcome')
        if (peer.id) {
          const cut = room.cut
          if (msg.id!==peer.id || cut?.peer!==peer || cut.resumed || msg.seq<cut.seq)
            return fail('Resume changed seat or reset the input sequence')
          // A final snapshot may already have been in transit at termination.
          // Exclude only the interval spanning the two socket generations.
          peer.last = null
          cut.resumed = true
          return
        }
        if (room.roster.has(msg.id)) return fail('Duplicate seat')
        room.code = msg.room
        peer.id = msg.id
        room.roster.set(msg.id,name)
        wire.command('action',{name:'prime'})
        wire.input(1,0)
      })
      .on('frame',frame=>observe(room,peer,frame))
      .connect()
  }

  async function waitUntil(test) {
    const deadline = performance.now()+10000
    while (!test()) {
      if (failure || performance.now()>deadline) throw Error(failure || 'Timed out warming up rooms')
      await sleep(10)
    }
  }

  function disconnect(room,now) {
    const peer = room.peers[(room.seat+room.started)%players]
    const member = hub.rooms.get(room.code)?.members.get(peer.id)
    if (!member?.ws || room.cut) return fail('Previous cut did not recover before the next cut')
    const trace = {room:room.index,player:peer.index+1,atMs:round(now-start),
      recoveryMs:null,offlineWitnesses:0,confirmedBy:0}
    if (result.cuts.length<1024) result.cuts.push(trace)
    else result.cutsTruncated = true
    room.started++
    room.cut = {peer,time:now,seq:member.seq,steps:peer.steps,away:new Set(),back:new Set(),trace}
    peer.pending.clear()
    member.ws.terminate()
  }

  function transmit(step) {
    for (const room of groups) {
      const now = performance.now()
      if (room.started<cuts && now-start>=room.offset+room.started*room.period) disconnect(room,now)
      for (const peer of room.peers) {
        const cut = room.cut?.peer===peer ? room.cut : null
        if (cut && !cut.resumed) continue
        const angle = peer.phase + step*0.08
        const sent = performance.now()
        const seq = peer.wire.input(Math.cos(angle),Math.sin(angle),step&3)
        if (!seq || peer.pending.size>=128) return fail('Input backlog exceeded its bound')
        if (cut && !cut.fresh) {
          if (seq<=cut.seq) return fail('No fresh input after reconnect')
          cut.fresh = seq
        }
        result.inputs++
        peer.pending.set(seq,sent)
      }
    }
  }

  try {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    url = 'ws://127.0.0.1:'+server.address().port+'/wire'
    for (const room of groups) join(room,0)
    await waitUntil(()=>groups.every(room=>room.code))
    if (new Set(groups.map(room=>room.code)).size!==rooms) throw Error('Distinct rooms were not allocated')
    for (const room of groups) for (let i=1;i<players;i++) join(room,i)
    await waitUntil(()=>peers.every(peer=>peer.ready))

    const baseline = hub.stats()
    const initial = process.memoryUsage()
    let peak = initial.rss, step = 0
    const cpu = process.cpuUsage()
    loop.enable()
    start = performance.now()
    active = true
    const deadline = start+seconds*1000
    while (!failure && performance.now()<deadline) {
      const next = Math.min(deadline,performance.now()+50)
      transmit(step++)
      if (step%4===0) peak = Math.max(peak,process.memoryUsage.rss())
      await sleep(Math.max(1,Math.ceil(next-performance.now())))
    }
    active = false
    const end = performance.now()
    loop.disable()
    const usage = process.cpuUsage(cpu)
    const final = process.memoryUsage()
    const totals = hub.stats()
    result.durationMs = round(end-start)
    result.serverFrames = totals.frames-baseline.frames
    result.payload = {bytesIn:totals.bytesIn-baseline.bytesIn,bytesOut:totals.bytesOut-baseline.bytesOut}
    result.resources = {
      rssStartMiB:mib(initial.rss),rssEndMiB:mib(final.rss),rssPeakMiB:mib(Math.max(peak,final.rss)),
      heapStartMiB:mib(initial.heapUsed),heapEndMiB:mib(final.heapUsed),
      cpuMs:round((usage.user+usage.system)/1000),
      cpuPercent:round((usage.user+usage.system)/(end-start)/10),
    }
    result.gapMs = summary(gaps)
    result.ackMs = summary(acks)
    result.recoveryMs = summary(recovery)
    result.loopMs = summary(loop)
    result.server = {}
    for (const key of ['faults','rejected','malformed','rateLimited','queueDrops','backpressureDrops','staleDrops']) {
      result.server[key] = totals[key]-baseline[key]
      if (result.server[key]) result.errors.push('Server reported '+key)
    }
    if (failure) result.errors.push(failure)
    if (totals.rooms!==rooms || totals.players!==result.clients || totals.reserved)
      result.errors.push('Final room population mismatch')
    if (result.completedCuts!==result.plannedCuts) result.errors.push('Incomplete cut or unconfirmed recovery')
    if (peers.some(p=>p.frames<2 || !p.acks || !p.last || end-p.last>1000))
      result.errors.push('A client lacked fresh snapshots or acknowledged input')
    if (players>1 && groups.some(room=>!room.comparisons)) result.errors.push('Missing cross-client snapshot comparisons')
    for (const [flag,[key,field]] of Object.entries(metrics)) {
      const n = result[key][field]
      if (config[flag]===undefined) continue
      if (n===null) result.errors.push('--'+flag+' had no samples')
      else if (n>config[flag]) result.errors.push('--'+flag+' exceeded: '+n+' > '+config[flag])
    }
  } catch (error) {
    result.errors.push(failure || error.message)
  } finally {
    closing = true
    loop.disable()
    for (const peer of peers) peer.wire.close()
    await hub.close()
    if (server.listening) await new Promise(done=>server.close(done))
  }
  result.ok = !result.errors.length
  return result
}

export async function runSoak(options = {}) {
  return exercise(configure(options))
}

function describe(r) {
  const lines = [(r.ok?'PASS':'FAIL')+'  '+r.rooms+' rooms × '+r.players+' players / '+r.durationMs+' ms / seed '+r.seed,
    r.snapshots+' client snapshots / '+r.serverFrames+' room snapshots / '+r.inputs+' inputs / '+r.comparisons+' cross-checks',
    r.completedCuts+'/'+r.plannedCuts+' cuts confirmed by every client']
  if (r.resources) {
    for (const key of ['gapMs','ackMs','recoveryMs','loopMs']) {
      const s = r[key]
      if (s.count) lines.push(key+'  p50 '+s.p50+'  p95 '+s.p95+'  p99 '+s.p99+'  max '+s.max+'  n='+s.count)
    }
    lines.push('Process peak sampled RSS '+r.resources.rssPeakMiB+' MiB / CPU '+r.resources.cpuPercent+'%')
  }
  return [...lines,...r.errors].join('\n')
}

export async function soakCLI(args = []) {
  if (args.includes('--help')) { console.log(help); return 0 }
  let config
  try {
    const flags = Object.keys({...defaults,...metrics}).map(name=>[name,{type:'string'}])
    const {values:{json,...options}} = parseArgs({args,options:{
      ...Object.fromEntries(flags),json:{type:'boolean'},
    }})
    config = configure(options)
    const report = await exercise(config)
    console.log(json ? JSON.stringify(report) : describe(report))
    return report.ok ? 0 : 1
  } catch (error) {
    if (args.includes('--json')) console.log(JSON.stringify({ok:false,errors:[error.message]}))
    else console.error('BloodWire soak · '+error.message)
    return config ? 1 : 2
  }
}

if (resolve(process.argv[1] || '') === import.meta.filename) process.exitCode = await soakCLI(process.argv.slice(2))

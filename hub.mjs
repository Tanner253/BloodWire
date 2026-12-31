import { createHash, randomBytes, randomInt } from 'node:crypto'
import { WebSocketServer, WebSocket } from 'ws'
import { readFileSync } from 'node:fs'
import { makeCore } from './web/core.js'
import {openRestart} from './restart.mjs'

const core = makeCore(readFileSync(new URL('./web/wirecore.wasm', import.meta.url)))
const hubPaths = new WeakMap()
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const code = () => Array.from({length:7}, () => alphabet[randomInt(alphabet.length)]).join('')
const clamp = (n,min,max) => Math.max(min,Math.min(max,Number.isFinite(n) ? n : 0))
const sequence = n => Number.isInteger(n) && n > 0 && n <= 0xffffffff
const flat = value => typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value)
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)

// Validate decoded values before they reach application code. JSON.parse can
// produce non-finite numbers. Avoid unbounded recursion and ambiguous keys
// when an application merges a payload into one of its own objects.
function validData(value, depth = 0) {
  if (value === null || flat(value)) return true
  if (depth >= 16 || typeof value !== 'object') return false
  for (const key of Object.keys(value)) {
    if (key === '__proto__' || key === 'prototype' || key === 'constructor') return false
    if (!validData(value[key], depth + 1)) return false
  }
  return true
}

function checkedInteger(name, value, min, max) {
  if (!Number.isInteger(value) || value < min || value > max)
    throw new RangeError(name + ' must be an integer from ' + min + ' to ' + max)
}

export function sync(value) {
  if (value && typeof value.then === 'function') {
    Promise.resolve(value).catch(() => {})
    throw new TypeError('Expected a synchronous hook')
  }
  return value
}

function displayName(room, name, exclude) {
  const taken = n => [...room.members.values()].some(p => p.id !== exclude && p.name === n)
  const clean = [...(name ?? '').replace(/[^\p{L}\p{N}_ -]/gu,'').trim()].slice(0,15).join('') || 'Pilot'
  if (!taken(clean)) return clean
  let i = 2
  while (taken(clean + ' ' + i)) i++
  return clean + ' ' + i
}

// One simulation clock per hub. The caller retains ownership of its HTTP(S)
// server. Authorizers, join metadata and game hooks must all be synchronous.
export function createHub(server, {
  game=shared, recovery, validateSync, capacity=8, bots=0, allowTools=true, allowBots=true,
  path='/wire', snapshotHz=20, graceMs=4500, authorize, onFault, ticketGate,
  maxRooms=32, maxClients=128, maxBufferedBytes=262144, maxQueuedPerClient=128,
  joinTimeoutMs=6000, transportRandom=()=>Math.random(),
  allowOrigin=req => !req.headers.origin || ['http://','https://'].some(p => req.headers.origin === p + req.headers.host),
  joinInfo=() => ({}),
} = {}) {
  if (![10,12,15,20,30,60].includes(snapshotHz)) throw new RangeError('snapshotHz must divide 60 (10, 12, 15, 20, 30 or 60)')
  checkedInteger('capacity',capacity,1,64)
  checkedInteger('maxRooms',maxRooms,1,65535)
  checkedInteger('maxClients',maxClients,1,65535)
  checkedInteger('maxBufferedBytes',maxBufferedBytes,1024,16777216)
  checkedInteger('maxQueuedPerClient',maxQueuedPerClient,1,4096)
  checkedInteger('joinTimeoutMs',joinTimeoutMs,1,120000)
  if (typeof path !== 'string' || !path.startsWith('/')) throw new TypeError('Expected a WebSocket path beginning with /')
  const paths = hubPaths.get(server) ?? new Set()
  if (paths.has(path)) throw new Error('A BloodWire hub already handles this path')
  if (!Number.isFinite(graceMs) || graceMs < 0 || graceMs > 120000) throw new RangeError('graceMs must be between 0 and 120000')
  for (const hook of [game, allowOrigin, joinInfo, authorize, onFault, transportRandom, ticketGate]) {
    if (hook !== undefined && typeof hook !== 'function') throw new TypeError('Expected a function for each hub hook')
  }

  if (recovery !== undefined && (!object(recovery) || game===shared || allowTools || bots))
    throw Error('Recovery requires an authoritative game without bots or development tools.')
  const rooms = new Map()
  let restart, dirty=false, publish=[]
  // All views of the next authoritative state stay private until disk commit.
  // Group rooms due on the same simulation step into a single durable write.
  function commit(){
    if (!restart || restart.stats.recoveryFailed) return
    try {
      restart.save()
      dirty=false
    } catch (error) {
      restart.stats.recoveryFailed=1
      publish=[]
      report(error)
      for(const ws of sockets.clients)finish(ws,1011)
      return
    }
    const ready=publish
    publish=[]
    for (const fn of ready) fn()
  }
  // Keep credentials and account bindings away from room state and game hooks.
  const permits = new WeakMap()
  const sockets = new WebSocketServer({noServer:true, maxPayload:4096, perMessageDeflate:false})
  const started = performance.now()
  const totals = {
    submitsProcessed:0, submitsRejected:0, receiptReplays:0, submitConflicts:0,
    connections:0, rejected:0, authDenied:0, malformed:0, rateLimited:0,
    backpressureDrops:0, staleDrops:0, queueDrops:0, frames:0, bytesIn:0, bytesOut:0, faults:0,
  }
  const {promise:closed,resolve:done} = Promise.withResolvers()
  let closing = false, drainDeadline = null, drainTimer
  function stats() {
    let players = 0, bots = 0, reserved = 0, queued = 0, bufferedBytes = 0
    for (const room of rooms.values()) for (const member of room.members.values()) {
      if (member.bot) bots++
      else if (member.ws) players++
      else reserved++
      queued += member.queue.length
    }
    for (const ws of sockets.clients) bufferedBytes += ws.bufferedAmount
    return {...totals,...restart?.stats, rooms:rooms.size, clients:sockets.clients.size, players, bots, reserved,
      draining:Number(drainDeadline !== null || closing),
      drainRemainingMs:closing || drainDeadline === null ? 0 : Math.max(0,Math.ceil(drainDeadline-performance.now())),
      queued, bufferedBytes, maxRooms, maxClients, uptimeMs:Math.floor(performance.now()-started)}
  }
  function report(error, roomId) {
    totals.faults++
    // Never write application exceptions, request bodies or identifiers to
    // operational logs. Applications may handle their own faults explicitly.
    if (onFault) {
      try { sync(onFault(error, roomId)) } catch {}
    }
  }

  // Close frames get a bounded drain window even if the peer never responds.
  const closingTimers = new WeakMap()
  const stalled = new WeakMap()
  function finish(ws, status) {
    if (ws.readyState !== WebSocket.OPEN) return
    const timer = setTimeout(() => ws.terminate(), 1000)
    timer.unref()
    closingTimers.set(ws, timer)
    ws.close(status)
  }
  function send(ws, data, snapshotBytes=0) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false
    const text = typeof data === 'string' ? data : JSON.stringify(data)
    const bytes = snapshotBytes || Buffer.byteLength(text)
    if (ws.bufferedAmount + bytes > maxBufferedBytes) {
      totals.backpressureDrops++
      // A stale snapshot can be replaced by the next. Reliable notifications
      // should never vanish silently. End that connection instead.
      const since = stalled.get(ws) ?? performance.now()
      stalled.set(ws,since)
      if (!snapshotBytes || bytes > maxBufferedBytes || performance.now()-since >= 2000) finish(ws,1013)
      return false
    }
    if (snapshotBytes) stalled.delete(ws)
    ws.send(text)
    totals.bytesOut += bytes
    return true
  }
  function reject(ws, message) {
    if (ws.readyState !== WebSocket.OPEN) return
    totals.rejected++
    send(ws,{type:'error',message})
    finish(ws,1008)
  }

  function decline(socket, status) {
    totals.rejected++
    socket.on('error',() => socket.destroy())
    socket.end('HTTP/1.1 ' + status + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n', () => socket.destroy())
  }
  function upgrade(req, socket, head) {
    if (req.url !== path) {
      // Leave unrelated protocols to their upgrade listener. If only our
      // hubs are mounted, an unmatched socket has no other owner.
      if (!paths.has(req.url) && server.listenerCount('upgrade') === paths.size) socket.destroy()
      return
    }
    if (closing || restart?.stats.recoveryFailed || sockets.clients.size >= maxClients) return decline(socket,'503 Service Unavailable')
    let allowed = false
    try { allowed = sync(allowOrigin(req)) === true } catch {}
    if (!allowed) return decline(socket,'403 Forbidden')
    sockets.handleUpgrade(req,socket,head,ws => sockets.emit('connection',ws,req))
  }
  function createRoom(restoredId) {
    let id = restoredId ?? code()
    while (rooms.has(id)) id = code()
    const room = {id,tick:0,serial:0,members:new Map(),network:{latency:0,loss:0,jitter:0},
      owner:null,game:null,epoch:0,sent:0,dropped:0}
    function emit(name,data={},to) {
      if (rooms.get(room.id) !== room) return
      if (typeof name !== 'string' || name.length > 48) throw new Error('Invalid event name')
      const text = JSON.stringify({type:'event',name,data,tick:room.tick})
      if (Buffer.byteLength(text) > 8192) throw new RangeError('Event exceeds 8 KiB')
      for (const p of room.members.values()) if (p.ws && (to === undefined || p.id === to)) {
        const peer=p.ws
        if (!restart) send(peer,text)
        else {
          if (publish.length>=maxClients*128) throw Error('Pending event limit reached')
          publish.push(()=>{ if (p.ws===peer && rooms.has(room.id)) send(peer,text) })
        }
      }
    }
    room.game = sync(game({core,emit,room:id,restoring:restoredId!==undefined}))
    rooms.set(id,room)
    return room
  }
  function add(r,name,bot=false) {
    const id = 'p' + ++r.serial
    const m = {id,bot,name:displayName(r,name),token:randomBytes(24).toString('hex'),
      seq:0,x:0,y:0,buttons:0,applied:r.tick,ws:null,expires:Infinity,queue:[],lastFrame:-1}
    const used = new Set([...r.members.values()].map(p => p.index))
    m.index = 0
    while (used.has(m.index)) m.index++
    sync(r.game.join({id,name:m.name,bot,index:m.index}))
    r.members.set(id,m)
    return m
  }
  function release(m) {
    totals.staleDrops += m.queue.length
    m.queue.length = 0
    m.x = m.y = m.buttons = 0
    m.ws = null
    m.expires = performance.now() + graceMs
  }
  function remove(r,m) {
    if (!r.members.delete(m.id)) return
    if (restart) dirty=true
    permits.get(m)?.release()
    permits.delete(m)
    release(m)
    if (r.owner === m.id) r.owner = [...r.members.values()].find(p => p.ws)?.id || null
    // Replacing a host suspends occupied seats. Calling the game's leave
    // hook could liquidate inventory or settle a match that will resume.
    if (!(restart && closing)) sync(r.game.leave(m.id))
  }
  function dispose(r,error) {
    if (!r || !rooms.delete(r.id)) return
    // A game can throw a falsy value. It must still release every client.
    const failed = arguments.length > 1
    if (failed) report(error,r.id)
    for (const m of r.members.values()) {
      if (failed && m.ws) reject(m.ws,'Simulation stopped. Check the game server log.')
      try { remove(r,m) } catch (err) { report(err,r.id) }
    }
    if (drainDeadline !== null && !rooms.size) close()
  }
  function expire(r,now) {
    for (const m of r.members.values()) if (m.expires <= now) remove(r,m)
    if (![...r.members.values()].some(m => !m.bot)) {
      dispose(r)
      return true
    }
    return false
  }

  // Per-seat simulated delivery queues avoid cross-player starvation. A reset,
  // disconnect or seat handoff discards that generation's pending work.
  function deliver(r,m,apply,channel='input') {
    const {latency,jitter,loss} = r.network
    const control = channel === 'control'
    const delay = core.channel(latency,jitter,control ? 0 : loss,
      transportRandom(m.id,channel),transportRandom(m.id,channel))
    if (!control) r.sent++
    if (delay < 0) { r.dropped++; return }
    if (delay === 0) { apply(); return }
    if (m.queue.length >= maxQueuedPerClient) {
      totals.queueDrops++
      if (!control) r.dropped++
      return
    }
    m.queue.push({due:performance.now()+delay,apply})
  }
  function flush(m,now) {
    if (!m.queue.length || m.ws?.readyState !== WebSocket.OPEN) return
    // Detach ready work first so a queued ping can schedule its response
    // without recursively processing the newly added work on this tick.
    const ready = []
    m.queue = m.queue.filter(item => {
      if (item.due > now) return true
      ready.push(item)
      return false
    })
    for (const item of ready) if (m.ws?.readyState === WebSocket.OPEN) item.apply()
  }
  // The receipt belongs to the seat, not the socket. Record the result and
  // gameplay in one image before exposing either. A retry bypasses both
  // hooks, including validation against inventory that may have changed.
  const dropReceipt = new WeakSet()
  function submit(ws,r,m,msg,paused) {
    const {seq,key,name,data} = msg
    if (!sequence(seq) || typeof key !== 'string' || !/^[a-f0-9]{32}$/.test(key) ||
        typeof name !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_.-]{0,47}$/.test(name) ||
        data === undefined || Buffer.byteLength(JSON.stringify(data)) > 2048) {
      totals.malformed++
      return
    }
    const previous = m.receipt
    const fingerprint = createHash('sha256').update(JSON.stringify([name,data])).digest('hex')
    const same = previous?.key === key && previous.fingerprint === fingerprint
    const decision = core.submission(previous?.seq ?? 0,seq,same)
    if (decision===0) {
      totals.submitConflicts++
      send(ws,{type:'receipt',seq,key,tick:r.tick,status:'conflict'})
      return
    }
    if (decision===1) {
      if (paused) return
      let accepted = true
      if (r.game.validateAction) {
        try { accepted = sync(r.game.validateAction(name,data)) === true }
        catch { accepted = false }
      }
      if (accepted) {
        sync(r.game.action(m.id,name,data,r.tick,r.members))
        totals.submitsProcessed++
      } else totals.submitsRejected++
      m.receipt = {seq,key,fingerprint,tick:r.tick,status:accepted?'processed':'rejected'}
    } else totals.receiptReplays++
    const {tick,status} = m.receipt
    const reply = () => {
      if (m.ws !== ws || rooms.get(r.id) !== r) return
      if (dropReceipt.delete(ws)) finish(ws,4001)
      else send(ws,{type:'receipt',seq,key,tick,status})
    }
    if (restart) publish.push(reply)
    else reply()
  }
  function message(ws,r,m,msg) {
    const malformed = () => { totals.malformed++ }
    const valid = () => m.ws === ws && r.members.has(m.id)
    const paused = !!restart && [...r.members.values()].some(p=>p.waiting)
    if (msg.type==='submit' && r.game.supportsSubmit) return submit(ws,r,m,msg,paused)
    if (paused && msg.type!=='ping') return
    if (msg.type==='dropReceipt' && allowTools && r.game.supportsSubmit) {
      dropReceipt.add(ws)
      return
    }
    if (msg.type === 'ping') {
      const time = msg.time
      if (!Number.isFinite(time)) return malformed()
      deliver(r,m,() => deliver(r,m,() => {
        if (valid()) send(ws,{type:'pong',time})
      },'control'),'control')
    } else if (msg.type === 'input') {
      if (!sequence(msg.seq) || !Number.isFinite(msg.x) || !Number.isFinite(msg.y) ||
          (msg.buttons !== undefined && (!Number.isInteger(msg.buttons) || msg.buttons < 0 || msg.buttons > 65535))) return malformed()
      const {seq,x,y,buttons=0} = msg
      deliver(r,m,() => {
        if (!valid() || !core.accept(m.seq,seq)) { totals.staleDrops++; return }
        m.x = clamp(x,-1,1) || 0
        m.y = clamp(y,-1,1) || 0
        m.seq = seq
        m.applied = r.tick
        m.buttons = buttons
      })
    } else if (msg.type === 'sync' && r.game.sync) {
      const {seq,state} = msg
      if (!sequence(seq) || !object(state) || !Object.values(state).every(flat) ||
          JSON.stringify(state).length > 1024 || (validateSync && sync(validateSync(state)) !== true)) return malformed()
      deliver(r,m,() => {
        if (!valid() || !core.accept(m.update || 0,seq)) { totals.staleDrops++; return }
        m.update = seq
        sync(r.game.sync(m.id,state))
      })
    } else if (msg.type === 'action' && r.game.action) {
      if (typeof msg.name !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_.-]{0,47}$/.test(msg.name)
          || Buffer.byteLength(JSON.stringify(msg.data ?? null)) > 2048) return malformed()
      const data = msg.data ?? {}
      if (r.game.validateAction) {
        try {
          if (sync(r.game.validateAction(msg.name,data)) !== true) return malformed()
        } catch { return malformed() }
      }
      sync(r.game.action(m.id,msg.name,data,r.tick,r.members))
    } else if (msg.type === 'rename') {
      if (typeof msg.name !== 'string') return malformed()
      m.name = displayName(r,msg.name,m.id)
    } else if (allowTools && r.owner === m.id) {
      if (msg.type === 'network') {
        r.network = {latency:Math.round(clamp(msg.latency,0,500)),
          loss:Math.round(clamp(msg.loss,0,50)),jitter:Math.round(clamp(msg.jitter,0,150))}
        r.dropped = r.sent = 0
        for (const member of r.members.values()) send(member.ws,{type:'network',network:r.network})
      } else if (allowBots && msg.type === 'bot') {
        if (msg.action === 'add' && r.members.size < capacity) add(r,'Bot',true)
        if (msg.action === 'remove') {
          const bot = [...r.members.values()].reverse().find(p => p.bot && (!msg.id || p.id === msg.id))
          if (bot) remove(r,bot)
        }
      } else if (msg.type === 'reset') {
        r.epoch++
        sync(r.game.reset())
        for (const p of r.members.values()) {
          totals.staleDrops += p.queue.length
          p.queue.length = 0
          p.x = p.y = p.buttons = 0
        }
      }
    }
  }

  sockets.on('connection',(ws,req) => {
    totals.connections++
    let r, m, alive = true, rate = 0, actions = 0, bucket = performance.now()
    const timeout = setTimeout(() => {
      if (!m) { totals.rejected++; finish(ws,1008) }
    },joinTimeoutMs)
    const heartbeat = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return
      if (!alive) { ws.terminate(); return }
      alive = false
      ws.ping()
    },10000)
    ws.on('error',err => {
      if (err.code?.startsWith('WS_ERR_')) totals.malformed++
      ws.terminate()
    })
    ws.on('pong',() => { alive = true })
    ws.on('close',() => {
      clearInterval(heartbeat)
      clearTimeout(timeout)
      clearTimeout(closingTimers.get(ws))
      if (m?.ws !== ws) return
      release(m)
      if (restart && !closing) dirty=true
      if (graceMs === 0) {
        try { expire(r,performance.now()) } catch (err) { dispose(r,err) }
      }
    })

    function malformed() {
      totals.malformed++
      reject(ws,'Invalid message.')
    }
    function seat(msg) {
      if (msg.type !== 'join' || (msg.room != null && typeof msg.room !== 'string') ||
          (msg.name != null && typeof msg.name !== 'string') ||
          (msg.token != null && typeof msg.token !== 'string')) return malformed()
      const key = (msg.room ?? '').trim().toUpperCase()
      const deny = () => { totals.authDenied++; reject(ws,'Room access denied.') }
      if (authorize) {
        let ok = false
        try { ok = sync(authorize({req,room:key,name:msg.name,auth:msg.auth})) === true } catch {}
        if (!ok) return deny()
      }
      let permit, reserved
      if (ticketGate) {
        if (msg.token != null) {
          // A failed resume must never silently allocate a new seat. In
          // ticket mode a live connection cannot be displaced by a copy.
          const room = rooms.get(key)
          reserved = room && [...room.members.values()].find(p => p.token === msg.token)
          if (!reserved || reserved.ws || reserved.expires <= performance.now() ||
              !permits.get(reserved)?.resume(msg.auth)) return deny()
        } else {
          permit = sync(ticketGate(msg.auth,key))
          if (!permit) return deny()
        }
      }
      // Validate metadata before changing a live seat. Bad join metadata or
      // an exception in admission must not tear down an existing match.
      let extra
      try {
        extra = sync(joinInfo(req))
        if (!object(extra) || !validData(extra) ||
            Buffer.byteLength(JSON.stringify(extra)) > Math.min(8192,maxBufferedBytes-512))
          throw new Error('Invalid join metadata')
      } catch {
        totals.faults++
        return reject(ws,'Failed to join game.')
      }
      req = null
      // Check the join, not just the upgrade. A socket may have opened before
      // the drain began. Only a disconnected human can reclaim an existing seat.
      if (drainDeadline !== null) {
        const room = rooms.get(key)
        reserved ??= room && [...room.members.values()].find(p => !p.bot && p.token === msg.token)
        const now = performance.now()
        if (!reserved || reserved.ws || reserved.expires <= now || now >= drainDeadline)
          return reject(ws,'Server is draining. New seats are closed.')
      }
      if (restart && !key && msg.token!=null) return deny()
      if (!key && rooms.size >= maxRooms) return reject(ws,'Server is full. Close an unused room.')
      r = key ? rooms.get(key) : createRoom()
      if (!r || (key && expire(r,performance.now())))
        return reject(ws,'That room has closed. Create a new room or check the code.')
      m = [...r.members.values()].find(p => !p.bot && p.token === msg.token)
      if (reserved && m !== reserved) return deny()
      if (restart && !m && msg.token!=null) return deny()
      if (restart && !m && [...r.members.values()].some(p=>p.waiting))
        return reject(ws,'Match is recovering. Wait for the original players.')
      if (!m) {
        if (r.members.size >= capacity) {
          const bot = [...r.members.values()].reverse().find(p => p.bot)
          if (!bot) return reject(ws,'That room is full.')
          remove(r,bot)
        }
        m = add(r,msg.name)
      } else {
        const previous = m.ws
        release(m)
        // A replaced SDK socket must stop retrying instead of reclaiming
        // the same seat from its successor on every reconnect.
        if (previous) reject(previous,'Session resumed on another connection.')
      }
      m.ws = ws
      if(restart)m.waiting=false
      m.expires = Infinity
      if (permit) {
        permit.commit()
        permits.set(m,permit)
      }
      r.owner ??= m.id
      if (!key && allowBots) {
        for (let i=0; i<Math.min(bots,capacity-1); i++) add(r,'Bot',true)
      }
      clearTimeout(timeout)
      if (restart) {
        commit()
        if (restart.stats.recoveryFailed) return
      }
      send(ws,{...extra,type:'welcome',id:m.id,room:r.id,token:m.token,owner:r.owner===m.id,
        network:r.network,capacity,tickHz:60,snapshotHz,tools:allowTools,binaryInput:!r.game.sync,seq:m.seq,update:m.update || 0,
        submitSeq:r.game.supportsSubmit ? m.receipt?.seq ?? 0 : undefined})
    }

    ws.on('message',(buf,binary) => {
      if (closing || restart?.stats.recoveryFailed || ws.readyState !== WebSocket.OPEN) return
      totals.bytesIn += buf.length
      const now = performance.now()
      if (now - bucket >= 1000) { bucket=now; rate=actions=0 }
      if (++rate > 200) { totals.rateLimited++; return reject(ws,'Too many messages.') }
      let msg
      if (binary) {
        const input = m && core.unpack(buf)
        if (!input) return malformed()
        m.binaryInputs = (m.binaryInputs || 0) + 1
        msg = {type:'input',...input}
      } else {
        try { msg = JSON.parse(buf.toString()) } catch { return malformed() }
        if (typeof msg?.type !== 'string') return malformed()
        if (!validData(msg)) {
          if (!m) return malformed()
          totals.malformed++
          return
        }
      }
      if (!m) {
        try { seat(msg) } catch (error) {
          report(error,r?.id)
          if (r && (!m || m.ws !== ws) && r.members.size === 0) dispose(r)
          if (m?.ws === ws) removeAfterFailedJoin()
          reject(ws,'Failed to join game.')
        }
        return
      }
      if (rooms.get(r.id) !== r || m.ws !== ws) return
      if ((msg.type === 'action' || msg.type === 'submit') && ++actions > 30) { totals.rateLimited++; return }
      try { message(ws,r,m,msg) } catch (error) { dispose(r,error) }
    })

    function removeAfterFailedJoin() {
      try { remove(r,m) } catch (err) { report(err,r.id) }
      if (![...r.members.values()].some(p => !p.bot)) dispose(r)
    }
  })

  function tick(r,now) {
    if (expire(r,now)) return
    // Hold the clock until the original connected roster has rejoined or
    // its restart window expires. No catch-up ticks run for the outage.
    if (restart && [...r.members.values()].some(m=>m.waiting)) return
    if (!r.owner) r.owner = [...r.members.values()].find(p => p.ws)?.id || null
    for (const m of r.members.values()) flush(m,now)
    sync(r.game.step(++r.tick,r.members))
    if (r.tick % (60/snapshotHz) !== 0) return
    const tick = r.tick
    const frame = JSON.stringify({...sync(r.game.snapshot(r.members)),type:'frame',tick,epoch:r.epoch,
      network:r.network,owner:r.owner,sent:r.sent,dropped:r.dropped})
    const bytes = Buffer.byteLength(frame)
    if (bytes > 131072) throw new RangeError('Snapshot exceeds 128 KiB')
    function broadcast(){
      totals.frames++
      for (const m of r.members.values()) if (m.ws?.readyState === WebSocket.OPEN) {
        deliver(r,m,() => {
          if (tick <= m.lastFrame) { totals.staleDrops++; return }
          if (send(m.ws,frame,bytes)) m.lastFrame = tick
        },'snapshot')
      }
    }
    if(restart)publish.push(broadcast)
    else broadcast()
  }

  if (recovery) restart=openRestart(recovery,{rooms,createRoom,permits,ticketGate,capacity,maxRooms,maxClients})
  paths.add(path)
  hubPaths.set(server,paths)
  server.on('upgrade', upgrade)
  let next = performance.now()
  const clock = setInterval(() => {
    if (closing || restart?.stats.recoveryFailed) return
    const now = performance.now()
    next = Math.max(next,now-100)
    while (next <= now) {
      for (const r of rooms.values()) {
        try { tick(r,now) } catch (err) { dispose(r,err) }
      }
      if (restart && (dirty || publish.length) && !closing) {
        commit()
        if (restart.stats.recoveryFailed) return
      }
      next += 1000/60
    }
  },5)

  function drain(ms = 30000) {
    checkedInteger('drain timeout',ms,0,3600000)
    if (closing || drainDeadline !== null) return closed
    drainDeadline = performance.now() + ms
    if (!ms || !rooms.size) return close()
    drainTimer = setTimeout(close,ms)
    return closed
  }

  function close() {
    if (closing) return closed
    closing = true
    clearTimeout(drainTimer)
    clearInterval(clock)
    server.off('upgrade',upgrade)
    paths.delete(path)
    if (!paths.size) hubPaths.delete(server)
    server.off('close',close)
    if (restart) {
      // Keep the original image when a replacement could not bind or no
      // client returned yet. In particular, do not reset its age on retries.
      if (dirty || (rooms.size && (restart.stats.checkpoints || !restart.stats.restoredRooms))) commit()
      restart.close()
    }
    for (const room of rooms.values()) dispose(room)
    for (const ws of sockets.clients) finish(ws,1001)
    const deadline = setTimeout(() => {
      for (const ws of sockets.clients) ws.terminate()
    },1000)
    deadline.unref()
    sockets.close(() => { clearTimeout(deadline); done() })
    return closed
  }
  server.once('close',close)
  return {rooms,stats,drain,close}
}

// No adapter required for prototypes: each peer owns only its own data.
// Use a server simulation (see arena.mjs) for authoritative movement or scoring.
function shared(){
  const data=new Map()
  return {
    join(p){data.set(p.id,{})},
    leave(id){data.delete(id)},
    sync(id,state){data.set(id,state)},
    reset(){for(const id of data.keys())data.set(id,{})},
    step(){},
    snapshot(members){
      return {players:[...members.values()].map(p=>({
        id:p.id,name:p.name,connected:!!p.ws,state:data.get(p.id),ack:p.update||0
      }))}
    }
  }
}


// Client-owned transform relay for prototyping. Never trust these values to
// resolve hits, item ownership, purchases or any other authority decision.
export function createPresenceHub(server, options = {}) {
  return createHub(server, {
    ...options, allowTools:false, allowBots:false, bots:0, game:shared,
    joinInfo:()=>({presence:true}),
    validateSync(state) {
      return Object.keys(state).length === 4 &&
        ['x','y','z','yaw'].every(key=>Number.isFinite(state[key]) && Math.abs(state[key])<=1e7)
    }
  })
}

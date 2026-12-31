import { Wire } from './wire.js'
import { makeCore } from './core.js'

let compiled
async function loadCore(wasm) {
  if (wasm) return makeCore(wasm)
  const url = new URL('./wirecore.wasm', import.meta.url)
  if (!compiled) {
    if (url.protocol === 'file:') {
      const { readFile } = await import('node:fs/promises')
      compiled = await WebAssembly.compile(await readFile(url))
    } else {
      const response = await fetch(url)
      if (!response.ok) throw Error('Could not fetch ' + url)
      compiled = await WebAssembly.compile(await response.arrayBuffer())
    }
  }
  return makeCore(compiled)
}

const axis = n => Number.isFinite(n) ? Math.min(1, Math.max(-1, n)) : 0
const dt = 1 / 60
function blend(player, a, b, t) {
  for (const key of ['x','y','z']) {
    if (Number.isFinite(a[key]) && Number.isFinite(b[key])) player[key] = a[key] + (b[key]-a[key])*t
  }
}

// The transport retains the resume token. Samples are copies. A renderer can
// change them freely without contaminating the next correction or snapshot.
export async function connectGame(options = {}) {
  const {move, interpolate = blend, timeoutMs = 8000} = options
  const core = await loadCore(options.wasm)
  const wire = new Wire({...options, core})
  const frames = [], pending = []
  let latest = null, hz = 20, jitter = 0, tools = false, inviteURL = ''
  let input = {x:0,y:0,buttons:0}
  let timer, clock
  const bus = new EventTarget()
  function emit(name, detail) { bus.dispatchEvent(new CustomEvent(name, {detail})) }

  function pump() {
    const now = performance.now()
    // Never turn a long background-tab pause into a burst of stale controls.
    clock = Math.max(clock, now - 100)
    while (clock + dt*1000 <= now) {
      clock += dt*1000
      const seq = wire.input(input.x,input.y,input.buttons)
      if (!seq || !move) continue
      pending.push({seq, input})
      if (pending.length > 60) pending.shift()
    }
  }

  const game = {
    get id() {return wire.id},
    get room() {return wire.room},
    get owner() {return wire.owner},
    get status() {return wire.status},
    get ping() {return wire.ping},
    get latest() {return structuredClone(latest)},
    get inviteURL() {return inviteURL},
    get tools() {return tools},
    get stats() {
      return {sent:wire.sent, received:wire.received, jitter, buffer:core.bufferMs(jitter,hz),
              pending:pending.length, snapshotHz:hz}
    },
    predict: options.predict ?? !!move,
    on(event, handler) {
      const fn = e => handler(e.detail)
      bus.addEventListener(event,fn)
      return () => bus.removeEventListener(event,fn)
    },
    input(x, y, buttons=0) {
      // Input sampled during a disconnect must not move a replacement seat.
      if (wire.status !== 'online') return
      // Use the same quantization as the server, including half-step rounding.
      const {x:qx, y:qy} = core.unpack(core.pack(1,axis(x),axis(y),buttons & 65535))
      input = {x:qx, y:qy, buttons:buttons & 65535}
    },
    action(name, data={}) {
      if (!/^[a-zA-Z][a-zA-Z0-9_.-]{0,47}$/.test(name)) throw new TypeError('Invalid action name')
      const encoded = JSON.stringify(data)
      if (!encoded || new TextEncoder().encode(encoded).length>2048) throw new RangeError('Action data exceeds 2 KiB')
      return wire.command('action',{name,data})
    },
    interrupt() {
      return tools && wire.interrupt()
    },
    simulate({latency=0,jitter=0,loss=0}={}) {
      return tools && wire.owner && wire.command('network',{latency, jitter, loss})
    },
    sample() {
      if (!latest) return null
      const result = structuredClone(latest)
      const at = performance.now() - core.bufferMs(jitter,hz)
      let i = 0
      while (i+1 < frames.length && frames[i+1].at <= at) i++
      const a = frames[i], b = frames[i+1] || a
      const t = a === b ? 1 : Math.max(0,(at-a.at)/(b.at-a.at))
      for (const p of result.players) {
        if (p.id === wire.id) {
          if (game.predict && move && pending.length && wire.status === 'online') {
            const n = core.replayTicks(pending[0].seq-1,wire.seq,p.ack,wire.seq,60)
            for (let j=pending.length-n; j<pending.length; j++) move(p,{...pending[j].input},dt)
          }
        } else if (interpolate) {
          const left = a.frame.players.find(x=>x.id===p.id)
          const right = b.frame.players.find(x=>x.id===p.id)
          if (left && right) {
            if (interpolate === blend) blend(p,left,right,t)
            else interpolate(p,structuredClone(left),structuredClone(right),t)
          }
        }
      }
      return result
    },
    close() {
      clearInterval(timer)
      wire.close()
    }
  }

  return new Promise((resolve,reject)=>{
    const timeout = setTimeout(()=>{
      game.close()
      reject(Error('No response from the game server at ' + wire.url))
    },timeoutMs)
    wire.on('welcome',msg=>{
      if (wire.status !== 'online') return
      clearTimeout(timeout)
      hz = msg.snapshotHz || 20
      tools = !!msg.tools
      jitter = 0
      latest = null
      frames.length = pending.length = 0
      const url = new URL(globalThis.location?.href || wire.url)
      if (url.protocol === 'ws:') url.protocol = 'http:'
      if (url.protocol === 'wss:') url.protocol = 'https:'
      if (!globalThis.location) url.pathname = '/'
      if (msg.inviteHosts?.length && ['localhost','127.0.0.1'].includes(url.hostname))
        url.hostname = msg.inviteHosts[0]
      url.search = ''
      url.hash = ''
      url.searchParams.set('room', wire.room)
      inviteURL = url.href
      clearInterval(timer)
      clock = performance.now()
      timer = setInterval(pump,8)
      // Publish online only after the new seat's metadata and clock are ready.
      emit('status','online')
      resolve(game)
    }).on('status',status=>{
      if (status === 'online') return
      clearInterval(timer)
      latest = null
      frames.length = pending.length = 0
      input = {x:0,y:0,buttons:0}
      jitter = 0
      tools = false
      emit('status',status)
    }).on('error',err=>{
      clearTimeout(timeout)
      reject(Error(err.message))
      emit('error',err.message)
    }).on('event',event=>emit('event',event)).on('frame',frame=>{
      const at = performance.now()
      if (latest && latest.epoch !== frame.epoch) frames.length = pending.length = 0
      if (frames.length) jitter = core.observeJitter(jitter,at-frames.at(-1).at,hz)
      frames.push({at,frame})
      if (frames.length>32) frames.shift()
      latest = frame
      const ack = frame.players.find(p=>p.id===wire.id)?.ack ?? 0
      while (pending.length && pending[0].seq<=ack) pending.shift()
      emit('frame',structuredClone(frame))
    })
    wire.connect()
  })
}

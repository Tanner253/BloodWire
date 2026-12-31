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

// Copy once before sending. Each retry carries the same JSON, even when the
// caller edits its original data. Depth includes the enclosing wire message.
function submitData(data) {
  let budget = 2048
  function copy(value,depth) {
    budget -= typeof value === 'string' ? value.length+2 : 1
    if (budget < 0) throw new RangeError('Action data exceeds 2 KiB')
    if (value === null || typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value))
      return value
    const array = Array.isArray(value)
    if (typeof value !== 'object' || depth >= 16 ||
        !(array || [Object.prototype,null].includes(Object.getPrototypeOf(value))))
      throw new TypeError('Expected JSON action data with at most 15 levels of nesting')
    const result = array ? [] : {}
    const keys = Reflect.ownKeys(value)
    if (array && (keys.pop() !== 'length' || keys.length !== value.length))
      throw new TypeError('Expected a dense JSON array')
    for (const key of keys) {
      const prop = Object.getOwnPropertyDescriptor(value,key)
      if (typeof key !== 'string' || !prop.enumerable || !Object.hasOwn(prop,'value') ||
          ['__proto__','prototype','constructor'].includes(key) || (array && key !== String(result.length)))
        throw new TypeError('Invalid JSON action property')
      if (!array) budget -= key.length+3
      result[key] = copy(prop.value,depth+1)
    }
    return result
  }
  const snapshot = copy(data,1)
  if (new TextEncoder().encode(JSON.stringify(snapshot)).length > 2048)
    throw new RangeError('Action data exceeds 2 KiB')
  return snapshot
}

const submitError = (code,message) => Object.assign(new Error(message),{code})
function submissions(wire) {
  let seat, issued = 0, supported = false, current
  function finish(request,receipt,error) {
    if (current !== request) return
    clearTimeout(request.retry)
    clearTimeout(request.timeout)
    current = null
    if (receipt) request.resolve(receipt)
    else request.reject(error)
  }
  function unknown(request,reason) {
    finish(request,null,submitError('UNKNOWN',reason+' Check the game state before submitting again.'))
  }
  const timeout = request => unknown(request,'Timed out waiting for an action receipt.')
  function expired(request) {
    if (performance.now() < request.deadline) return false
    timeout(request)
    return true
  }
  function attempt(request,initial=false) {
    if (current !== request || expired(request) || wire.status !== 'online') return
    try {
      // A closing socket can briefly precede its offline status event.
      if (!wire.command('submit',request.fields) && initial)
        return finish(request,null,submitError('UNAVAILABLE','The action could not be sent on this connection.'))
    } catch {
      unknown(request,'The action could not be confirmed.')
      return
    }
    if (current === request) request.retry = setTimeout(()=>attempt(request),400)
  }
  wire.on('welcome',msg=>{
    const same = seat && msg.token && msg.room && msg.id &&
      msg.token === seat.token && msg.room === seat.room && msg.id === seat.id
    seat = {token:msg.token,room:msg.room,id:msg.id}
    supported = Number.isInteger(msg.submitSeq) && msg.submitSeq >= 0 && msg.submitSeq <= 0xffffffff
    issued = Math.max(same ? issued : 0,supported ? msg.submitSeq : 0)
    if (!current) return
    if (!same || !supported || msg.submitSeq > current.fields.seq)
      unknown(current,'The original seat or its action receipt is no longer available.')
    else attempt(current)
  }).on('status',status=>{
    if (!current || status === 'online') return
    clearTimeout(current.retry)
    if (status === 'offline') unknown(current,'The connection closed before the action was confirmed.')
  }).on('receipt',({seq,key,tick,status})=>{
    if (!current || seq !== current.fields.seq || key !== current.fields.key || expired(current)) return
    if (status === 'conflict') unknown(current,'The server reported a conflicting action sequence.')
    else if ((status === 'processed' || status === 'rejected') && Number.isSafeInteger(tick) && tick >= 0)
      finish(current,{seq,tick,status})
  })
  function available() {
    if (wire.status !== 'online' || !supported)
      throw submitError('UNAVAILABLE','An online seat with action receipts is required.')
    if (current) throw submitError('BUSY','Wait for the pending action receipt before submitting another action.')
    if (issued === 0xffffffff || !globalThis.crypto?.getRandomValues)
      throw submitError('UNAVAILABLE','Cannot allocate another action identifier for this seat.')
  }
  return {
    async submit(name,data = {},{timeoutMs = 10000} = {}) {
      available()
      if (typeof name !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_.-]{0,47}$/.test(name))
        throw new TypeError('Invalid action name')
      if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)
        throw new RangeError('timeoutMs must be a positive timer interval')
      const snapshot = submitData(data)
      const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
      const key = Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('')
      // Inspecting a caller-provided Proxy may have re-entered the client.
      available()
      return new Promise((resolve,reject)=>{
        const fields = {seq:++issued,key,name,data:snapshot}
        const request = current = {fields,resolve,reject,deadline:performance.now()+timeoutMs}
        request.timeout = setTimeout(()=>timeout(request),timeoutMs)
        attempt(request,true)
      })
    },
    interruptReceipt() {
      return !!(wire.autoReconnect && supported && issued < 0xffffffff && !current && wire.command('dropReceipt'))
    }
  }
}

// The transport retains the resume token. Samples are copies. A renderer can
// change them freely without contaminating the next correction or snapshot.
export async function connectGame(options = {}) {
  const {move, interpolate = blend, timeoutMs = 8000} = options
  const core = await loadCore(options.wasm)
  const wire = new Wire({...options, core})
  const actions = submissions(wire)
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
    submit:actions.submit,
    interruptReceipt() {
      return tools && actions.interruptReceipt()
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

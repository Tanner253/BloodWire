import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { WebSocket } from 'ws'
import { attachGame } from '../game.mjs'

const basic = {
  spawn:() => ({x:0,buttons:0}),
  move(p,i) { p.x += i.x; p.buttons = i.buttons },
}
const send = (ws, msg) => ws.send(JSON.stringify(msg))
const event = (ws, type) => once(ws, type, {signal:AbortSignal.timeout(3500)})

async function until(check) {
  const stop = performance.now()+3000
  while (!check()) {
    if (performance.now() > stop) assert.fail('Timed out waiting for the expected hub state')
    await sleep(5)
  }
}

function next(ws, type, matches = () => true) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', receive)
      reject(Error('No matching ' + type))
    }, 3500)
    function receive(data) {
      const msg = JSON.parse(data)
      if (msg.type !== type || !matches(msg)) return
      clearTimeout(timer)
      ws.off('message', receive)
      resolve(msg)
    }
    ws.on('message', receive)
  })
}

async function setup(t, options = {}, game = basic) {
  const server = createServer((_,res) => res.end('ok'))
  const hub = attachGame(server,game,options)
  const sockets = []
  t.after(async () => {
    for (const ws of sockets) if (ws.readyState === WebSocket.OPEN) ws.close()
    await hub.close()
    server.close()
    server.closeAllConnections()
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const url = 'ws://127.0.0.1:' + server.address().port + (options.path || '/wire')
  async function open() {
    const ws = new WebSocket(url)
    sockets.push(ws)
    await event(ws,'open')
    return ws
  }
  async function join(fields={},expected='welcome') {
    const ws = await open()
    const result = next(ws,expected)
    send(ws,{type:'join',name:'Pilot',...fields})
    return {ws,...await result}
  }
  return {hub,server,url,open,join}
}

test('invalid limits fail before a listener is attached', () => {
  const server = createServer()
  for (const options of [{maxRooms:0},{maxClients:1.5},{joinTimeoutMs:-1},{maxQueuedPerClient:0},
    {maxBufferedBytes:0},{authorize:true},{graceMs:Infinity}]) {
    assert.throws(() => attachGame(server,basic,options))
  }
  assert.equal(server.listenerCount('upgrade'),0)
})

test('two paths share one HTTP listener and can be detached independently', async t => {
  const {hub,join,server} = await setup(t,{path:'/first'})
  const one = await join()
  assert.throws(() => attachGame(server,basic,{path:'/first'}),/already handles/)
  const other = attachGame(server,basic,{path:'/second'})
  t.after(() => other.close())
  const base = 'ws://127.0.0.1:' + server.address().port
  const two = new WebSocket(base + '/second')
  await event(two,'open')
  const welcome = next(two,'welcome')
  send(two,{type:'join'})
  await welcome
  assert.equal(hub.stats().players,1)
  assert.equal(other.stats().players,1)
  const unknown = new WebSocket(base + '/unknown')
  await event(unknown,'error')
  await other.close()
  assert.equal(server.listenerCount('upgrade'),1)
  assert.equal((await next(one.ws,'frame')).players.length,1)
})

test('room and client limits are independent and a silent socket times out', async t => {
  const {open,join,url,hub} = await setup(t,{maxRooms:1,maxClients:2,joinTimeoutMs:500})
  const one = await join()
  const idle = await open()
  const gone = event(idle,'close')
  const extra = new WebSocket(url)
  const [,response] = await event(extra,'unexpected-response')
  assert.equal(response.statusCode,503)
  response.resume()
  assert.equal((await gone)[0],1008)
  await until(() => hub.stats().clients === 1)
  const refused = await join({},'error')
  assert.match(refused.message,/full/)
  await until(() => hub.stats().clients === 1)
  await join({room:one.room})
  const stats = hub.stats()
  assert.equal(stats.rooms,1)
  assert.equal(stats.players,2)
  assert.equal(stats.clients,2)
  assert.equal(stats.rejected,3)
})

test('admission is synchronous and fails closed without touching the active room', async t => {
  const {hub,join} = await setup(t,{
    authorize({auth}) {
      if (auth === 'throw') throw Error('private detail')
      if (auth === 'promise') return Promise.reject(Error('private detail'))
      return auth === 'approved'
    },
  })
  const host = await join({auth:'approved',name:'Confidential'})
  for (const auth of ['throw','promise','denied']) {
    const e = await join({room:host.room,token:host.token,auth},'error')
    assert.equal(e.message,'Room access denied.')
  }
  assert.equal((await next(host.ws,'frame')).players.length,1)
  const stats = hub.stats()
  assert.equal(stats.authDenied,3)
  assert.equal(stats.faults,0)
  assert.equal(stats.players,1)
  assert.ok(Object.values(stats).every(Number.isFinite))
  for (const secret of [host.token,host.room,'Confidential','private detail','approved']) {
    assert.ok(!JSON.stringify(stats).includes(secret))
  }
  stats.rooms = 100
  assert.equal(hub.stats().rooms,1)
})

test('bad input, malformed actions and invalid binary packets stay local to the sender', async t => {
  const seen = []
  const {hub,join} = await setup(t,{},{
    ...basic, action(ctx,name) { seen.push(name); ctx.emit('ok') },
  })
  const host = await join()
  const peer = await join({room:host.room})
  const accepted = next(host.ws,'event',e => e.name === 'ok')
  send(peer.ws,{type:'input',seq:1,x:'1',y:0})
  send(peer.ws,{type:'input',seq:2,x:1,y:0,buttons:-1})
  send(peer.ws,{type:'action',name:'bad name'})
  send(peer.ws,{type:'action',name:'large',data:'€'.repeat(720)})
  peer.ws.send('{"type":"action","name":"bad","data":{"amount":1e999}}')
  send(peer.ws,{type:'action',name:'valid'})
  await accepted
  assert.deepEqual(seen,['valid'])
  const bad = next(peer.ws,'error')
  peer.ws.send(new Uint8Array(12))
  await bad
  const frame = await next(host.ws,'frame',f => f.players.some(p => !p.connected))
  assert.equal(frame.players[1].ack,0)
  assert.equal(frame.players[1].x,0)
  assert.equal(hub.stats().malformed,6)
  assert.equal(hub.stats().faults,0)
})

test('failed join hooks cannot strand a seat or remove an existing player', async t => {
  let failMetadata = false
  const {join,hub} = await setup(t,{
    capacity:2,
    joinInfo() {
      if (failMetadata) throw Error('private metadata')
      return {}
    },
  },{...basic,spawn(info) {
    if (info.name === 'Invalid') throw Error('invalid application state')
    return {x:0}
  }})
  const host = await join()
  assert.equal((await join({room:host.room,name:'Invalid'},'error')).message,'Failed to join game.')
  failMetadata = true
  assert.equal((await join({room:host.room},'error')).message,'Failed to join game.')
  failMetadata = false
  const peer = await join({room:host.room})
  const f = await next(host.ws,'frame',f => f.players.some(p=>p.id===peer.id))
  assert.equal(f.players.length,2)
  assert.equal(hub.stats().faults,2)
})

test('a game-specific action validator can refuse malformed data before mutation',async t => {
  const names = []
  const {join,hub} = await setup(t,{},{
    ...basic,
    validateAction(name,data) {
      if (name === 'unexpected') throw Error('wrong message shape')
      if (name === 'async') return Promise.reject(Error('not synchronous'))
      return name === 'buy' && Number.isInteger(data.item)
    },
    action({emit},name,data) { names.push(name); emit('accepted',data) },
  })
  const owner = await join()
  const guest = await join({room:owner.room})
  const delivered = next(owner.ws,'event')
  send(guest.ws,{type:'action',name:'buy',data:{item:'wrong type'}})
  send(guest.ws,{type:'action',name:'unexpected'})
  send(guest.ws,{type:'action',name:'async'})
  send(guest.ws,{type:'action',name:'buy',data:{item:12}})
  assert.deepEqual((await delivered).data,{item:12})
  assert.deepEqual(names,['buy'])
  assert.equal(hub.stats().malformed,3)
  assert.equal(hub.stats().faults,0)
  assert.equal((await next(owner.ws,'frame')).players.length,2)
})

test('application hooks returning a rejected promise do not leak errors outside their room',async t => {
  const {join,hub} = await setup(t,{},{
    ...basic, action(){ return Promise.reject(Error('game hook failed')) },
  })
  const one = await join()
  const two = await join()
  const stopped = next(one.ws,'error')
  send(one.ws,{type:'action',name:'bad'})
  assert.doesNotMatch((await stopped).message,/game hook failed/)
  assert.equal((await next(two.ws,'frame')).players[0].id,two.id)
  assert.equal(hub.stats().rooms,1)
  assert.equal(hub.stats().faults,1)
})

test('a resumed seat clears held and queued movement and retires the old socket', async t => {
  const {hub,join} = await setup(t,{allowTools:true,maxQueuedPerClient:5})
  const host = await join()
  send(host.ws,{type:'input',seq:1,x:1,y:0,buttons:9})
  await next(host.ws,'frame',f => f.players[0].ack === 1)
  send(host.ws,{type:'network',latency:500})
  await next(host.ws,'network')
  for (let seq=2;seq<=30;seq++) send(host.ws,{type:'input',seq,x:-1,y:0,buttons:4})
  await until(() => hub.stats().queueDrops > 0)
  assert.ok(hub.stats().queued <= 5)
  const retired = next(host.ws,'error')
  const replacement = await join({room:host.room,token:host.token})
  assert.match((await retired).message,/resumed/)
  assert.equal(replacement.id,host.id)
  assert.equal(replacement.seq,1)
  send(replacement.ws,{type:'network',latency:0})
  const first = await next(replacement.ws,'frame')
  const later = await next(replacement.ws,'frame',f => f.tick >= first.tick+18)
  assert.equal(later.players[0].x,first.players[0].x)
  assert.equal(later.players[0].buttons,0)
  assert.equal(later.players[0].ack,1)
  assert.equal(later.players.length,1)
  assert.ok(hub.stats().staleDrops > 0)
})

test('a delayed command cannot supersede a newer accepted input',async t => {
  const {hub,join} = await setup(t,{allowTools:true})
  const host = await join()
  send(host.ws,{type:'network',latency:300})
  send(host.ws,{type:'input',seq:1,x:-1,y:0})
  send(host.ws,{type:'network',latency:0})
  send(host.ws,{type:'input',seq:2,x:0,y:0})
  await until(() => hub.stats().staleDrops > 0)
  const f = await next(host.ws,'frame')
  assert.equal(f.players[0].x,0)
  assert.equal(f.players[0].ack,2)
})

test('rate limits are per connection and reservation counters shrink on expiry',async t => {
  const {join,hub} = await setup(t,{graceMs:300})
  const host = await join()
  const guest = await join({room:host.room})
  const limited = next(guest.ws,'error')
  for (let i=0; i<201; i++) send(guest.ws,{type:'input',seq:i+1,x:0,y:0})
  assert.match((await limited).message,/Too many/)
  await until(() => hub.stats().reserved === 1)
  assert.equal(hub.stats().rateLimited,1)
  assert.equal(hub.stats().players,1)
  await until(() => hub.stats().reserved === 0)
  assert.equal((await next(host.ws,'frame')).players.length,1)
})

test('reliable output over the per-socket budget closes only the affected peer',async t => {
  const {hub,join} = await setup(t,{maxBufferedBytes:1024,graceMs:0},{
    ...basic,action({emit,player}) { emit('large','a'.repeat(1400),player.id) },
  })
  const host = await join()
  const peer = await join({room:host.room})
  const closed = event(peer.ws,'close')
  send(peer.ws,{type:'action',name:'large'})
  assert.equal((await closed)[0],1013)
  await next(host.ws,'frame',f => f.players.length === 1)
  assert.equal(hub.stats().backpressureDrops,1)
  assert.equal(hub.stats().players,1)
})

test('graceful shutdown drains sockets once, releases seats and preserves the caller HTTP server', async t => {
  const departed = [], recorded = []
  const {hub,server,join} = await setup(t,{record(definition,room){
    recorded.push(room)
    return definition
  }},{...basic,leave(p){departed.push(p.id)}})
  const host = await join()
  const peer = await join({room:host.room})
  assert.deepEqual(recorded,[host.room])
  const gone = [event(host.ws,'close'),event(peer.ws,'close')]
  const first = hub.close()
  assert.equal(first,hub.close())
  await first
  assert.deepEqual((await Promise.all(gone)).map(result => result[0]),[1001,1001])
  assert.deepEqual(departed.sort(),[host.id,peer.id].sort())
  assert.equal(hub.stats().rooms,0)
  assert.equal(hub.stats().clients,0)
  assert.equal(hub.stats().queued,0)
  assert.equal(server.listenerCount('upgrade'),0)
  assert.equal(await (await fetch('http://127.0.0.1:' + server.address().port)).text(),'ok')
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { connectGame } from 'bloodwire'
import { attachGame } from 'bloodwire/server'
import arena from '../template/game.mjs'

function waitFor(game, name, fn=()=>true) {
  return new Promise((ok,fail)=>{
    const id=setTimeout(()=>{off(); fail(Error('Timed out waiting for '+name))},3800)
    const off=game.on(name,value=>{
      if(!fn(value))return
      clearTimeout(id);off();ok(value)
    })
  })
}
async function setup(t,definition=arena,options={}) {
  const server=createServer()
  const hub=attachGame(server,definition,options)
  const clients=[]
  t.after(()=>{for (const c of clients)c.close(); hub.close(); server.close()})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const url='ws://127.0.0.1:'+server.address().port+'/wire'
  const join=async(room='',settings={})=>{
    const g=await connectGame({url,room,name:'Tester',...settings})
    clients.push(g)
    return g
  }
  return {hub,join}
}

test('the server owns scoring, discrete actions, capacity and public data',async t=>{
  const {join}=await setup(t)
  const a=await join(), b=await join(a.room)
  assert.equal(a.tools,false)
  assert.equal(a.interrupt(),false)
  assert.equal(b.simulate({latency:400}),false)
  await waitFor(b,'frame')
  a.action('score',{score:999})
  assert.equal((await waitFor(b,'frame')).players[0].score,0)
  const event=waitFor(b,'event',e=>e.name==='spark')
  a.action('dash')
  await event
  const frame=await waitFor(b,'frame',f=>f.players[0].score===1)
  assert.equal(frame.players[0].id,a.id)
  assert.ok(frame.players[0].cooldown>0)
  assert.doesNotMatch(JSON.stringify(frame),/"token"|"auth"|"ws"/)
  await join(a.room);await join(a.room)
  await assert.rejects(join(a.room),/full/)
})

test('the binary input path clamps axes, preserves button bits and reconciles prediction',async t=>{
  const move=(p,i)=>{p.x+=i.x;p.buttons=i.buttons}
  const {join}=await setup(t,{spawn:()=>({x:0,buttons:0}),move},{allowTools:true})
  const a=await join('',{move})
  assert.equal(a.simulate({latency:140}),true)
  await waitFor(a,'frame',f=>f.network.latency===140)
  a.input(2,0,32769)
  await waitFor(a,'frame',f=>f.players[0].buttons===32769)
  assert.ok(a.stats.pending>0)
  assert.ok(a.sample().players[0].x>a.latest.players[0].x)
  a.predict=false
  assert.equal(a.sample().players[0].x,a.latest.players[0].x)
  const copy=a.latest
  copy.players[0].x=999
  assert.notEqual(a.sample().players[0].x,999)
  a.input(0,0)
  await waitFor(a,'frame',f=>f.players[0].buttons===0)
  const x=a.latest.players[0].x
  assert.equal((await waitFor(a,'frame')).players[0].x,x)
})

test('development socket interruption recovers the same player and server state',async t=>{
  const {join}=await setup(t,arena,{allowTools:true})
  const a=await join(), b=await join(a.room)
  const id=a.id
  a.action('dash')
  await waitFor(a,'frame',f=>f.players[0].score===1)
  const offline=waitFor(b,'frame',f=>!f.players[0].connected)
  const online=waitFor(a,'status',s=>s==='online')
  assert.equal(a.interrupt(),true)
  await offline
  await online
  const f=await waitFor(a,'frame')
  assert.equal(a.id,id)
  assert.equal(f.players[0].id,id)
  assert.equal(f.players[0].score,1)
  assert.equal(f.players.length,2)
})

test('a silent live socket and a silent resume cannot strand the SDK or duplicate its seat',async t=>{
  const transports=[]
  const {hub,join}=await setup(t,arena,{joinInfo(req) {
    // Keep a real connection open but hold every server write, including
    // welcome on the first retry. No close event tells the client to retry.
    transports.push(req.socket)
    if (transports.length===2) req.socket.cork()
    return {}
  }})
  t.after(()=>{for (const socket of transports) socket.destroy()})
  const game=await join('',{reconnectTimeoutMs:500})
  const {id,room}=game
  game.action('dash')
  const before=await waitFor(game,'frame',f=>f.players[0].score===1)
  const resumed=waitFor(game,'status',status=>status==='online')
  transports[0].cork()
  await resumed
  const back=await waitFor(game,'frame',f=>f.players[0].ack>before.players[0].ack)
  assert.equal(transports.length,3)
  assert.equal(back.players.length,1)
  assert.equal(back.players[0].id,id)
  assert.equal(back.players[0].score,1)
  // A later ordinary cut must still recover using the same seat.
  const rejoined=waitFor(game,'status',status=>status==='online')
  hub.rooms.get(room).members.get(id).ws.terminate()
  await rejoined
  const final=await waitFor(game,'frame',f=>f.players[0].ack>back.players[0].ack)
  assert.equal(transports.length,4)
  assert.equal(final.players[0].id,id)
  assert.equal(final.players[0].score,1)
})

test('closing from the reconnecting callback cancels the watchdog and the pending retry',async t=>{
  let transport
  const {hub,join}=await setup(t,arena,{joinInfo(req) {
    transport ??= req.socket
    return {}
  }})
  await assert.rejects(join('',{reconnectTimeoutMs:0}),/reconnectTimeoutMs/)
  const runner=await join('',{reconnectTimeoutMs:500})
  const observer=await join(runner.room)
  t.after(()=>transport.destroy())
  const offline=waitFor(runner,'status',s=>s==='offline')
  runner.on('status',s=>{if(s==='reconnecting')runner.close()})
  await waitFor(observer,'frame')
  transport.cork()
  await offline
  const start=observer.latest.tick
  await waitFor(observer,'frame',f=>f.tick>=start+24)
  assert.equal(runner.status,'offline')
  assert.equal(hub.stats().connections,2)
})

function clientState(game) {
  return {status:game.status,hasLatest:!!game.latest,hasSample:!!game.sample(),
    owner:game.owner,tools:game.tools,ping:game.ping,jitter:game.stats.jitter,pending:game.stats.pending}
}
const stopped={status:'offline',hasLatest:false,hasSample:false,owner:false,tools:false,ping:0,jitter:0,pending:0}

test('explicit shutdown clears live state before notifying listeners and remains idempotent',async t=>{
  const {hub,join}=await setup(t,arena,{allowTools:true})
  const game=await join('',{move:arena.move})
  const {id,room}=game
  const member=hub.rooms.get(room).members.get(id)
  member.ws.send(JSON.stringify({type:'pong',time:Date.now()-500}))
  await waitFor(game,'frame',f=>f.players[0].ack>0)
  assert.ok(game.owner && game.tools && game.sample() && game.ping>0)
  const notifications=[]
  game.on('status',()=>notifications.push(clientState(game)))
  game.close()
  game.close()
  assert.deepEqual(notifications,[stopped])
  assert.equal(game.id,id)
  assert.equal(game.room,room)
  assert.equal(game.action('dash'),false)
  assert.equal(game.simulate({loss:10}),false)
})

test('a denied resume retires the previous frame and stops automatic retries',async t=>{
  let allowed=true
  const {hub,join}=await setup(t,arena,{allowTools:true,authorize:()=>allowed})
  const player=await join(), observer=await join(player.room)
  await waitFor(player,'frame',f=>f.players.length===2)
  allowed=false
  const states=[]
  player.on('status',()=>states.push(clientState(player)))
  const rejected=waitFor(player,'error')
  hub.rooms.get(player.room).members.get(player.id).ws.terminate()
  assert.match(await rejected,/denied/)
  assert.deepEqual(states,[{...stopped,status:'reconnecting'},stopped])
  assert.deepEqual(clientState(player),stopped)
  const tick=observer.latest.tick
  await waitFor(observer,'frame',f=>f.tick>tick+36)
  assert.equal(hub.stats().authDenied,1)
})

test('expired seat gets fresh controls and current welcome metadata before online callbacks',async t=>{
  const move=(p,i)=>{p.x+=i.x;p.buttons=i.buttons}
  let joins=0
  const {hub,join}=await setup(t,{spawn:()=>({x:0,buttons:0}),move},{
    allowTools:true,graceMs:0,joinInfo:()=>({inviteHosts:['192.0.2.'+(++joins)]})
  })
  const player=await join('',{move})
  const old=player.id
  await join(player.room)
  player.input(1,0,16)
  await waitFor(player,'frame',f=>f.players[0].buttons===16)
  let recovery
  player.on('status',status=>{
    if (status==='reconnecting') player.input(1,0,32)
    if (status==='online') recovery={...clientState(player),host:new URL(player.inviteURL).hostname}
  })
  const online=waitFor(player,'status',s=>s==='online')
  hub.rooms.get(player.room).members.get(old).ws.terminate()
  await online
  assert.notEqual(player.id,old)
  const me=f=>f.players.find(p=>p.id===player.id)
  const first=await waitFor(player,'frame',f=>me(f)?.ack>2)
  assert.equal(me(first).buttons,0)
  assert.equal(me(first).x,0)
  assert.deepEqual(recovery,{...stopped,status:'online',tools:true,host:'192.0.2.3'})
  player.input(-1,0,8)
  await waitFor(player,'frame',f=>me(f)?.buttons===8 && me(f).x<0)
})

test('a failed first connection without automatic retry rejects on transport close',async t=>{
  const {join}=await setup(t,arena,{allowOrigin:()=>false})
  await assert.rejects(join('',{autoReconnect:false,timeoutMs:1500}),/closed before joining/i)
})

test('a failed HTTP upgrade retries once per failed transport, including during resume',async t=>{
  let upgrades=0
  const {hub,join}=await setup(t,arena,{allowOrigin:()=>++upgrades%2===0})
  const player=await join('',{timeoutMs:1800})
  const {id,room}=player
  const first=await waitFor(player,'frame',f=>f.players[0].ack>0)
  assert.equal(upgrades,2)
  const online=waitFor(player,'status',s=>s==='online')
  hub.rooms.get(room).members.get(id).ws.terminate()
  await online
  const next=await waitFor(player,'frame',f=>f.players[0].ack>first.players[0].ack)
  assert.equal(upgrades,4)
  assert.equal(next.players[0].id,id)
  assert.equal(hub.stats().connections,2)
})

test('a throwing room cannot stop another match and denied joins create no room',async t=>{
  const faults=[]
  const {hub,join}=await setup(t,{move(){},action(){throw Error('game error')}},{
    authorize:({auth})=>auth==='test-pass',onFault:(err,room)=>faults.push([err.message,room])
  })
  await assert.rejects(join(),/denied/)
  assert.equal(hub.rooms.size,0)
  const a=await join('',{auth:'test-pass'}), b=await join('',{auth:'test-pass'})
  const rejected=waitFor(a,'error')
  a.action('throw')
  await rejected
  assert.deepEqual(faults,[['game error',a.room]])
  await waitFor(b,'frame')
  assert.equal(hub.rooms.size,1)
})

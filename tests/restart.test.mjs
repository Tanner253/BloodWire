import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {createServer} from 'node:http'
import {join,resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {WebSocket} from 'ws'
import {attachGame} from '../game.mjs'
import {connectGame} from '../web/client.js'

const rules = {
  capacity:4,
  world:()=>({chest:{remaining:9}}),
  spawn:({index})=>({x:index*100,bag:[]}),
  move(player,input) { player.x+=input.x },
  action({player,world},name) {
    if (name==='take' && world.chest.remaining>0) player.bag.push(world.chest.remaining--)
  },
}

async function until(ready) {
  const end = performance.now()+4500
  while (!ready()) {
    if (performance.now()>end) throw Error('Timed out waiting for a restart condition')
    await delay(10)
  }
}

function harness(t,options={},game=rules) {
  const cache = resolve(import.meta.dirname,'../.cache')
  mkdirSync(cache,{recursive:true})
  const directory = mkdtempSync(join(cache,'restart-'))
  const recovery = {directory,key:randomBytes(32).toString('base64url'),gameVersion:'game-v1',rejoinMs:2000}
  const hosts = [], peers = []
  t.after(async()=>{
    for (const host of hosts.reverse()) await host.close()
    for (const peer of peers) peer.terminate()
    rmSync(directory,{recursive:true,force:true})
  })
  return async function start(server=createServer()) {
    const hub = attachGame(server,game,{...options,recovery})
    let closing
    async function shutdown() {
      await hub.close()
      if (server.listening) await new Promise(done=>server.close(done))
    }
    const close = () => closing ??= shutdown()
    hosts.push({close})
    if (!server.listening) {
      server.listen(0,'127.0.0.1')
      await once(server,'listening')
    }
    const url = 'ws://127.0.0.1:'+server.address().port+'/wire'

    async function connect(name,room,token) {
      const ws = new WebSocket(url,{handshakeTimeout:2000})
      peers.push(ws)
      const peer = {
        ws,player:id=>peer.frame?.players.find(p=>p.id===id),
        send:msg=>ws.send(JSON.stringify(msg)),
        input:(seq,x)=>peer.send({type:'input',seq,x,y:0}),
      }
      ws.on('error',()=>{})
      ws.on('message',bytes=>{
        const msg = JSON.parse(bytes)
        if (msg.type==='frame') peer.frame=msg
        if (msg.type==='pong') peer.pong=msg.time
      })
      await once(ws,'open')
      const first = once(ws,'message',{signal:AbortSignal.timeout(3000)})
      peer.send({type:'join',name,room,token})
      Object.assign(peer,JSON.parse((await first)[0]))
      return peer
    }
    async function enter(name,room,token) {
      const player = await connect(name,room,token)
      assert.equal(player.type,'welcome',player.message)
      return player
    }
    async function reject(room,token,reason=/denied/i) {
      const result = await connect('Visitor',room,token)
      assert.equal(result.type,'error')
      assert.match(result.message,reason)
    }
    return {hub,server,url,close,enter,reject}
  }
}

test('restart restores independent rooms, pauses only pending rosters and accepts fresh input',{timeout:12000},async t=>{
  const start = harness(t)
  const first = await start()
  const a = await first.enter('Ada')
  const b = await first.enter('Bo',a.room)
  const solo = await first.enter('Cy')
  assert.notEqual(a.room,solo.room)
  a.input(6,1)
  b.input(13,0)
  a.send({type:'action',name:'take'})
  await until(()=>b.player(a.id)?.bag.length===1 && b.player(a.id).ack===6 && b.player(b.id)?.ack===13)
  const room = first.hub.rooms.get(a.room)
  const tick = room.tick
  const previousX = room.game.snapshot(room.members).players.find(p=>p.id===a.id).x
  const stopped = once(a.ws,'close')
  await first.close()
  assert.equal((await stopped)[0],1001)
  assert.equal(first.hub.stats().recoveryFailed,0)

  const second = await start()
  const stats = second.hub.stats()
  assert.deepEqual([stats.restoredRooms,stats.restoredSeats,stats.players,stats.reserved],[2,3,0,3])
  await second.reject(a.room,'bad-token')
  await second.reject(solo.room,a.token)
  await second.reject(a.room,undefined,/recovering/i)
  const resumed = await second.enter('Ignored',a.room,a.token)
  assert.deepEqual([resumed.id,resumed.owner,resumed.seq],[a.id,true,6])
  // Paused clients may still ping, but cannot mutate state or queue an
  // early move. The pong proves all earlier messages reached the handler.
  resumed.send({type:'action',name:'take'})
  resumed.send({type:'rename',name:'Unwanted'})
  resumed.input(7,1)
  resumed.send({type:'ping',time:42})
  await until(()=>resumed.pong===42)
  const single = await second.enter('Ignored',solo.room,solo.token)
  await until(()=>single.frame)
  await delay(120)
  assert.equal(second.hub.rooms.get(a.room).tick,tick)
  assert.equal(resumed.frame,undefined)
  assert.deepEqual(single.frame.players.map(p=>p.name),['Cy'])
  assert.equal(single.frame.world.chest.remaining,9)

  const friend = await second.enter('Ignored',b.room,b.token)
  assert.deepEqual([friend.id,friend.owner,friend.seq],[b.id,false,13])
  await until(()=>resumed.frame && friend.frame)
  for (const p of [resumed,friend]) {
    assert.ok(p.frame.tick>tick)
    assert.equal(p.frame.owner,a.id)
    assert.deepEqual(p.frame.players.map(v=>[v.id,v.name,v.connected,v.ack]),
      [[a.id,'Ada',true,6],[b.id,'Bo',true,13]])
    assert.equal(p.frame.world.chest.remaining,8)
    assert.deepEqual(p.player(a.id).bag,[9])
    assert.equal(p.player(a.id).x,previousX,'held pre-restart input should be neutral')
    assert.deepEqual(p.player(b.id).bag,[])
    assert.equal(JSON.stringify(p.frame).includes(a.token),false)
  }
  resumed.input(6,-1)
  await until(()=>second.hub.stats().staleDrops>0)
  assert.equal(friend.player(a.id).x,previousX)
  resumed.input(8,-1)
  friend.input(14,1)
  await until(()=>[resumed,friend].every(p=>p.player(a.id)?.ack===8 && p.player(b.id)?.ack===14))
  assert.ok(friend.player(a.id).x<previousX)
  assert.ok(resumed.player(b.id).x>100)
  assert.equal(single.frame.world.chest.remaining,9)
  assert.equal(second.hub.stats().recoveryFailed,0)
})

test('web SDK reconnects automatically and continues its binary sequence across the pause',{timeout:10000},async t=>{
  const start = harness(t)
  const first = await start()
  const client = await connectGame({url:first.url,name:'Web',timeoutMs:2500})
  try {
    const {id,room} = client
    const b = await first.enter('Peer',room)
    await until(()=>b.player(id)?.ack>1)
    const last = first.hub.rooms.get(room).members.get(id).seq
    // Keep the endpoint address fixed while replacing the entire game hub.
    await first.hub.close()
    const second = await start(first.server)
    await until(()=>client.status==='online' && second.hub.stats().players===1)
    assert.equal(client.id,id)
    const sent = client.stats.sent
    client.input(1,0)
    await until(()=>client.stats.sent>=sent+5*12)
    assert.equal(client.latest,null)
    assert.equal(second.hub.rooms.get(room).members.get(id).seq,last)
    const peer = await second.enter('Ignored',room,b.token)
    await until(()=>peer.player(id)?.ack>last+5 && peer.player(id).x>0)
    await until(()=>client.latest?.players.find(p=>p.id===id)?.ack>last+5)
    assert.equal(second.hub.stats().recoveryFailed,0)
  } finally { client.close() }
})

test('reservations held before shutdown expire during downtime and cannot reclaim a seat',{timeout:10000},async t=>{
  const start = harness(t,{graceMs:700})
  const first = await start()
  const a = await first.enter('Ada')
  const b = await first.enter('Bo',a.room)
  b.ws.close()
  await until(()=>a.player(b.id)?.connected===false)
  await first.close()
  await delay(800)
  const second = await start()
  const owner = await second.enter('Ignored',a.room,a.token)
  await until(()=>owner.frame)
  assert.deepEqual(owner.frame.players.map(p=>p.id),[a.id])
  await second.reject(a.room,b.token)
  const guest = await second.enter('New player',a.room)
  assert.notEqual(guest.id,b.id)
  assert.equal(second.hub.stats().reserved,0)
})

test('a planned replacement suspends a player without firing a real leave hook',async t=>{
  const left=[]
  const start=harness(t,{graceMs:0},{...rules,leave(player){left.push(player.id)}})
  const first=await start()
  const a=await first.enter('Pilot')
  await first.close()
  assert.deepEqual(left,[])
  const next=await start()
  const b=await next.enter('Ignored',a.room,a.token)
  await until(()=>b.frame)
  b.ws.close()
  await until(()=>left.length>0)
  assert.deepEqual(left,[a.id])
})

test('a failed checkpoint cannot publish a reward and the prior state remains recoverable',async t=>{
  const start=harness(t,{},{
    ...rules,
    action({player,emit}) {
      player.bag.push(42)
      emit('reward',{item:42})
      player.invalid=undefined
    }
  })
  const first=await start()
  const a=await first.enter('Pilot')
  await until(()=>a.frame)
  const events=[]
  a.ws.on('message',data=>{const message=JSON.parse(data);if(message.type==='event')events.push(message)})
  const stopped=once(a.ws,'close')
  a.send({type:'action',name:'take'})
  assert.equal((await stopped)[0],1011)
  assert.equal(first.hub.stats().recoveryFailed,1)
  assert.deepEqual(a.player(a.id).bag,[])
  assert.deepEqual(events,[])
  await first.close()
  const next=await start()
  const b=await next.enter('Ignored',a.room,a.token)
  await until(()=>b.frame)
  assert.deepEqual(b.player(a.id).bag,[])
})

test('a missing rejoin cannot pause the other player indefinitely',{timeout:10000},async t=>{
  const start = harness(t)
  const first = await start()
  const a = await first.enter('Ada')
  const b = await first.enter('Bo',a.room)
  await first.close()
  const second = await start()
  const guest = await second.enter('Ignored',b.room,b.token)
  await until(()=>guest.frame)
  assert.deepEqual(guest.frame.players.map(p=>p.id),[b.id])
  assert.equal(guest.frame.owner,b.id)
  await second.reject(a.room,a.token)
  assert.equal(second.hub.stats().reserved,0)
})

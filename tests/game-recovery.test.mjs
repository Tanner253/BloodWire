import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { attachGame } from 'bloodwire/server'
import { createTicketGate, createTicketIssuer } from '../tickets.mjs'
import arena from '../template/game.mjs'

// Obtain the actual room adapter through a loopback join. The synchronous
// assertions below run between server ticks, without a second game clock.
async function openRoom(t, rules = arena, count = 1) {
  const server = createServer()
  const hub = attachGame(server,rules)
  const sockets = []
  t.after(async () => {
    for (const ws of sockets) ws.terminate()
    await hub.close()
    server.close()
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  let room = ''
  for (let i=0; i<count; i++) {
    const ws = new WebSocket('ws://127.0.0.1:'+server.address().port+'/wire')
    sockets.push(ws)
    await once(ws,'open')
    ws.send(JSON.stringify({type:'join',room,name:'Guest'+i}))
    const welcome = JSON.parse((await once(ws,'message'))[0])
    assert.equal(welcome.type,'welcome')
    room = welcome.room
  }
  return hub.rooms.get(room)
}

function emptyGame({game,members}) {
  const reserved = new Map()
  for (const [id,m] of members) {
    game.leave(id)
    reserved.set(id,{...m,ws:null})
  }
  return reserved
}

test('checkpoint preserves the authoritative game, restores disconnected and rebuilds public reset seeds',async t=>{
  const calls = []
  const r = await openRoom(t,{
    ...arena,
    world() { calls.push('world'); return arena.world() },
    spawn(info) { calls.push(info); return {...arena.spawn(info),bag:[{count:3}]} },
    tick(ctx) { arena.tick({...ctx,emit:name=>calls.push(name)}) }
  },2)
  const {game,members} = r
  game.action('p1','dash',{},r.tick,members)
  for (let i=0; i<8; i++) game.step(++r.tick,members)
  assert.ok(calls.includes('spark'))
  const live = game.snapshot(members)
  const first = members.get('p1')
  first.seq = 43
  first.name = 'Renamed'
  const data = game.checkpoint(members)
  const saved = JSON.parse(JSON.stringify(data))
  assert.deepEqual(data,saved)
  assert.equal(saved.players[0].score,1)
  assert.equal(saved.players[0].ack,43)
  assert.equal(saved.players[0].name,'Renamed')
  assert.equal(saved.players[0].connected,true)
  assert.equal(live.players[0].name,'Guest0')
  assert.notEqual(saved.world.seed,arena.world().seed)
  assert.doesNotMatch(JSON.stringify(saved),/"token"|"ws"|"queue"|"auth"/)
  live.world.pickups[0].x = -5
  live.players[0].bag[0].count = -1
  assert.deepEqual(data,saved)

  const reserved = emptyGame(r)
  calls.length = 0
  game.restore(data,reserved)
  assert.deepEqual(calls,[])
  assert.deepEqual(data,saved)
  data.world.pickups[0].x = -10
  data.players[0].bag[0].count = -2
  for (const p of saved.players) p.connected = false
  assert.deepEqual(game.snapshot(reserved),saved)
  assert.throws(()=>game.restore(data,reserved),/empty game/)
  game.reset()
  assert.deepEqual(calls,[
    'world',{id:'p1',name:'Renamed',index:0,bot:false},{id:'p2',name:'Guest1',index:1,bot:false}
  ])
  assert.equal(game.snapshot(reserved).players[0].score,0)
})

test('invalid rosters and malformed checkpoints leave the game empty for a valid restore',async t=>{
  const r = await openRoom(t,arena,2)
  const data = r.game.checkpoint(r.members)
  const reserved = emptyGame(r)
  for (const bad of [null,[],{}, {...data,extra:1}, {...data,world:[]},
    {...data,players:[data.players[0]]}, {...data,players:[null,null]}])
    assert.throws(()=>r.game.restore(bad,reserved),/checkpoint/)
  for (const patch of [{id:'p1'},{id:'p3'},{name:'Other'},{ack:1},{connected:0}]) {
    const bad = structuredClone(data)
    Object.assign(bad.players[1],patch)
    assert.throws(()=>r.game.restore(bad,reserved),/roster/)
  }
  for (const patch of [{id:'p3'},{index:0},{index:4},{ws:{}},{bot:true},{seq:2}]) {
    const bad = new Map(reserved)
    bad.set('p2',{...bad.get('p2'),...patch})
    assert.throws(()=>r.game.restore(data,bad),/roster/)
  }
  r.game.restore(data,reserved)
  assert.deepEqual(r.game.snapshot(reserved).world,data.world)
})

test('checkpoint rejects state that JSON would silently change, without invoking getters or toJSON',async t=>{
  const {game,members} = await openRoom(t)
  const {world,players} = game.snapshot(members)
  const shared = {}
  let invoked = false
  const hook = () => { invoked = true }
  for (const bad of [undefined,NaN,Infinity,-0,1n,Symbol(),hook,new Date(),new Set(),new Map(),
    new Uint8Array(1),Array(1),Object.assign([],{a:1}),{toJSON:hook},{[Symbol()]:1},
    Object.defineProperty({},'x',{get:hook,enumerable:true}),Object.defineProperty({},'hidden',{value:1}),
    JSON.parse('{"__proto__":1}'),new Proxy({},{}),[shared,shared],world]) {
    world.extra = bad
    assert.throws(()=>game.checkpoint(members),/JSON/)
  }
  delete world.extra
  players[0].extra = {child:undefined}
  assert.throws(()=>game.checkpoint(members),/JSON/)
  assert.equal(invoked,false)
})

test('game recording cannot wrap recovering rooms',()=>{
  assert.throws(()=>attachGame(createServer(),arena,{record:()=>arena,recovery:{}}),/record and recovery/)
})

test('a ticket match reopens from disk without rerunning world or spawn and requires both proofs',{timeout:10000},async t=>{
  const cache = join(import.meta.dirname,'..','.cache')
  mkdirSync(cache,{recursive:true})
  const directory = mkdtempSync(join(cache,'ticket-restart-'))
  const recovery = {directory,key:randomBytes(32).toString('base64url'),gameVersion:'score-v1'}
  const secret = randomBytes(32).toString('base64url')
  const issue = createTicketIssuer({secret})
  const calls = []
  const rules = {
    world() { calls.push('world'); return {round:1} },
    spawn() { calls.push('spawn'); return {score:0} },
    move() {},
    action({world,player,emit}) {
      world.round++
      player.score += 10
      emit('awarded')
    }
  }
  let hub,server
  async function start() {
    server = createServer()
    hub = attachGame(server,rules,{recovery,ticketGate:createTicketGate({secret})})
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
  }
  async function connect(auth,room='',token) {
    const ws = new WebSocket('ws://127.0.0.1:'+server.address().port+'/wire')
    await once(ws,'open')
    ws.send(JSON.stringify({type:'join',auth,room,token}))
    const reply = JSON.parse((await once(ws,'message'))[0])
    return {ws,reply}
  }
  t.after(async ()=>{
    await hub?.close()
    server?.close()
    rmSync(directory,{recursive:true,force:true})
  })
  await start()
  const userId = 'account-one'
  const original = issue({userId,room:''})
  const {ws,reply} = await connect(original)
  assert.equal(reply.type,'welcome')
  const {room,token,id} = reply
  const awarded = new Promise(resolve=>ws.on('message',buffer=>{
    if (JSON.parse(buffer).name === 'awarded') resolve()
  }))
  ws.send(JSON.stringify({type:'input',seq:91,x:1,y:0}))
  ws.send(JSON.stringify({type:'action',name:'score'}))
  await awarded
  await hub.close()
  server.close()

  await start()
  assert.equal(hub.stats().restoredSeats,1)
  assert.deepEqual(calls,['world','spawn'])
  const reserved = hub.rooms.get(room)
  const data = reserved.game.snapshot(reserved.members)
  assert.equal(data.world.round,2)
  assert.deepEqual(data.players,[{id,name:'Pilot',score:10,connected:false,ack:91}])
  const fresh = issue({userId,room})
  for (const [auth,proof] of [[fresh,token],[fresh,undefined],[original,'bad']]) {
    const denied = await connect(auth,room,proof)
    assert.equal(denied.reply.type,'error')
    assert.match(denied.reply.message,/denied/)
  }
  const back = await connect(original,room,token)
  assert.equal(back.reply.type,'welcome')
  assert.equal(back.reply.id,id)
  assert.equal(back.reply.seq,91)
  const frame = JSON.parse((await once(back.ws,'message'))[0])
  assert.equal(frame.type,'frame')
  assert.equal(frame.players[0].connected,true)
  assert.equal(frame.players[0].score,10)
  assert.deepEqual(calls,['world','spawn'])
})

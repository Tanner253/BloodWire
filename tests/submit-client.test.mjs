import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {WebSocketServer} from 'ws'
import {connectGame} from 'bloodwire'

// No frames or server game rules. Control each welcome and receipt separately
// to exercise the client across real socket loss and replacement sessions.
async function fixture(t,welcomes = [],options = {}) {
  const server = new WebSocketServer({host:'127.0.0.1',port:0})
  const sockets = [], requests = [], joins = [], commands = []
  let game
  t.after(async ()=>{
    game?.close()
    for (const ws of sockets) ws.terminate()
    await new Promise(done=>server.close(done))
  })
  server.on('connection',ws=>{
    const index = sockets.push(ws)-1
    ws.on('error',()=>{})
    ws.on('message',(bytes,binary)=>{
      if (binary) return
      const msg = JSON.parse(bytes)
      if (msg.type === 'join') {
        joins.push(msg)
        ws.send(JSON.stringify({type:'welcome',room:'TEST123',id:'p1',token:'original',
          owner:true,tools:true,submitSeq:0,...welcomes[index]}))
      } else if (msg.type === 'submit') requests.push(msg)
      else if (msg.type !== 'ping') commands.push(msg)
    })
  })
  await once(server,'listening')
  const url = 'ws://127.0.0.1:'+server.address().port+'/wire'
  game = await connectGame({url,reconnectTimeoutMs:8000,...options})
  async function request(index) {
    const until = performance.now()+3500
    while (!requests[index]) {
      if (performance.now() >= until) throw Error('Missing submission '+index)
      await delay(5)
    }
    return requests[index]
  }
  function receipt({seq,key},changes = {}) {
    sockets.at(-1).send(JSON.stringify({type:'receipt',seq,key,tick:51,status:'processed',...changes}))
  }
  return {game,sockets,requests,request,joins,commands,receipt}
}

test('submit copies the request, ignores mismatched receipts and retries while legacy actions stay independent',async t=>{
  const {game,request,receipt,commands,requests} = await fixture(t,[{submitSeq:5}])
  assert.equal(game.latest,null)
  assert.equal(game.interruptReceipt(),true)
  const data = {inventory:[{name:'spark',count:3}]}
  const sent = game.submit('claim.item',data)
  data.inventory[0].count = 100
  assert.equal(game.interruptReceipt(),false)
  await assert.rejects(game.submit('second'),{code:'BUSY'})
  assert.equal(game.action('dash'),true)
  const first = await request(0)
  assert.match(first.key,/^[0-9a-f]{32}$/)
  assert.deepEqual(first,{type:'submit',seq:6,key:first.key,name:'claim.item',data:{inventory:[{name:'spark',count:3}]}})
  for (const bad of [{key:'wrong'},{seq:7},{tick:-1},{tick:0.5},{status:'ok'}]) receipt(first,bad)
  assert.deepEqual(await request(1),first)
  assert.deepEqual(commands,[{type:'dropReceipt'},{type:'action',name:'dash',data:{}}])
  receipt(first)
  assert.deepEqual(await sent,{seq:6,tick:51,status:'processed'})
  const second = game.submit('again')
  const next = await request(2)
  assert.notEqual(first.key,next.key)
  assert.deepEqual(next.data,{})
  receipt(first)
  receipt(next,{status:'rejected',tick:0})
  assert.deepEqual(await second,{seq:7,tick:0,status:'rejected'})
  await delay(450)
  assert.equal(requests.length,3)
})

test('a lost receipt is requested again on repeated resumes even when welcome confirms its sequence',async t=>{
  const {game,sockets,joins,request,receipt} = await fixture(t,[{submitSeq:15},{submitSeq:16},{submitSeq:16}])
  const pending = game.submit('pick',{id:1})
  const first = await request(0)
  assert.equal(first.seq,16)
  for (let i=0; i<2; i++) {
    sockets[i].terminate()
    assert.deepEqual(await request(i+1),first)
    assert.equal(joins[i+1].token,'original')
  }
  receipt(first)
  assert.deepEqual(await pending,{status:'processed',seq:16,tick:51})
  const next = game.submit('pick',{id:2})
  receipt(await request(3))
  assert.equal((await next).seq,17)
})

for (const [field,change] of Object.entries({
  token:{token:'new'}, room:{room:'NEWROOM'}, id:{id:'p2'},
  unsupported:{submitSeq:undefined}, superseded:{submitSeq:20}
})) {
  test('reconnect never transfers a pending action across '+field+' changes',async t=>{
    const {game,sockets,requests,request,receipt} = await fixture(t,[{submitSeq:8},change])
    const failed = assert.rejects(game.submit('pick'),{code:'UNKNOWN'})
    await request(0)
    sockets[0].terminate()
    await failed
    assert.equal(game.status,'online')
    assert.equal(requests.length,1)
    if (field==='unsupported') {
      await assert.rejects(game.submit('new'),{code:'UNAVAILABLE'})
      return
    }
    const fresh = game.submit('new')
    const next = await request(1)
    assert.equal(next.name,'new')
    assert.equal(next.seq,field==='superseded' ? 21 : 1)
    receipt(next)
    await fresh
  })
}

test('timeouts and conflicts release the slot and late receipts cannot resolve a subsequent action',async t=>{
  const {game,request,receipt,requests} = await fixture(t)
  await assert.rejects(game.submit('lost',{}, {timeoutMs:80}),{code:'UNKNOWN'})
  const first = await request(0)
  const conflict = assert.rejects(game.submit('conflict'),{code:'UNKNOWN'})
  const second = await request(1)
  assert.equal(second.seq,first.seq+1)
  receipt(first)
  receipt(second,{status:'conflict'})
  await conflict
  const final = game.submit('finish')
  receipt(await request(2))
  assert.equal((await final).seq,3)
  await delay(450)
  assert.equal(requests.length,3)
})

test('a deadline covers reconnect time and a stale welcome cannot rewind the issued sequence',{timeout:6000},async t=>{
  const {game,sockets,request,receipt,requests} = await fixture(t)
  const online = new Promise(resolve=>game.on('status',status=>{if (status==='online') resolve()}))
  const timeout = assert.rejects(game.submit('lost',{}, {timeoutMs:100}),{code:'UNKNOWN'})
  await request(0)
  sockets[0].terminate()
  await timeout
  await online
  const fresh = game.submit('fresh')
  const next = await request(1)
  assert.equal(next.seq,2)
  receipt(next)
  await fresh
  assert.equal(requests.length,2)
})

test('submissions during a closing socket or reconnect cannot leak into the resumed session',async t=>{
  const {game,requests} = await fixture(t)
  const retry = new Promise(resolve=>game.on('status',status=>{if (status==='reconnecting') resolve()}))
  assert.equal(game.interrupt(),true)
  await assert.rejects(game.submit('closing'),{code:'UNAVAILABLE'})
  await retry
  await assert.rejects(game.submit('reconnecting'),{code:'UNAVAILABLE'})
  assert.equal(game.interruptReceipt(),false)
  game.close()
  assert.equal(requests.length,0)
})

test('inspecting caller data cannot replace an in-flight submission',async t=>{
  const {game,request,receipt,requests} = await fixture(t)
  let inner
  const data = new Proxy({},{ownKeys() {
    inner = game.submit('inner')
    return []
  }})
  await assert.rejects(game.submit('outer',data),{code:'BUSY'})
  const sent = await request(0)
  assert.equal(sent.name,'inner')
  receipt(sent)
  await inner
  assert.equal(requests.length,1)
})

for (const explicit of [true,false]) {
  test((explicit ? 'explicit close' : 'socket loss without auto reconnect')+' ends a pending receipt',async t=>{
    const {game,request,sockets} = await fixture(t,[],{autoReconnect:explicit})
    if (!explicit) assert.equal(game.interruptReceipt(),false)
    const failed = assert.rejects(game.submit('lost'),{code:'UNKNOWN'})
    await request(0)
    if (explicit) game.close()
    else sockets[0].terminate()
    await failed
    assert.equal(game.status,'offline')
    assert.equal(game.interruptReceipt(),false)
    await assert.rejects(game.submit('again'),{code:'UNAVAILABLE'})
  })
}

test('legacy welcomes and disabled tools do not enable the receipt interruption command',async t=>{
  for (const submitSeq of [undefined,null,-1,0x100000000]) {
    const {game} = await fixture(t,[{submitSeq}])
    assert.equal(game.interruptReceipt(),false)
    await assert.rejects(game.submit('pick'),{code:'UNAVAILABLE'})
    assert.equal(game.action('pick'),true)
    game.close()
  }
  const {game,request,receipt,commands} = await fixture(t,[{tools:false}])
  assert.equal(game.interruptReceipt(),false)
  const sent = game.submit('pick')
  receipt(await request(0))
  await sent
  assert.deepEqual(commands,[])
})

test('invalid requests fail locally, UTF-8 size is exact and a uint32 sequence never wraps',async t=>{
  const {game,request,receipt} = await fixture(t,[{submitSeq:0xfffffffe}])
  const cycle = {}
  cycle.self = cycle
  let nested = true
  for (let i=0; i<16; i++) nested = {item:nested}
  for (const data of [cycle,Array(1),BigInt(1),()=>0,NaN,Infinity,new Map(),{a:undefined},
    nested,{nested:{constructor:1}},JSON.parse('{"__proto__":true}')])
    await assert.rejects(game.submit('pick',data),TypeError)
  for (const name of ['','123','bad name',null,'a'.repeat(49)])
    await assert.rejects(game.submit(name),TypeError)
  for (const timeoutMs of [0,-1,0.5,Infinity,0x80000000])
    await assert.rejects(game.submit('pick',{}, {timeoutMs}),RangeError)
  await assert.rejects(game.submit('pick','é'.repeat(1024)),RangeError)
  const sent = game.submit('pick','é'.repeat(1023))
  receipt(await request(0))
  assert.equal((await sent).seq,0xffffffff)
  assert.equal(game.interruptReceipt(),false)
  await assert.rejects(game.submit('pick'),{code:'UNAVAILABLE'})
})

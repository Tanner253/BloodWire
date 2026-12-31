import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {randomBytes} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {WebSocket} from 'ws'
import {attachGame} from '../game.mjs'
import {connectGame} from '../web/client.js'
import forge from '../examples/forge/game.mjs'

async function setup(t,options={},rules=forge) {
  const clients=[]
  const server=createServer(),hub=attachGame(server,rules,options)
  t.after(async()=>{
    for(const client of clients)client.close()
    await hub.close()
    server.close()
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const url='ws://127.0.0.1:'+server.address().port+'/wire'
  async function raw(room,token) {
    const ws=new WebSocket(url)
    clients.push(ws)
    await once(ws,'open')
    const messages=[]
    ws.on('message',bytes=>messages.push(JSON.parse(bytes)))
    const send=data=>ws.send(JSON.stringify(data))
    async function expect(type,when=()=>true) {
      const end=performance.now()+3500
      while(performance.now()<end){
        const index=messages.findIndex(m=>m.type===type && when(m))
        if(index>=0)return messages.splice(index,1)[0]
        await sleep(5)
      }
      throw Error('Waiting for '+type)
    }
    send({type:'join',room,token})
    return {...await expect('welcome'),ws,send,expect,messages}
  }
  async function client(room) {
    const game=await connectGame({url,room})
    clients.push(game)
    return game
  }
  return {hub,raw,client}
}

const brew={type:'submit',seq:1,key:'a'.repeat(32),name:'brew',data:{}}
const request=async (peer,msg=brew)=>{
  peer.send(msg)
  return peer.expect('receipt')
}

test('the authorizing seat alone gets its receipt, retry runs neither hook twice',async t=>{
  let validations=0,calls=0
  const {raw,hub}=await setup(t,{},{
    ...forge,
    validateAction(...args){validations++;return forge.validateAction(...args)},
    action(...args){calls++;forge.action(...args)}
  })
  const a=await raw(),b=await raw(a.room)
  assert.equal(a.submitSeq,0)
  const result=await request(a)
  assert.equal(result.status,'processed')
  assert.equal(result.key,brew.key)
  assert.deepEqual(await request(a),result)
  assert.deepEqual([calls,validations],[1,1])
  const frame=await b.expect('frame',f=>f.players[0].potions===1)
  assert.ok(!JSON.stringify(frame).includes(brew.key))
  assert.ok(!b.messages.some(m=>m.type==='receipt'))
  assert.equal((await request(b)).status,'processed')
  const rejected={...brew,seq:2,key:'b'.repeat(32),data:{quantity:20}}
  const refusal=await request(a,rejected)
  assert.equal(refusal.status,'rejected')
  assert.deepEqual(await request(a,rejected),refusal)
  assert.deepEqual([calls,validations],[2,3])
  assert.deepEqual([hub.stats().receiptReplays,hub.stats().submitsProcessed,hub.stats().submitsRejected],[2,2,1])
})

test('stale, reordered and changed requests cannot spend twice or poison future actions',async t=>{
  const {raw,hub}=await setup(t)
  const a=await raw()
  const first=await request(a)
  for(const mutation of [{data:{quantity:1}},{key:'b'.repeat(32)},{name:'restock'},{seq:4098}]){
    assert.equal((await request(a,{...brew,...mutation})).status,'conflict')
  }
  assert.deepEqual(await request(a),first)
  for(const invalid of [{seq:0},{seq:1.1},{seq:0x100000000},{key:'X'},{data:'€'.repeat(700)},{name:'bad name'},{data:undefined}]){
    a.send({...brew,...invalid})
  }
  const later=await request(a,{...brew,key:'c'.repeat(32),seq:3})
  assert.equal(later.seq,3)
  assert.equal(later.status,'processed')
  assert.equal((await request(a)).status,'conflict')
  assert.deepEqual([hub.stats().submitsProcessed,hub.stats().malformed,hub.stats().submitConflicts],[2,7,5])
  const frame=await a.expect('frame',f=>f.players[0].potions===2)
  assert.deepEqual(frame.players.map(p=>[p.leaves,p.amber]),[[2,1]])
})

test('a dev cut before a receipt forces real SDK retry and one inventory change',async t=>{
  const {client,hub}=await setup(t,{allowTools:true})
  const observer=await client()
  const player=await client(observer.room)
  const statuses=[]
  player.on('status',s=>statuses.push(s))
  assert.ok(player.interruptReceipt())
  const receipt=await player.submit('brew')
  assert.deepEqual(statuses,['reconnecting','online'])
  assert.deepEqual([receipt.status,receipt.seq],['processed',1])
  assert.equal(hub.stats().receiptReplays,1)
  const end=performance.now()+3500
  while([observer,player].some(c=>!c.latest?.players.every(p=>p.connected) || c.latest.players[1].potions!==1)){
    if(performance.now()>end)assert.fail('Both peers must see one potion')
    await sleep(10)
  }
  assert.equal((await player.submit('brew',{quantity:20})).status,'rejected')
  assert.equal(hub.stats().submitsProcessed,1)
})

test('production ignores the fault switch, legacy inputs and confirmed actions share their rate limit',async t=>{
  const {raw,hub,client}=await setup(t)
  const a=await raw()
  a.send({type:'dropReceipt'})
  assert.equal((await request(a)).status,'processed')
  for(let i=0;i<29;i++)a.send({type:'action',name:'brew'})
  a.send(brew)
  a.send({type:'ping',time:123})
  await a.expect('pong')
  assert.equal(hub.stats().rateLimited,1)
  assert.equal(hub.stats().receiptReplays,0)
  const c=await client(a.room)
  assert.equal(c.interruptReceipt(),false)
})

test('without an action hook submit is unavailable',async t=>{
  const {client}=await setup(t,{}, {move(){}})
  const c=await client()
  await assert.rejects(c.submit('brew'),{code:'UNAVAILABLE'})
})

test('a failed checkpoint exposes neither a positive receipt nor an updated frame',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'bw-receipt-'))
  try{
    const key=randomBytes(32).toString('hex')
    const recovery={directory,key,gameVersion:'forge-v1'}
    const {raw,hub}=await setup(t,{recovery},{...forge,action(ctx,...args){
      forge.action(ctx,...args)
      ctx.player.bad=undefined
    }})
    const a=await raw()
    const stopped=once(a.ws,'close')
    a.send(brew)
    assert.equal((await stopped)[0],1011)
    assert.equal(hub.stats().recoveryFailed,1)
    assert.ok(!a.messages.some(m=>m.type==='receipt' || m.players?.[0]?.potions===1))
    await hub.close()
    const next=await setup(t,{recovery})
    try{
      const b=await next.raw(a.room,a.token)
      assert.equal(b.submitSeq,0)
      assert.equal((await b.expect('frame')).players[0].potions,0)
      assert.equal((await request(b)).status,'processed')
    }finally{await next.hub.close()}
  }finally{await rm(directory,{force:true,recursive:true,maxRetries:3})}
})

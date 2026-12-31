// End-to-end ambiguity test. Only this supervisor can kill its own child.
// No control routes, remote shell, game-facing fault flags or stored test keys.
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {randomBytes,timingSafeEqual} from 'node:crypto'
import {once} from 'node:events'
import {mkdtemp,rm} from 'node:fs/promises'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {attachGame} from '../game.mjs'
import {connectGame} from '../web/client.js'
import forge from '../examples/forge/game.mjs'

const [role='local',build,port,directory,bind]=process.argv.slice(2)
const fresh=()=>randomBytes(32).toString('hex')
const secret=role==='local'?fresh():process.env.BLOODWIRE_TEST_KEY
assert.ok(/^[a-f0-9]{64}$/.test(secret),'Supply a fresh 64-character hex test key')
const bag=({leaves,amber,potions})=>({leaves,amber,potions})

async function host(){
  if (!process.send || !['A','B'].includes(build)) throw Error('Use the test supervisor')
  process.once('disconnect',()=>process.exit(0))
  const server=createServer((_,response)=>{response.writeHead(404);response.end()})
  server.maxConnections=8
  let runs=0, captured=false
  const hub=attachGame(server,{
    ...forge,
    action(ctx,name,data){
      runs++
      if(build==='A' && !captured){
        // Only the fixture intercepts outbound traffic. The actual SDK
        // checkpoints first, then invokes this socket's send method.
        const socket=hub.rooms.get(ctx.room).members.get(ctx.player.id).ws
        const write=socket.send.bind(socket)
        socket.send=text=>{
          const msg=JSON.parse(text)
          if(msg.type!=='receipt')return write(text)
          if(!captured){
            captured=true
            process.send({phase:'withheld',runs,seq:msg.seq,tick:msg.tick,bag:bag(ctx.player)})
          }
        }
      }
      forge.action(ctx,name,data)
    }
  },{
    maxClients:4,maxRooms:1,
    authorize:({auth})=>typeof auth==='string' && /^[a-f0-9]{64}$/.test(auth) &&
      timingSafeEqual(Buffer.from(secret),Buffer.from(auth)),
    recovery:{directory,gameVersion:'forge-v1',key:process.env.BLOODWIRE_RECOVERY_KEY}
  })
  server.listen(Number(port),bind)
  await once(server,'listening')
  process.send({phase:'ready',port:server.address().port,restoredSeats:hub.stats().restoredSeats})
  process.once('message',async msg=>{
    if(msg!=='stop')return
    const {receiptReplays,submitsProcessed,recoveryFailed}=hub.stats()
    process.send({phase:'verified',runs,receiptReplays,submitsProcessed,recoveryFailed})
    await hub.close()
    server.close(()=>process.disconnect())
  })
}

async function exercise(url){
  const clients=[],losses=new Set(),returns=new Set()
  const start=performance.now()
  const events=[]
  function sample(state,extra={}){
    events.push({ms:Math.round((performance.now()-start)*10)/10,state,...extra})
  }
  async function connect(name,room){
    const c=await connectGame({name,room,url,auth:secret,timeoutMs:12000})
    clients.push(c)
    c.on('status',status=>{
      if(status==='reconnecting')losses.add(name)
      if(status==='online' && losses.has(name))returns.add(name)
    })
    return c
  }
  async function agree(potions){
    const deadline=performance.now()+12000
    while(performance.now()<deadline){
      const views=clients.map(c=>c.latest?.players)
      if(views.every(players=>players?.length===2 && players.every(p=>p.connected && p.ack>0) &&
          players[0].potions===potions)){
        const bags=views.map(players=>bag(players[0]))
        assert.deepEqual(bags[0],bags[1])
        return bags[0]
      }
      await delay(10)
    }
    throw Error('Both peers must agree on the inventory')
  }
  try{
    const a=await connect('Maker'),b=await connect('Observer',a.room)
    const ids=[a.room,a.id,b.id]
    const before=await agree(0)
    assert.deepEqual(before,{leaves:6,amber:3,potions:0})
    sample('before',before)
    const receipt=await a.submit('brew',{}, {timeoutMs:15000})
    assert.equal(receipt.status,'processed')
    assert.equal(receipt.seq,1)
    sample('receipt',receipt)
    const after=await agree(1)
    assert.deepEqual(after,{leaves:4,amber:2,potions:1})
    assert.equal(losses.size,2)
    assert.equal(returns.size,2)
    assert.deepEqual([a.room,a.id,b.id],ids)
    assert.equal(a.room,b.room)
    sample('both verified',after)
    return {transport:new URL(url).protocol.slice(0,-1),clients:2,disconnects:losses.size,
      rejoined:returns.size,events}
  }finally{for(const c of clients)c.close()}
}

async function supervise(){
  const folder=await mkdtemp(join(tmpdir(),'bloodwire-forge-'))
  const env={...process.env,BLOODWIRE_TEST_KEY:secret,BLOODWIRE_RECOVERY_KEY:fresh()}
  let child,exit,exerciseRun
  const edge=role==='edge'
  let listen=edge?4000:0
  const message=async()=>Promise.race([
    once(child,'message',{signal:AbortSignal.timeout(60000)}).then(([msg])=>msg),
    exit.then(()=>{throw Error('Test host exited prematurely')})
  ])
  async function launch(letter){
    child=fork(import.meta.filename,['host',letter,String(listen),folder,edge?'0.0.0.0':'127.0.0.1'],
      {env,windowsHide:true,stdio:['ignore','ignore','inherit','ipc']})
    exit=once(child,'exit')
    const ready=await message()
    assert.equal(ready.phase,'ready')
    assert.equal(ready.restoredSeats,letter==='A'?0:2)
    listen=ready.port
    console.error('READY',letter,child.pid,ready.restoredSeats)
  }
  try{
    await launch('A')
    const withheld=message()
    if(!edge){
      exerciseRun=exercise('ws://127.0.0.1:'+listen+'/wire')
      exerciseRun.catch(()=>child?.kill())
    }
    const cut=await withheld
    assert.equal(cut.phase,'withheld')
    assert.equal(cut.runs,1)
    assert.equal(cut.seq,1)
    assert.deepEqual(cut.bag,{leaves:4,amber:2,potions:1})
    child.kill('SIGKILL')
    assert.equal((await exit)[1],'SIGKILL')
    console.error('SIGKILL',child.pid,JSON.stringify(cut))
    await launch('B')
    const client=exerciseRun?await exerciseRun:await delay(6500)
    const result=message()
    child.send('stop')
    const summary=await result
    assert.equal(summary.phase,'verified')
    assert.equal(summary.runs,0)
    assert.equal(summary.submitsProcessed,0)
    assert.equal(summary.recoveryFailed,0)
    assert.ok(summary.receiptReplays>=1)
    assert.equal((await exit)[0],0)
    if(client)assert.equal(client.events[1].tick,cut.tick)
    console.error('PASS',JSON.stringify(summary))
    if(client)console.log(JSON.stringify(client))
  }finally{
    if(child && child.exitCode===null && child.signalCode===null){child.kill('SIGKILL');await exit}
    await rm(folder,{recursive:true,force:true,maxRetries:3})
  }
}

if(role==='host')await host()
else if(role==='client'){
  const url=new URL(process.env.BLOODWIRE_TEST_URL)
  assert.ok(url.protocol==='wss:' && url.pathname==='/wire' && !url.search && !url.hash && !url.username && !url.password)
  console.log(JSON.stringify(await exercise(url.href)))
}else if(role==='local'||role==='edge')await supervise()
else throw Error('Use local, client or edge')

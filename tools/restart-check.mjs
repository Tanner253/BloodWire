// Run locally with no arguments. For internet validation, use a short-lived
// isolated host behind a TLS edge and two clients on a separate machine.
import {fork} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename,dirname,join,resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {connectGame} from '../web/client.js'

const log=(...args)=>console.error(...args)
const round=n=>Math.round(n*10)/10
const sample=frame=>({tick:frame.tick,players:frame.players.map(({id,x,y,score,ack})=>({id,x,y,score,ack}))})
const state=frame=>({world:{...frame.world,build:null},
  players:frame.players.map(({ack,...p})=>p)})

async function play(url,auth,mode){
  const clients=[],frames=[],outages=[],returns=[],views=[new Map(),new Map()]
  let failed,origin,phase='before'
  const elapsed=()=>round(performance.now()-origin)
  async function until(predicate,reason,ms=18000){
    const deadline=performance.now()+ms
    while(!predicate()){
      if(failed)throw Error(failed)
      if(performance.now()>deadline)throw Error('Timeout waiting for '+reason)
      await delay(10)
    }
  }
  async function add(i){
    const peer=await connectGame({url,auth,room:clients[0]?.room||'',name:i?'Red':'White',timeoutMs:10000})
    clients.push(peer)
    peer.on('error',()=>{failed='Join or resume denied'})
    peer.on('status',s=>{
      if(s==='reconnecting' && !outages[i])outages[i]=elapsed()
      if(s==='online' && outages[i] && !returns[i])returns[i]=elapsed()
    })
    peer.on('frame',f=>{
      if(f.players.length!==2 || !f.players.every(p=>p.connected))return
      if(origin===undefined)origin=performance.now()
      if(!['A','B'].includes(f.world.build)){failed='Unknown server build';return}
      const view=views[i]
      view.set(f.tick,f)
      if(view.size>480)view.delete(view.keys().next().value)
      if(i===0)frames.push({...sample(f),ms:elapsed(),phase:f.world.build==='A'?'before':phase==='after'?'after':'restored'})
    })
    return peer
  }
  const common=build=>[...views[0].values()].filter(f=>f.world.build===build && views[1].has(f.tick))
  try{
    const a=await add(0),b=await add(1)
    const ids=[a.id,b.id],room=a.room
    assert.deepEqual(ids,['p1','p2'])
    assert.equal(b.room,room)
    await until(()=>common('A').length>=9,'two clients')
    assert.ok(a.action('dash'))
    await delay(400)
    assert.ok(b.action('dash'))
    await until(()=>common('A').some(f=>f.players.every(p=>p.score===1 && p.cooldown===0)),'both players to score')
    await until(()=>outages[0] && outages[1],'two lost connections')
    await until(()=>returns[0] && returns[1] && common('B').length>=7,'rejoin on build B')
    const before=common('A').at(-1), restored=common('B')[0]
    assert.deepEqual([a.id,b.id],ids)
    assert.equal(a.room,room)
    assert.equal(b.room,room)
    assert.ok(restored.tick>before.tick)
    assert.deepEqual(state(restored),state(before))
    for(let i=0;i<2;i++){
      assert.equal(restored.players[i].score,1)
      assert.ok(restored.players[i].ack>=before.players[i].ack)
    }
    // Move both avatars after rejoining. A welcome message alone cannot pass.
    phase='after'
    a.input(0,1)
    b.input(0,-1)
    await until(()=>common('B').some(f=>f.players.every((p,i)=>p.ack>restored.players[i].ack &&
      (p.y-restored.players[i].y)*(i?-1:1)>35)),'fresh acknowledged movement')
    const confirmed=elapsed()
    await delay(175)
    a.input(0,0)
    b.input(0,0)
    await delay(420)
    const after=common('B').at(-1)
    assert.ok(after.players.every(p=>p.score===1))
    for(const f of [before,restored,after])assert.deepEqual(f,views[1].get(f.tick))
    assert.ok(frames.every((f,i)=>!i || f.tick>frames[i-1].tick))
    const cutMs=Math.min(...outages)
    return {transport:url.startsWith('wss:')?'wss':'ws',players:2,roomLabel:'01',mode,
      before:sample(before),restored:sample(restored),after:sample(after),
      cutMs,recoveryMs:round(confirmed-cutMs),offlineMs:round(Math.max(...returns)-cutMs),
      restoredMs:frames.find(f=>f.phase==='restored').ms,frames}
  } finally {for(const client of clients)client.close()}
}

async function supervise(role,auth,mode){
  const root=resolve(tmpdir())
  const dir=await mkdtemp(join(root,'bw-restart-'))
  const env={...process.env,BLOODWIRE_TEST_KEY:auth,BLOODWIRE_RECOVERY_KEY:randomBytes(32).toString('hex')}
  let child,exit,local,port=role==='edge'?4000:0
  async function launch(build){
    child=fork(join(import.meta.dirname,'restart-host.mjs'),[build,String(port),dir,role],
      {env,windowsHide:true,stdio:['ignore','ignore','inherit','ipc']})
    exit=once(child,'exit')
    const receive=()=>Promise.race([once(child,'message',{signal:AbortSignal.timeout(90000)}).then(([m])=>m),
      exit.then(()=>{throw Error('Test host stopped unexpectedly')})])
    const msg=await receive()
    assert.ok(msg.ready)
    port=msg.ready
    assert.equal(msg.restoredSeats,build==='B'?2:0)
    assert.equal(msg.restoredRooms,build==='B'?1:0)
    log('READY',build,'pid',child.pid,'restored seats',msg.restoredSeats)
    const milestone=receive()
    if(role==='local' && build==='A'){
      local=play('ws://127.0.0.1:'+port+'/wire',auth,mode)
      local.catch(()=>{if(child?.exitCode===null && child.signalCode===null)child.kill()})
    }
    assert.equal((await milestone).milestone,build)
  }
  async function stop(signal){
    if(!child || child.exitCode!==null || child.signalCode!==null)return
    if(signal==='SIGTERM' && process.platform==='win32')child.send('stop')
    else child.kill(signal)
    const [code,sig]=await exit
    log('EXIT',signal,'pid',child.pid,code,sig)
    if(signal==='SIGTERM')assert.equal(code,0)
    else assert.equal(sig,'SIGKILL')
  }
  try{
    await launch('A')
    await delay(2100)
    await stop(mode)
    await delay(650)
    await launch('B')
    if(local){
      const data=await local
      log(`PASS · ${mode} · ticks ${data.before.tick} → ${data.restored.tick} · 2/2 seats, scores and positions retained · new movement confirmed at tick ${data.after.tick}`)
    }else await delay(4000)
    await stop('SIGTERM')
  }finally{
    if(child && child.exitCode===null && child.signalCode===null){child.kill('SIGKILL');await exit}
    if(dirname(dir)===root && basename(dir).startsWith('bw-restart-'))await rm(dir,{recursive:true,force:true,maxRetries:3})
  }
}

export async function runRestartCheck(mode='SIGKILL',role='local'){
  assert.ok(['local','edge','client'].includes(role) && ['SIGKILL','SIGTERM'].includes(mode))
  const auth=role==='local'?randomBytes(32).toString('hex'):process.env.BLOODWIRE_TEST_KEY
  if(!/^[a-f0-9]{64}$/.test(auth))throw Error('Use a new random test key for this run.')
  if(role==='client'){
    const endpoint=new URL(process.env.BLOODWIRE_TEST_URL)
    if(endpoint.protocol!=='wss:' || endpoint.username || endpoint.password || endpoint.pathname!=='/wire' ||
       endpoint.search || endpoint.hash)throw Error('Use a WSS URL ending in /wire.')
    console.log(JSON.stringify(await play(endpoint.href,auth,mode)))
  }else await supervise(role,auth,mode)
}

if(resolve(process.argv[1]||'')===import.meta.filename){
  const [role,mode]=process.argv.slice(2)
  await runRestartCheck(mode,role)
}

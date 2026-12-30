import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium} from 'playwright-core'
import {init,startGame} from '../dev.mjs'

// Play the real starter in one room with all four clients. Kill one socket
// mid-match and check that the other clients see the same player return.
const root = resolve(import.meta.dirname,'..')
const mono = process.env.UNITY_MONO || 'C:/Program Files/Unity/Hub/Editor/6000.6.4f1/Editor/Data/MonoBleedingEdge/bin/mono.exe'
const godot = process.env.GODOT || resolve(root,'.toolchain/godot/Godot_v4.5.1-stable_win64_console.exe')
const processes=[]
function launch(name,path,args){
  const proc=spawn(path,args,{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:18000})
  const log={name,out:'',proc}
  proc.stdout.on('data',chunk=>{log.out+=chunk})
  proc.stderr.on('data',chunk=>{log.out+=chunk})
  log.done=new Promise(ok=>{
    proc.once('error',e=>{log.out+=e.message;ok(-1)})
    proc.once('close',code=>ok(code))
  })
  processes.push(log)
}
async function until(check){
  const end=Date.now()+4000
  while(!check()){
    if(Date.now()>end) throw Error('Expected client did not join. Check its build and executable path.')
    await wait(15)
  }
}
await mkdir(join(root,'.cache'),{recursive:true})
const folder=await mkdtemp(join(root,'.cache/interop-'))
await init(folder)
await writeFile(join(folder,'public/check.html'),'<title>BloodWire interop</title>')
const app=await startGame({port:0,folder})
const port=new URL(app.url).port
let browser
try {
  browser=await chromium.launch({channel:'chrome'})
  const page=await browser.newPage()
  await page.goto(app.url+'/check.html')
  const roomCode=await page.evaluate(async()=>{
    const {connectGame}=await import('/bloodwire/client.js')
    const {move}=await import('/move.js')
    const game=await connectGame({move,name:'Web'})
    window.record={frames:[],events:[]}
    game.on('event',e=>record.events.push(e))
    game.on('frame',f=>{
      record.frames.push(f)
      const me=f.players.find(p=>p.id===game.id)
      if(f.players.length!==4)return
      const distance=p=>Math.hypot(p.x-me.x,p.y-me.y)
      const goal=f.world.pickups.slice().sort((a,b)=>distance(a)-distance(b))[0]
      const d=Math.max(distance(goal),1)
      game.input((goal.x-me.x)/d,(goal.y-me.y)/d)
      if(d>155 && me.cooldown===0 && me.dx*(goal.x-me.x)+me.dy*(goal.y-me.y)>d*.97) game.action('dash')
    })
    return game.room
  })
  console.log('Room',roomCode)
  const room=app.hub.rooms.get(roomCode)
  launch('Unity',mono,['.cache/unity-smoke/Smoke.exe','--url','ws://127.0.0.1:'+port+'/wire','--room',roomCode,'--seconds','10'])
  await until(()=>room.members.size===2)
  launch('Blood',resolve(root,'adapters/blood/bloodwire.exe'),[roomCode,port,'Blood','195'])
  await until(()=>room.members.size===3)
  launch('Godot',godot,['--headless','--path',resolve(root,'adapters/godot'),'--','--room',roomCode,'--port',port,'--smoke'])
  await until(()=>room.members.size===4)
  await wait(3000)
  for (const member of room.members.values()) {
    console.log(member.name,member.binaryInputs||0,'binary inputs')
    assert.ok(member.binaryInputs>0,member.name+' sent no binary input')
  }
  const unity=[...room.members.values()].find(p=>p.name==='Unity')
  const socket=unity.ws, seq=unity.seq, cut=room.tick
  socket.terminate()
  await until(()=>unity.ws && unity.ws!==socket && unity.seq>seq)
  const resumed=room.tick
  const statuses=await Promise.all(processes.map(p=>p.done))
  const record=await page.evaluate(()=>window.record)
  const {frames,events}=record
  const first=frames.find(f=>f.players.length===4)
  assert.ok(first)
  for(const [i,{name,out}] of processes.entries()){
    console.log(name,out.split(/\r?\n/).filter(l=>/players=4|^welcomes=/.test(l)).slice(-5).join('\n'))
    assert.equal(statuses[i],0,name+' exited with '+statuses[i])
    const roster=out.split(/\r?\n/).filter(l=>l.startsWith('ROSTER ') && l.includes(' players=4 '))
    assert.equal(roster.length,4,name+' roster missing')
    for(const line of roster) {
      const fields=Object.fromEntries(line.trim().split(' ').slice(1).map(s=>s.split('=')))
      assert.equal(+fields.tick,first.tick)
      const p=first.players.find(p=>p.id===fields.id)
      assert.equal(fields.name,p.name)
      for(const k of ['x','y','score']) assert.ok(Math.abs(+fields[k]-p[k])<0.001,name+' '+k+' mismatch')
    }
  }
  for(const p of first.players) {
    const later=frames.find(f=>f.players.some(q=>q.id===p.id && q.ack>0 && Math.hypot(q.x-p.x,q.y-p.y)>10))
    assert.ok(later,p.name+' did not move')
  }
  const before=frames.filter(f=>f.tick<=cut).at(-1).players.find(p=>p.id===unity.id)
  const away=frames.find(f=>f.tick>=cut && f.players.some(p=>p.id===unity.id && !p.connected))
  assert.ok(away)
  const back=frames.find(f=>f.tick>away.tick && f.players.some(p=>p.id===unity.id && p.connected))
  assert.ok(back)
  const after=back.players.find(p=>p.id===unity.id)
  assert.equal(after.score,before.score)
  assert.ok(events.some(e=>e.name==='spark'))
  await writeFile(join(root,'.cache/interop.json'),JSON.stringify({...record,room:roomCode,cut,resumed,away:away.tick,back:back.tick,id:unity.id}))
  console.log('PASS · 4 clients agreed on IDs, names, positions and scores at tick',first.tick)
  console.log('Unity',unity.id,'disconnected at tick',cut,'and resumed with score',after.score,'at',back.tick)
  console.log('Captured',frames.length,'snapshots and',events.length,'events.')
} catch (e) {
  for(const p of processes)console.error(p.name,p.out.slice(-1200))
  throw e
} finally {
  for(const {proc} of processes)if(proc.exitCode===null)proc.kill()
  await browser?.close()
  app.close()
}

// Exercise a real TLS listener, including the interval between "unready" and exit.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {existsSync} from 'node:fs'
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {get} from 'node:https'
import {join, resolve, dirname, basename} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {WebSocket} from 'ws'
import {startHost} from '../host.mjs'

const root = resolve(import.meta.dirname,'..')
const cache = join(root,'.cache')
const dockerMode = process.argv.includes('--docker')
const gitSSL = join(process.env.ProgramFiles || '', 'Git/usr/bin/openssl.exe')
const ssl = process.env.OPENSSL || (existsSync(gitSSL) ? gitSSL : 'openssl')
const run = (tool,args) => execFileSync(tool,args,{
  encoding:'utf8',stdio:'pipe',windowsHide:true,timeout:18000
}).trim()
const docker = (...args) => run('docker',args)
const auth = randomBytes(32).toString('base64url')
const clients = []
let app, container, port, origin, ca
await mkdir(cache,{recursive:true})
const tmp = await mkdtemp(join(cache,'life-'))
const cert = join(tmp,'certificate'), key = join(tmp,'private_key')
const joinKey = join(tmp,'join_key')

async function until(check,description,ms=3500) {
  const end = performance.now()+ms
  do {
    if (await check()) return
    await delay(30)
  } while (performance.now()<end)
  throw Error('Timed out waiting for '+description)
}

function probe(path) {
  return new Promise((ok,fail)=>{
    const req = get({hostname:'127.0.0.1',port,path,ca,servername:'localhost',
      headers:{Host:new URL(origin).host},agent:false,timeout:2000},res=>{
      res.resume()
      ok(res.statusCode)
    })
    req.on('error',fail)
    req.on('timeout',()=>req.destroy(Error('Timed out probing '+path)))
  })
}

async function enter(room,token) {
  const ws = new WebSocket('wss://127.0.0.1:'+port+'/wire',{
    ca,origin,headers:{Host:new URL(origin).host},handshakeTimeout:2000,
  })
  clients.push(ws)
  ws.on('error',()=>{})
  const peer = {ws,player:id=>peer.frame?.players.find(p=>p.id===id)}
  ws.on('message',raw=>{
    const msg = JSON.parse(raw)
    if (msg.type==='frame') peer.frame = msg
  })
  await once(ws,'open')
  const response = once(ws,'message',{signal:AbortSignal.timeout(3000)})
  ws.send(JSON.stringify({type:'join',name:'Player',auth,room,token}))
  return {...JSON.parse((await response)[0]),ws,player:peer.player}
}

try {
  run(ssl,['req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','1',
    '-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost,IP:127.0.0.1',
    '-out',cert,'-keyout',key])
  ca = await readFile(cert)
  await writeFile(joinKey,auth,{mode:0o600})
  if (dockerMode) {
    origin = 'https://localhost:9443'
    const user = process.getuid?.()
    assert.ok(user,'Run the container test as a non-root Linux user')
    const id = docker('run','-d','--read-only','--user',user+':'+process.getgid(),
      '--cap-drop=ALL','--security-opt=no-new-privileges','--publish','127.0.0.1::9443',
      '--mount','type=bind,src='+tmp+',dst=/run/secrets,readonly',
      '--env','BLOODWIRE_JOIN_KEY_FILE=/run/secrets/join_key','bloodwire:test',
      'template','--public','--cert','/run/secrets/certificate','--key','/run/secrets/private_key',
      '--bind','0.0.0.0','--origin',origin,'--drain-ms','12000')
    assert.match(id,/^[a-f0-9]{64}$/)
    container = id
    const addr = docker('port',container,'9443/tcp')
    assert.match(addr,/^127\.0\.0\.1:\d+$/)
    port = Number(addr.split(':')[1])
  } else {
    app = await startHost({folder:join(root,'template'),port:0,cert,key,public:true,
      env:{BLOODWIRE_JOIN_KEY_FILE:joinKey}})
    port = app.port
    origin = app.url
  }
  await until(async()=>await probe('/ready').catch(()=>0)===200,'TLS readiness',8000)
  assert.equal(await probe('/bloodwire/wirecore.wasm'),200)
  if (container) docker('exec',container,'node','deployment/health.mjs')
  const a = await enter()
  assert.equal(a.type,'welcome')
  const b = await enter(a.room)
  assert.equal(b.type,'welcome')
  a.ws.send(JSON.stringify({type:'action',name:'dash',data:{}}))
  await until(()=>b.player(a.id)?.score===1,'a server-awarded point')
  const start = performance.now()
  let closing
  if (container) docker('kill','--signal=TERM',container)
  else closing = app.drain(12000)
  await until(async()=>await probe('/ready')===503,'closed admission')
  assert.equal(await probe('/health'),200)
  const blocked = await enter(a.room)
  assert.equal(blocked.type,'error')
  assert.match(blocked.message,/draining/)
  a.ws.terminate()
  await until(()=>b.player(a.id)?.connected===false,'seat reservation')
  const back = await enter(a.room,a.token)
  assert.equal(back.type,'welcome')
  assert.equal(back.id,a.id)
  back.ws.send(JSON.stringify({type:'input',seq:1,x:0,y:0}))
  await until(()=>[b,back].every(client=>{
    const p = client.player(a.id)
    return p?.connected && p.score===1 && p.ack===1
  }),'both players to see the original point and new input')
  await Promise.all(clients.map(async ws=>{
    if (ws.readyState===WebSocket.CLOSED) return
    const done = once(ws,'close',{signal:AbortSignal.timeout(2000)})
    ws.terminate()
    await done
  }))
  if (container) assert.equal(docker('wait',container),'0')
  else await closing
  assert.ok(performance.now()-start<12000,'Host did not exit before the deadline')
  console.log('PASS '+(container?'Docker SIGTERM':'host drain')+' / WSS, readiness, admission, seat, score, fresh input, early exit')
} finally {
  clients.forEach(ws=>ws.terminate())
  await app?.close()
  if (container) docker('rm','-f',container)
  if (dirname(tmp)===cache && basename(tmp).startsWith('life-'))
    await rm(tmp,{recursive:true,force:true})
}

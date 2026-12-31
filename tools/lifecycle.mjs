// Exercise a real TLS listener, including the interval between "unready" and exit.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {existsSync} from 'node:fs'
import {chmod, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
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
let app, container, volume, port, origin, ca
await mkdir(cache,{recursive:true})
const tmp = await mkdtemp(join(cache,'life-'))
const secrets = dockerMode ? join(tmp,'secrets') : tmp
const cert = join(secrets,'certificate'), key = join(secrets,'private_key')
const joinKey = join(secrets,'join_key')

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

function removeContainer() {
  if (!container) return
  docker('rm','-f',container)
  container = null
}

async function launch() {
  container = 'bloodwire-life-'+randomBytes(12).toString('hex')
  const id = docker('run','-d','--name',container,'--read-only','--group-add',String(process.getgid()),
    '--cap-drop=ALL','--security-opt=no-new-privileges','--publish','127.0.0.1::9443',
    '--mount','type=bind,src='+secrets+',dst=/run/secrets,readonly',
    '--env','BLOODWIRE_JOIN_KEY_FILE=/run/secrets/join_key',
    ...(volume ? ['--mount','type=volume,src='+volume+',dst=/var/lib/bloodwire',
      '--env','BLOODWIRE_RECOVERY_KEY_FILE=/run/secrets/recovery_key'] : []),
    'bloodwire:test','template','--public','--cert','/run/secrets/certificate','--key','/run/secrets/private_key',
    '--bind','0.0.0.0','--origin',origin,'--drain-ms','12000',
    ...(volume ? ['--recovery-dir','/var/lib/bloodwire/recovery','--game-version','lifecycle-v1'] : []))
  assert.match(id,/^[a-f0-9]{64}$/)
  const addr = docker('port',container,'9443/tcp')
  assert.match(addr,/^127\.0\.0\.1:\d+$/)
  port = Number(addr.split(':')[1])
  await until(async()=>await probe('/ready').catch(()=>0)===200,'container readiness',8000)
}

async function replaceAfterCrash() {
  removeContainer()
  volume = 'bloodwire-life-'+randomBytes(12).toString('hex')
  assert.equal(docker('volume','create',volume),volume)
  const recoveryKey = join(secrets,'recovery_key')
  await writeFile(recoveryKey,randomBytes(32).toString('base64url'),{mode:0o600})
  await chmod(recoveryKey,0o640)
  await launch()
  const a = await enter()
  assert.equal(a.type,'welcome')
  const b = await enter(a.room)
  assert.equal(b.type,'welcome')
  a.ws.send(JSON.stringify({type:'input',seq:4,x:0,y:0}))
  a.ws.send(JSON.stringify({type:'action',name:'dash',data:{}}))
  await until(()=>b.player(a.id)?.score===1 && b.player(a.id).ack===4,'the point before SIGKILL')
  const y = b.player(a.id).y
  docker('kill','--signal=KILL',container)
  assert.equal(docker('wait',container),'137')
  removeContainer()
  await launch()
  const back = await enter(a.room,a.token)
  const other = await enter(b.room,b.token)
  for (const [old,now] of [[a,back],[b,other]]) {
    assert.deepEqual([now.type,now.room,now.id],['welcome',old.room,old.id])
  }
  assert.equal(back.seq,4)
  back.ws.send(JSON.stringify({type:'input',seq:5,x:0,y:-1}))
  await until(()=>[back,other].every(peer=>{
    const p = peer.player(a.id)
    return p?.connected && peer.player(b.id)?.connected && p.score===1 && p.ack===5 && p.y<y
  }),'restored roster, point and new movement')
  console.log('PASS Docker SIGKILL / replacement container restored two seats, score and fresh movement')
}

try {
  if (dockerMode) {
    assert.ok(process.getuid?.(),'Run the container test as a non-root Linux user')
    // Keep the parent 0700 on the host. Only the nested read-only mount is
    // shared with the image's node user via the test runner's group.
    await mkdir(secrets,{mode:0o750})
    await chmod(secrets,0o750)
  }
  run(ssl,['req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','1',
    '-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost,IP:127.0.0.1',
    '-out',cert,'-keyout',key])
  ca = await readFile(cert)
  await writeFile(joinKey,auth,{mode:0o600})
  if (dockerMode) {
    origin = 'https://localhost:9443'
    for (const path of [cert,key,joinKey]) await chmod(path,0o640)
    await launch()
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
  if (dockerMode) await replaceAfterCrash()
} finally {
  clients.forEach(ws=>ws.terminate())
  try {
    await app?.close()
    removeContainer()
  } finally {
    try { if (volume) docker('volume','rm',volume) }
    finally {
      if (dirname(tmp)===cache && basename(tmp).startsWith('life-'))
        await rm(tmp,{recursive:true,force:true})
    }
  }
}

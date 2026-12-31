import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {get} from 'node:https'
import {once} from 'node:events'
import {execFileSync, spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir, mkdtemp, readFile, rm} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {createInterface} from 'node:readline'
import {setTimeout as delay} from 'node:timers/promises'
import {WebSocket} from 'ws'
import {createHub} from '../hub.mjs'
import {host, startHost} from '../host.mjs'
import {createTicketIssuer} from '../tickets.mjs'

const root = resolve(import.meta.dirname,'..')
const timeout = 8000

async function connect(t, url, ca) {
  const ws = new WebSocket(url + '/wire',{ca,handshakeTimeout:2500})
  ws.on('error',()=>{})
  t.after(()=>ws.terminate())
  await once(ws,'open')
  return ws
}

async function receive(ws, match = () => true) {
  const signal = AbortSignal.timeout(3000)
  for (;;) {
    const [data] = await once(ws,'message',{signal})
    const msg = JSON.parse(data)
    if (match(msg)) return msg
  }
}

function joinRoom(ws, fields = {}) {
  const first = receive(ws)
  ws.send(JSON.stringify({type:'join',name:'Tester',...fields}))
  return first
}

async function local(t, options = {}) {
  const server = createServer()
  const hub = createHub(server,options)
  t.after(async () => {
    await hub.close()
    await new Promise(done=>server.close(done))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const socket = () => connect(t,'ws://127.0.0.1:'+server.address().port)
  return {hub,socket}
}

test('admission is checked at join time and a reserved seat keeps its state', {timeout}, async t => {
  const {hub,socket} = await local(t,{graceMs:3000})
  const first = await socket()
  const {room,id,token} = await joinRoom(first)
  const early = await socket()
  const pending = hub.drain(30000)
  assert.equal(hub.drain(0),pending)
  assert.equal(hub.stats().draining,1)
  const rejected = {type:'error',message:'Server is draining. New seats are closed.'}
  assert.deepEqual(await joinRoom(early),rejected)
  assert.deepEqual(await joinRoom(await socket(),{room}),rejected)
  assert.deepEqual(await joinRoom(await socket(),{room,token}),rejected)
  assert.equal(hub.stats().rooms,1)
  assert.equal(hub.stats().players,1)
  first.send(JSON.stringify({type:'sync',seq:3,state:{coins:7}}))
  await receive(first,msg=>msg.players?.[0]?.ack===3)
  first.close()
  await once(first,'close')
  assert.deepEqual(await joinRoom(await socket(),{room,token:'invalid'}),rejected)
  assert.equal(hub.stats().reserved,1)
  const back = await socket()
  const welcome = await joinRoom(back,{room,token})
  assert.deepEqual([welcome.type,welcome.id,welcome.update],['welcome',id,3])
  assert.equal((await receive(back)).players[0].state.coins,7)
  const stopped = once(back,'close')
  assert.equal(hub.close(),pending)
  await pending
  assert.equal((await stopped)[0],1001)
  assert.equal(hub.stats().drainRemainingMs,0)
})

test('drain waits for the last reservation across rooms, then ignores bots and idle upgrades', {timeout}, async t => {
  const {hub,socket} = await local(t,{graceMs:250,bots:1})
  const a = await socket(), b = await socket(), idle = await socket()
  await joinRoom(a)
  await joinRoom(b)
  assert.equal(hub.stats().bots,2)
  const stopped = once(idle,'close')
  const pending = hub.drain()
  a.close()
  await receive(b,msg=>msg.type==='frame' && hub.stats().rooms===1)
  assert.equal(hub.stats().players,1)
  b.close()
  await once(b,'close')
  for (let i=0; i<20 && hub.stats().players; i++) await delay(5)
  assert.equal(hub.stats().reserved,1)
  await pending
  assert.equal((await stopped)[0],1001)
  assert.equal(hub.stats().rooms,0)
  assert.equal(hub.stats().clients,0)
})

test('a bounded deadline closes active matches and rejects invalid configuration', {timeout}, async t => {
  const {hub,socket} = await local(t)
  for (const value of [-1,0.5,3600001,NaN,Infinity,'500']) {
    assert.throws(()=>hub.drain(value),RangeError)
    await assert.rejects(startHost({drainMs:value}),/drain-ms/)
  }
  await assert.rejects(host(['template','--drain-ms','']),/drain-ms/)
  assert.equal(hub.stats().draining,0)
  const player = await socket()
  await joinRoom(player)
  const stopped = once(player,'close')
  const start = performance.now()
  const pending = hub.drain(250)
  assert.equal(hub.stats().players,1)
  await pending
  assert.ok(performance.now()-start >= 225)
  assert.equal((await stopped)[0],1001)
  assert.equal(hub.stats().rooms,0)
  assert.equal(hub.stats().drainRemainingMs,0)
  assert.equal(hub.close(),pending)
})

test('empty servers drain without waiting for handshakes or the deadline', {timeout}, async t => {
  const {hub,socket} = await local(t)
  const idle = await socket()
  const stopped = once(idle,'close')
  await hub.drain(60000)
  assert.equal((await stopped)[0],1001)
})

function probe(url, ca, path, bearer) {
  const headers = bearer ? {Authorization:'Bearer '+bearer} : {}
  return new Promise((resolve,reject)=>{
    get(url,{ca,path,headers,agent:false,timeout:2000},res=>{
      let body = ''
      res.on('data',part=>{body+=part})
      res.on('end',()=>resolve([res.statusCode,body]))
    }).on('error',reject)
  }).then(([code,text])=>[code,JSON.parse(text)])
}

test('private TLS deployments', {timeout:25000}, async t => {
  const gitSSL = join(process.env.ProgramFiles || '', 'Git/usr/bin/openssl.exe')
  const openssl = process.env.OPENSSL || (existsSync(gitSSL) ? gitSSL : 'openssl')
  const cache = join(root,'.cache')
  await mkdir(cache,{recursive:true})
  const tmp = await mkdtemp(join(cache,'drain-test-'))
  t.after(()=>rm(tmp,{recursive:true,force:true}))
  const cert = join(tmp,'cert.pem'), key = join(tmp,'key.pem')
  try {
    execFileSync(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','1',
      '-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost,IP:127.0.0.1',
      '-out',cert,'-keyout',key],{windowsHide:true,stdio:'pipe'})
  } catch (err) {
    if (err.code === 'ENOENT') return t.skip('Set OPENSSL to run TLS checks')
    throw err
  }
  const ca = await readFile(cert)
  const secret = randomBytes(32).toString('base64url')
  const monitor = randomBytes(32).toString('base64url')

  await t.test('readiness drops but probes, gameplay and authorized ticket resumes continue', {timeout}, async t => {
    const env = {BLOODWIRE_TICKET_KEY:secret,BLOODWIRE_METRICS_KEY:monitor}
    const app = await startHost({cert,key,port:0,folder:join(root,'template'),env,drainMs:30000})
    t.after(()=>app.close())
    const socket = () => connect(t,app.url.replace('https:','wss:'),ca)
    const issue = createTicketIssuer({secret})
    const auth = issue({userId:'first',room:''})
    const player = await socket()
    const {room,id,token} = await joinRoom(player,{auth})
    assert.deepEqual(await probe(app.url,ca,'/ready'),[200,{ready:true}])
    const pending = app.drain()
    assert.equal(app.drain(100),pending)
    assert.deepEqual(await probe(app.url,ca,'/ready'),[503,{ready:false}])
    assert.deepEqual(await probe(app.url,ca,'/health'),[200,{ok:true}])
    const [status,stats] = await probe(app.url,ca,'/metrics',monitor)
    assert.equal(status,200)
    assert.ok(Object.values(stats).every(Number.isFinite))
    assert.equal(stats.draining,1)
    assert.ok(stats.drainRemainingMs>0 && stats.drainRemainingMs<=30000)
    const guest = issue({userId:'second',room})
    assert.match((await joinRoom(await socket(),{room,auth:guest})).message,/draining/)
    player.send(JSON.stringify({type:'input',seq:5,x:1,y:0}))
    await receive(player,msg=>msg.players?.[0]?.ack===5)
    player.close()
    await once(player,'close')
    assert.match((await joinRoom(await socket(),{room,token,auth:guest})).message,/denied/)
    const back = await socket()
    const result = await joinRoom(back,{room,token,auth})
    assert.deepEqual([result.type,result.id,result.seq],['welcome',id,5])
    const stopped = once(back,'close')
    await app.close()
    await pending
    assert.equal((await stopped)[0],1001)
    await assert.rejects(probe(app.url,ca,'/health'))
  })

  await t.test('first stop signal drains the CLI, second ends the wait', {timeout}, async t => {
    // On Windows process.kill forcibly terminates a child. Exercise the same
    // JS handlers there through stdin and deliver real SIGTERM on Unix.
    const windows = process.platform==='win32'
    const entry = windows ? ['--input-type=module','-e',
      "import {host} from './host.mjs'; process.stdin.on('data',()=>process.emit('SIGTERM')); process.stdin.unref(); await host(process.argv.slice(1))",
      '--'] : ['host.mjs']
    const proc = spawn(process.execPath,[...entry,'--presence','--cert',cert,'--key',key,'--port','0','--drain-ms','30000'],{
      cwd:root,windowsHide:true,env:{BLOODWIRE_JOIN_KEY:secret,SystemRoot:process.env.SystemRoot},
    })
    t.after(()=>{ if (proc.exitCode===null) proc.kill('SIGKILL') })
    proc.stderr.pipe(process.stderr)
    const exited = once(proc,'exit')
    const stop = () => windows ? proc.stdin.write('stop\n') : proc.kill('SIGTERM')
    const lines = createInterface({input:proc.stdout})[Symbol.asyncIterator]()
    const line = (await lines.next()).value
    assert.match(line,/^BloodWire TLS  wss:\/\/127\.0\.0\.1:\d+\/wire$/)
    const url = line.split('  ')[1].slice(0,-5)
    const player = await connect(t,url,ca)
    const {room} = await joinRoom(player,{auth:secret})
    stop()
    assert.match((await lines.next()).value,/draining.+30000/)
    assert.deepEqual(await probe(url.replace('wss:','https:'),ca,'/ready'),[503,{ready:false}])
    assert.match((await joinRoom(await connect(t,url,ca),{room,auth:secret})).message,/draining/)
    const stopped = once(player,'close')
    stop()
    assert.equal((await stopped)[0],1001)
    assert.deepEqual(await exited,[0,null])
  })
})

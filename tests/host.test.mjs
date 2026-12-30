import test, {before, after} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {basename, join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {get} from 'node:https'
import {WebSocket} from 'ws'
import {startHost} from '../host.mjs'

const root = resolve(import.meta.dirname,'..')
const cache = join(root,'.cache')
const gitSSL = join(process.env.ProgramFiles || '', 'Git/usr/bin/openssl.exe')
const openssl = process.env.OPENSSL || (existsSync(gitSSL) ? gitSSL : 'openssl')
const access = randomBytes(32).toString('base64url')
const metrics = randomBytes(32).toString('base64url')
const env = { BLOODWIRE_JOIN_KEY:access, BLOODWIRE_METRICS_KEY:metrics }
let tmp, options, ca, available = true

before(async () => {
  try { execFileSync(openssl,['version'],{windowsHide:true,stdio:'ignore'}) }
  catch (error) { if (error.code !== 'ENOENT') throw error; available = false; return }
  await mkdir(cache,{recursive:true})
  tmp = await mkdtemp(join(cache,'host-test-'))
  const cert = join(tmp,'cert.pem'), key = join(tmp,'key.pem')
  execFileSync(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','1',
    '-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost,IP:127.0.0.1',
    '-out',cert,'-keyout',key],{windowsHide:true,stdio:'pipe'})
  ca = await readFile(cert)
  options = { cert, key, port:0, env, folder:join(root,'template') }
})

after(async () => {
  if (tmp && tmp.startsWith(join(cache,'host-test-'))) await rm(tmp,{recursive:true,force:true})
})

function tlsTest(name, fn) {
  test(name, {timeout:12000}, async t => {
    if (!available) return t.skip('Set OPENSSL to an OpenSSL 1.1.1+ executable to run TLS checks')
    await fn(t)
  })
}

async function setup(t, overrides = {}) {
  const app = await startHost({...options,...overrides})
  t.after(() => app.close())
  const request = (path, headers = {}) => new Promise((ok,fail) => {
    get(app.url,{path,headers,ca,servername:'localhost',agent:false,timeout:2000},res => {
      const parts = []
      res.on('data',chunk => parts.push(chunk))
      res.on('end',()=>ok({status:res.statusCode,headers:res.headers,text:Buffer.concat(parts).toString()}))
    }).on('error',fail)
  })
  function socket(origin = app.url, suffix = '') {
    const ws = new WebSocket(app.url.replace('https:', 'wss:')+'/wire'+suffix,{origin,ca,handshakeTimeout:2000})
    ws.on('error',()=>{})
    t.after(()=>ws.terminate())
    return ws
  }
  return {app,request,socket}
}

function message(ws, match = ()=>true) {
  return new Promise((ok,fail)=>{
    function read(data) {
      const msg = JSON.parse(data.toString())
      if (!match(msg)) return
      clearTimeout(timer)
      ws.off('message',read)
      ok(msg)
    }
    const timer = setTimeout(()=>{ws.off('message',read);fail(Error('Message timed out'))},3000)
    ws.on('message',read)
  })
}

function open(ws) {
  return new Promise((ok,fail)=>{ws.once('open',ok);ws.once('error',fail)})
}

async function joinGame(ws, auth, room) {
  await open(ws)
  const first = message(ws)
  ws.send(JSON.stringify({type:'join',auth,room,name:'Tester'}))
  return first
}

test('configuration requires TLS and an explicit origin before a non-loopback bind', async () => {
  await assert.rejects(startHost({port:0,env}), /TLS/)
  await assert.rejects(startHost({bind:'0.0.0.0'}), /origin/)
  await assert.rejects(startHost({origin:'http://localhost'}), /HTTPS/)
  await assert.rejects(startHost({origin:'https://example.test/?token=example'}), /HTTPS/)
})

tlsTest('missing keys, short tokens and shared monitoring keys fail before listening', async () => {
  await assert.rejects(startHost({...options,origin:'https://elsewhere.invalid'}), /certificate/)
  for (const bad of [{}, {BLOODWIRE_JOIN_KEY:'short'}, {...env,BLOODWIRE_METRICS_KEY:access}]) {
    await assert.rejects(startHost({...options,env:bad}), /KEY|separate keys/)
  }
})

tlsTest('two authenticated players share a TLS room, receive movement and cannot enable tools', async t => {
  const {app,socket} = await setup(t)
  const host = socket()
  const welcome = await joinGame(host,access)
  assert.equal(welcome.type,'welcome')
  assert.equal(welcome.tools,false)
  const guest = socket()
  const joined = await joinGame(guest,access,welcome.room)
  assert.equal(joined.room,welcome.room)
  assert.notEqual(joined.id,welcome.id)
  const changed = message(guest,m=>m.type==='frame' && m.players.find(p=>p.id===welcome.id)?.ack === 1)
  host.send(JSON.stringify({type:'network',latency:100}))
  host.send(JSON.stringify({type:'input',x:1,y:0,seq:1}))
  const frame = await changed
  assert.equal(frame.players.length,2)
  assert.equal(frame.network.latency,0)
  assert.ok(frame.players.find(p=>p.id===welcome.id).x > 118)
  for (const secret of [access,welcome.token,metrics]) assert.ok(!JSON.stringify(frame).includes(secret))
  const end = new Promise(ok=>guest.once('close',ok))
  await Promise.all([app.close(),app.close()])
  assert.equal(await end,1001)
})

tlsTest('unauthorized joins, off-origin pages and query credentials cannot create rooms', async t => {
  const {app,socket} = await setup(t)
  for (const wrong of [undefined,{},metrics,access+'x']) {
    const reply = await joinGame(socket(),wrong)
    assert.equal(reply.type,'error')
    assert.equal(reply.message,'Room access denied.')
  }
  await assert.rejects(open(socket('https://elsewhere.invalid')))
  await assert.rejects(open(socket(app.url,'?auth=forbidden')))
  assert.equal(app.hub.rooms.size,0)
})

tlsTest('private by default, health is minimal and metrics require a separate bearer token', async t => {
  const {request} = await setup(t)
  for (const path of ['/','/main.js','/bloodwire/host.json','/api/pins','/game.mjs','/metrics?key=anything']) {
    assert.equal((await request(path)).status,404,path)
  }
  assert.deepEqual(JSON.parse((await request('/health')).text),{ok:true})
  assert.equal((await request('/health',{Host:'malformed.invalid'})).status,403)
  assert.equal((await request('/ready')).status,200)
  assert.equal((await request('/metrics')).status,401)
  assert.equal((await request('/metrics',{Authorization:'Bearer '+access})).status,401)
  const stats = JSON.parse((await request('/metrics',{Authorization:'Bearer '+metrics})).text)
  assert.equal(stats.maxClients,32)
  assert.ok(Object.values(stats).every(Number.isFinite))
})

tlsTest('a full host fails readiness and refuses additional sockets', async t => {
  const {request,socket} = await setup(t,{maxClients:1,maxRooms:1})
  assert.equal((await joinGame(socket(),access)).type,'welcome')
  assert.equal((await request('/ready')).status,503)
  assert.equal((await request('/health')).status,200)
  await assert.rejects(open(socket()))
})

tlsTest('public mode serves only game assets and a bounded SDK, with no pin or recording service', async t => {
  const file = join(tmp,'join-key')
  await writeFile(file,access+'\n')
  const {request,socket} = await setup(t,{public:true,env:{BLOODWIRE_JOIN_KEY_FILE:file}})
  assert.equal((await joinGame(socket(),access)).type,'welcome')
  assert.equal((await request('/?room=ABCDEFG')).status,200)
  const wasm = await request('/bloodwire/wirecore.wasm')
  assert.equal(wasm.headers['content-type'],'application/wasm')
  for (const path of ['/main.js','/bloodwire/client.js','/bloodwire/wire.js','/bloodwire/core.js','/bloodwire/pins.js']) {
    assert.equal((await request(path)).status,200,path)
  }
  assert.deepEqual(JSON.parse((await request('/bloodwire/host.json')).text),{auth:true})
  for (const path of ['/game.mjs','/../game.mjs','/%2e%2e/game.mjs','/api/pins','/api/record',
    '/.env','/bloodwire/../host.mjs','/?auth=secret','/metrics','/tools/pins.mjs']) {
    assert.equal((await request(path)).status,404,path)
  }
})

tlsTest('the container COPY list can launch a private game with only staged runtime files', async t => {
  // This exercises the runtime file set on the host. No Docker daemon is required.
  const stage = join(tmp,'stage')
  const dockerfile = await readFile(join(root,'deployment/Dockerfile'),'utf8')
  const context = (await readFile(join(root,'deployment/Dockerfile.dockerignore'),'utf8')).split(/\r?\n/)
  for (const line of dockerfile.split(/\r?\n/)) {
    if (!line.startsWith('COPY ') || line.startsWith('COPY --from=')) continue
    const files = line.split(' ').slice(1)
    const dir = join(stage,files.pop())
    await mkdir(dir,{recursive:true})
    for (const file of files) {
      assert.ok(context.includes('!'+file),file+' is excluded from the build')
      await copyFile(join(root,file),join(dir,basename(file)))
    }
  }
  await cp(join(root,'node_modules/ws'),join(stage,'node_modules/ws'),{recursive:true})
  const staged = await import(pathToFileURL(join(stage,'host.mjs')))
  const config = {...options,folder:join(stage,'template'),public:true}
  const app = await staged.startHost(config)
  t.after(()=>app.close())
  const {check} = await import(pathToFileURL(join(stage,'deployment/health.mjs')))
  await check('https://localhost:'+app.port,options.cert,app.port)
  await assert.rejects(check('https://invalid.example',options.cert,app.port),{code:'ERR_TLS_CERT_ALTNAME_INVALID'})
  const socket = new WebSocket(app.url.replace('https:','wss:')+'/wire',{ca})
  socket.on('error',()=>{})
  t.after(()=>socket.terminate())
  assert.equal((await joinGame(socket,access)).type,'welcome')
  const misplaced = join(stage,'template/public/token.txt')
  await writeFile(misplaced,access)
  await assert.rejects(staged.startHost({...config,env:{BLOODWIRE_JOIN_KEY_FILE:misplaced}}), /outside/)
})

tlsTest('the private presence relay needs a join key and loads no game module', async t=>{
  const {socket}=await setup(t,{presence:true,folder:tmp})
  assert.equal((await joinGame(socket(),'wrong')).type,'error')
  const a=socket()
  const w=await joinGame(a,access)
  assert.equal(w.presence,true)
  assert.equal(w.tools,false)
  const b=socket()
  await joinGame(b,access,w.room)
  const changed=message(b,m=>m.type==='frame' && m.players.find(p=>p.id===w.id)?.ack===1)
  const state={x:1,y:2,z:3,yaw:4}
  a.send(JSON.stringify({type:'sync',seq:1,state}))
  assert.deepEqual((await changed).players.find(p=>p.id===w.id).state,state)
})

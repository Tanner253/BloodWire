import test, {before,after} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn,spawnSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {existsSync} from 'node:fs'
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {get} from 'node:https'
import {join,resolve} from 'node:path'
import {WebSocket} from 'ws'
import {startHost} from '../host.mjs'

const root = resolve(import.meta.dirname,'..')
const cache = join(root,'.cache')
const gitSSL = join(process.env.ProgramFiles || '', 'Git/usr/bin/openssl.exe')
const openssl = process.env.OPENSSL || (existsSync(gitSSL) ? gitSSL : 'openssl')
const secret = () => randomBytes(32).toString('base64url')
const access = secret(), metrics = secret(), recovery = secret()
const keys = {BLOODWIRE_JOIN_KEY:access,BLOODWIRE_METRICS_KEY:metrics}
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^BLOODWIRE_/i.test(k)))
const command = ['cli.mjs','host']
let tmp, ca, options, env

before(async ()=>{
  try { execFileSync(openssl,['version'],{windowsHide:true,stdio:'ignore'}) }
  catch (err) { if (err.code==='ENOENT') return; throw err }
  await mkdir(cache,{recursive:true})
  tmp = await mkdtemp(join(cache,'host-restart-'))
  const cert = join(tmp,'cert.pem'), key = join(tmp,'key.pem')
  execFileSync(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','1',
    '-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost,IP:127.0.0.1',
    '-out',cert,'-keyout',key],{windowsHide:true,stdio:'pipe'})
  ca = await readFile(cert)
  const file = join(tmp,'recovery-key')
  await writeFile(file,recovery+'\n',{mode:0o600})
  env = {...keys,BLOODWIRE_RECOVERY_KEY_FILE:file}
  options = {folder:join(root,'template'),port:0,cert,key,env}
})
after(async ()=>{
  if (tmp?.startsWith(join(cache,'host-restart-'))) await rm(tmp,{recursive:true,force:true})
})
function tlsTest(name,fn) {
  test(name,{timeout:20000},async t=>{
    if (!ca) return t.skip('Set OPENSSL to an OpenSSL 1.1.1+ executable to run TLS checks')
    await fn(t)
  })
}

function run(args,vars = {}) {
  const result = spawnSync(process.execPath,[...command,...args],{
    cwd:root,windowsHide:true,timeout:5000,encoding:'utf8',env:{...cleanEnv,...vars},
  })
  if (result.error) throw result.error
  return result
}

test('host CLI documents recovery opt-in and rejects malformed rejoin durations',()=>{
  const help = run(['--help'])
  assert.equal(help.status,0)
  for (const key of ['--recovery-dir','--game-version','--rejoin-ms','BLOODWIRE_RECOVERY_KEY_FILE'])
    assert.ok(help.stdout.includes(key),key)
  const bad = run(['template','--rejoin-ms','10.5'])
  assert.equal(bad.status,1)
  assert.match(bad.stderr,/--rejoin-ms/)
})

tlsTest('production recovery requires a complete, independent configuration and an authoritative game',async ()=>{
  const ordinary = await startHost({...options,env:keys})
  try { assert.equal(ordinary.hub.stats().checkpoints,undefined) } finally { await ordinary.close() }
  const recoveryDir = join(tmp,'reject'), gameVersion = 'v1'
  const valid = {...options,recoveryDir,gameVersion}
  const reject = (changes,reason) =>
    assert.rejects(startHost({...valid,...changes}).then(app=>app.close()),reason)
  for (const partial of [{recoveryDir:undefined},{gameVersion:undefined},{env:keys},
    {env:keys,recoveryDir:undefined,gameVersion:undefined,rejoinMs:1000}])
    await reject(partial,/together/)
  for (const vars of [keys,{BLOODWIRE_TICKET_KEY:access}]) {
    await reject({env:{...vars,BLOODWIRE_RECOVERY_KEY:access}},/separate recovery key/)
  }
  await reject({env:{...keys,BLOODWIRE_RECOVERY_KEY:metrics}},/separate recovery key/)
  await reject({env:{...env,BLOODWIRE_RECOVERY_KEY:recovery}},/only one/)
  await reject({presence:true},/authoritative game/)
  await reject({folder:tmp,recoveryDir:join(tmp,'public','saves')},/outside public/)
  for (const rejoinMs of [999,120001]) await reject({rejoinMs},/rejoinMs/)
  assert.equal(existsSync(recoveryDir),false)
})

function args(directory,version = 'tls-v1') {
  return ['template','--port','0','--cert',options.cert,'--key',options.key,
    '--recovery-dir',directory,'--game-version',version,'--rejoin-ms','15000']
}
async function launch(t,directory) {
  const child = spawn(process.execPath,[...command,...args(directory)],{
    cwd:root,windowsHide:true,env:{...cleanEnv,...env},stdio:['ignore','pipe','pipe'],
  })
  const exited = once(child,'close')
  let log = ''
  for (const stream of [child.stdout,child.stderr]) stream.on('data',buf=>{log+=buf})
  async function kill() {
    if (child.exitCode===null && child.signalCode===null) child.kill('SIGKILL')
    await exited
  }
  t.after(kill)
  const [line] = await once(child.stdout,'data',{signal:AbortSignal.timeout(5000)})
  const url = line.toString().match(/wss:\/\/127\.0\.0\.1:\d+\/wire/)?.[0]
  assert.ok(url,'Expected a loopback TLS listener')
  const origin = url.replace('wss:','https:').replace('/wire','')
  function request(path,token) {
    const headers = token ? {Authorization:'Bearer '+token} : {}
    return new Promise((ok,fail)=>{
      get(origin+path,{headers,ca,agent:false,signal:AbortSignal.timeout(3000)},res=>{
        let text = ''
        res.on('data',buf=>{text+=buf})
        res.on('end',()=>{
          try { ok({status:res.statusCode,body:text ? JSON.parse(text) : null}) }
          catch (error) { fail(error) }
        })
      }).on('error',fail)
    })
  }
  async function socket() {
    const ws = new WebSocket(url,{ca,origin,handshakeTimeout:3000})
    ws.on('error',()=>{})
    t.after(()=>ws.terminate())
    await once(ws,'open')
    return ws
  }
  return {socket,request,kill,logs:()=>log}
}

function send(ws,data) { ws.send(JSON.stringify(data)) }
async function receive(ws,match = ()=>true) {
  const signal = AbortSignal.timeout(4500)
  for (;;) {
    const value = JSON.parse((await once(ws,'message',{signal}))[0])
    if (match(value)) return value
  }
}
async function seat(app,room,token) {
  const ws = await app.socket()
  send(ws,{type:'join',name:'Pilot',auth:access,room,token})
  return {ws,hello:await receive(ws)}
}

tlsTest('a killed TLS CLI host restores the acknowledged Spark Rush match and private metrics',async t=>{
  const directory = join(tmp,'live')
  const first = await launch(t,directory)
  const {ws,hello} = await seat(first)
  assert.equal(hello.type,'welcome')
  assert.equal(hello.tools,false)
  send(ws,{type:'input',seq:77,x:0,y:0})
  send(ws,{type:'action',name:'dash'})
  const prior = await receive(ws,m=>m.type==='frame' && m.players[0].score===1 &&
    m.players[0].boost===0 && m.players[0].ack===77)
  await first.kill()
  const mismatch = run(args(directory,'tls-v2'),env)
  assert.equal(mismatch.status,1)
  assert.match(mismatch.stderr,/gameVersion mismatch/)

  const second = await launch(t,directory)
  assert.deepEqual(await second.request('/health'),{status:200,body:{ok:true}})
  assert.deepEqual(await second.request('/ready'),{status:200,body:{ready:true}})
  assert.equal((await second.request('/metrics')).status,401)
  assert.equal((await second.request('/metrics',recovery)).status,401)
  const {status,body} = await second.request('/metrics',metrics)
  assert.equal(status,200)
  assert.deepEqual([body.recoveryFailed,body.restoredRooms,body.restoredSeats,body.reserved,body.players],[0,1,1,1,0])
  assert.ok(Object.values(body).every(Number.isFinite))
  assert.equal((await seat(second,hello.room,'wrong')).hello.type,'error')
  const back = await seat(second,hello.room,hello.token)
  assert.deepEqual([back.hello.type,back.hello.id,back.hello.seq],['welcome',hello.id,77])
  const frame = await receive(back.ws,m=>m.type==='frame')
  assert.ok(frame.tick>prior.tick)
  assert.deepEqual(frame.world,prior.world)
  for (const field of ['id','name','x','y','score','ack']) assert.equal(frame.players[0][field],prior.players[0][field])
  send(back.ws,{type:'input',seq:78,x:0,y:1})
  const moved = await receive(back.ws,m=>m.type==='frame' && m.players[0].ack===78)
  assert.ok(moved.players[0].y>prior.players[0].y)
  const stats = (await second.request('/metrics',metrics)).body
  assert.ok(stats.checkpoints>0 && stats.players===1 && stats.reserved===0)
  const output = JSON.stringify([first.logs(),second.logs(),mismatch.stderr,body,stats,moved])
  for (const value of [access,recovery,metrics,hello.token]) assert.ok(!output.includes(value))
})

tlsTest('a failed first disk commit withholds the TLS welcome and fails both health probes',async t=>{
  const directory = join(tmp,'fault')
  const app = await launch(t,directory)
  // The store refuses to replace a directory at its staging path.
  await mkdir(join(directory,'.bloodwire.checkpoint.tmp'))
  const ws = await app.socket()
  const messages = []
  ws.on('message',buf=>messages.push(buf))
  const closed = once(ws,'close',{signal:AbortSignal.timeout(4000)})
  send(ws,{type:'join',auth:access})
  assert.equal((await closed)[0],1011)
  assert.equal(messages.length,0)
  assert.deepEqual(await app.request('/health'),{status:503,body:{ok:false}})
  assert.deepEqual(await app.request('/ready'),{status:503,body:{ready:false}})
  const {body} = await app.request('/metrics',metrics)
  assert.deepEqual([body.recoveryFailed,body.checkpoints,body.faults],[1,0,1])
  await assert.rejects(app.socket(),/503/)
})

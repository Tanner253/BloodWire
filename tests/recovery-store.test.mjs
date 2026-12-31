import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {chmodSync,existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,rmSync,
  statSync,truncateSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {openRecoveryStore} from '../recovery-store.mjs'

const root = resolve(import.meta.dirname,'..')
const randomKey = () => randomBytes(32).toString('base64url')
const data = {rooms:[{room:'PRIVATE',members:[{token:'secret-resume-token',score:8}]}]}
function fixture(t) {
  mkdirSync(join(root,'.cache'),{recursive:true})
  const dir = mkdtempSync(join(root,'.cache','checkpoint-'))
  const directory = join(dir,'private')
  const config = {directory,key:randomKey(),gameVersion:'test-game-α'}
  const file = join(directory,'bloodwire.checkpoint')
  const opened = []
  function open(changes) {
    const store = openRecoveryStore({...config,...changes})
    opened.push(store)
    return store
  }
  t.after(()=>{
    for (const store of opened) store.close()
    rmSync(dir,{recursive:true,force:true})
  })
  return {dir,directory,file,config,open}
}

test('import has no SQLite side effects and configuration fails before creating files',t=>{
  const result = spawnSync(process.execPath,['--input-type=module','-e',"import './recovery-store.mjs'"],{
    windowsHide:true,encoding:'utf8',cwd:root,timeout:5000,
  })
  assert.equal(result.status,0)
  assert.doesNotMatch(result.stderr,/sqlite/i)
  const {open,dir,directory} = fixture(t)
  for (const key of [null,123,'x'.repeat(31),' '.repeat(64),'π'.repeat(64),'x'.repeat(257)])
    assert.throws(()=>open({key}),/recovery key/)
  for (const gameVersion of [null,1,'','  ','é'.repeat(129)])
    assert.throws(()=>open({gameVersion}),/gameVersion/)
  for (const maxAgeMs of [0,1.5,Infinity,-1,null]) assert.throws(()=>open({maxAgeMs}),/maxAgeMs/)
  assert.throws(()=>open({directory:join(dir,'Public','data')}),/outside public/)
  assert.equal(existsSync(directory),false)
  assert.equal(existsSync(join(dir,'Public')),false)
  if (process.platform!=='win32') {
    mkdirSync(directory)
    chmodSync(directory,0o755)
    assert.throws(()=>open(),/owner-only/)
  }
})

test('encrypted snapshots reopen, use fresh nonces, enforce ownership and clear on null',t=>{
  const {open,file,directory,config} = fixture(t)
  const store = open()
  const now = Date.now()
  t.mock.method(Date,'now',()=>now)
  assert.equal(store.load(),null)
  store.save(data)
  const first = readFileSync(file)
  for (const marker of ['PRIVATE','secret-resume-token',config.gameVersion,config.key])
    assert.equal(first.includes(marker),false)
  if (process.platform!=='win32') {
    assert.equal(statSync(directory).mode&0o777,0o700)
    assert.equal(statSync(file).mode&0o777,0o600)
  }
  store.save(data)
  assert.ok(!first.equals(readFileSync(file)))
  assert.throws(()=>open(),/writer lock/)
  store.close()
  store.close()
  assert.throws(()=>store.load(),/closed/)
  assert.throws(()=>store.save(null),/closed/)
  const next = open()
  assert.deepEqual(next.load(),{savedAt:now,data})
  next.save(null)
  next.close()
  assert.equal(open().load(),null)
})

test('wrong key, version, future time and stale matches fail closed without replacing data',t=>{
  const {open,file} = fixture(t)
  const store = open()
  let now = Date.now()
  t.mock.method(Date,'now',()=>now)
  store.save(data)
  store.close()
  const original = readFileSync(file)
  for (const [config,error] of [[{key:randomKey()},/wrong recovery key/],[{gameVersion:'other'},/gameVersion/]]) {
    const wrong = open(config)
    assert.throws(()=>wrong.load(),error)
    assert.throws(()=>wrong.save(null),error)
    wrong.close()
    assert.ok(original.equals(readFileSync(file)))
  }
  const next = open()
  now--
  assert.throws(()=>next.load(),/future/)
  now += 120001
  assert.deepEqual(next.load().data,data)
  now++
  assert.throws(()=>next.load(),/too old/)
  assert.throws(()=>next.save(data),/too old/)
})

test('empty rooms still persist unexpired ticket state and age out cleanly',t=>{
  const {open} = fixture(t)
  let now = Date.now()
  t.mock.method(Date,'now',()=>now)
  const record = {rooms:[],tickets:{spent:[[randomKey(),now+1000]]}}
  const store = open({maxAgeMs:5000})
  store.save(record)
  assert.deepEqual(store.load(),{savedAt:now,data:record})
  store.close()
  now += 5001
  assert.equal(open({maxAgeMs:5000}).load(),null)
})

test('corrupt, oversized, truncated and linked files cannot be loaded',t=>{
  const {file,dir,open} = fixture(t)
  const store = open()
  store.save(data)
  const bytes = readFileSync(file)
  for (const position of [0,8,23,bytes.length-1]) {
    const damaged = Buffer.from(bytes)
    damaged[position] ^= 1
    writeFileSync(file,damaged)
    assert.throws(()=>store.load(),/Authentication failed/)
  }
  truncateSync(file,8)
  assert.throws(()=>store.load(),/size/)
  truncateSync(file,17*1024*1024)
  assert.throws(()=>store.load(),/size/)
  writeFileSync(file,bytes)
  linkSync(file,join(dir,'copy'))
  assert.throws(()=>store.load(),/no links/)
})

test('failed serialization or staging preserves the published checkpoint',t=>{
  const {file,open,directory} = fixture(t)
  const store = open()
  store.save(data)
  const original = readFileSync(file)
  for (const invalid of [undefined,1n,{n:NaN},[1,Infinity],new Map(),new Date(NaN)])
    assert.throws(()=>store.save(invalid),/JSON/)
  assert.throws(()=>store.save({text:'x'.repeat(16*1024*1024)}),/16 MiB/)
  const staging = join(directory,'.bloodwire.checkpoint.tmp')
  mkdirSync(staging)
  assert.throws(()=>store.save({revision:2}),/no links/)
  assert.ok(original.equals(readFileSync(file)))
  rmSync(staging,{recursive:true})
  writeFileSync(staging,'unpublished',{mode:0o600})
  assert.deepEqual(store.load().data,data)
  store.save({revision:3})
  assert.equal(existsSync(staging),false)
  assert.deepEqual(store.load().data,{revision:3})
})

test('process death releases the writer lock and leaves the committed image readable',{timeout:12000},async t=>{
  const {open,config} = fixture(t)
  const child = spawn(process.execPath,['--input-type=module','-e',[
    "import {openRecoveryStore} from './recovery-store.mjs'",
    "const store=openRecoveryStore(JSON.parse(process.env.STORE_OPTIONS))",
    "store.save({revision:7})",
    "console.log('ready')",
    "setInterval(()=>store.load(),10000)",
  ].join('\n')],{
    cwd:root,windowsHide:true,env:{STORE_OPTIONS:JSON.stringify(config),SystemRoot:process.env.SystemRoot},
    stdio:['ignore','pipe','pipe'],
  })
  const exited = once(child,'exit')
  try {
    const [line] = await once(child.stdout,'data',{signal:AbortSignal.timeout(5000)})
    assert.equal(line.toString().trim(),'ready')
    assert.throws(()=>open(),/writer lock/)
  } finally {
    if (child.exitCode===null) child.kill('SIGKILL')
    await exited
  }
  assert.deepEqual(open().load().data,{revision:7})
})

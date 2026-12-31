import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {copyFile,mkdir,mkdtemp,readdir,rm,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'

const root = resolve(import.meta.dirname,'..')
const cache = join(root,'.cache')
async function scratch(t) {
  await mkdir(cache,{recursive:true})
  const dir = await mkdtemp(join(cache,'doctor-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  return dir
}

function run(args,{cwd=root,install=root,exit=0}={}) {
  const result = spawnSync(process.execPath,[join(install,'cli.mjs'),'doctor',...args],{
    windowsHide:true,encoding:'utf8',cwd,timeout:12000,
    env:{...process.env,PORT:'not-a-port',BLOODWIRE_JOIN_KEY:'private-marker'},
  })
  assert.ifError(result.error)
  assert.equal(result.status,exit,result.stdout+result.stderr)
  assert.ok(!result.stdout.includes(cwd))
  assert.doesNotMatch(result.stdout,/private-marker|token|secret|auth|\.pem\b/i)
  return args.includes('--json') ? JSON.parse(result.stdout) : result.stdout
}

test('doctor runs the compiled core, two local clients and a reconnect outside the checkout',async t=>{
  const cwd = await scratch(t)
  const report = run(['--json'],{cwd})
  assert.equal(report.ok,true)
  assert.equal(report.node,process.versions.node)
  assert.match(report.version,/^\d+\.\d+\.\d+/)
  assert.deepEqual(report.checks.map(c=>c.id),
    ['runtime','package','transport','core','starter','loopback','players','reconnect'])
  for (const check of report.checks) assert.equal(check.status,'pass')
  assert.match(report.checks.find(c=>c.id==='core').message,/12-byte/)
  assert.deepEqual(await readdir(cwd),[])
})

test('web project check leaves files alone and never executes the selected game or scenario',async t=>{
  const cwd = await scratch(t)
  await mkdir(join(cwd,'public'))
  await writeFile(join(cwd,'public/index.html'),'<title>Local game</title>')
  for (const name of ['game.mjs','playtest.mjs'])
    await writeFile(join(cwd,name),"throw Error('private-marker')")
  const output = run(['.'],{cwd})
  assert.match(output,/PASS +project.+playtest\.mjs/)
  assert.match(output,/PASS +reconnect/)
  assert.match(output,/Ready for local multiplayer/)
  assert.deepEqual((await readdir(cwd)).sort(),['game.mjs','playtest.mjs','public'])
})

test('project layout errors fail independently of the bundled starter',async t=>{
  const cwd = await scratch(t)
  await writeFile(join(cwd,'game.mjs'),'')
  const report = run(['.','--json'],{cwd,exit:1})
  assert.equal(report.ok,false)
  const problem = report.checks.find(c=>c.id==='project')
  assert.equal(problem.status,'fail')
  assert.match(problem.message,/game\.mjs.*public\/index\.html/)
  assert.match(problem.fix,/bloodwire init/)
  assert.equal(report.checks.find(c=>c.id==='reconnect').status,'pass')
})

test('a partial installation diagnoses ws, invalid Wasm and missing starter files without loading dev.mjs',async t=>{
  const install = await scratch(t)
  for (const name of ['tools','web','node_modules/ws']) await mkdir(join(install,name),{recursive:true})
  for (const name of ['cli.mjs','package.json','tools/doctor.mjs','web/core.js'])
    await copyFile(join(root,name),join(install,name))
  await writeFile(join(install,'web/wirecore.wasm'),'not a WebAssembly module')
  // Override any inherited ws dependency from the outer checkout.
  await writeFile(join(install,'node_modules/ws/package.json'),JSON.stringify({name:'ws',exports:'./missing.js'}))
  const report = run(['--json'],{install,cwd:install,exit:1})
  assert.equal(report.ok,false)
  const checks = Object.fromEntries(report.checks.map(c=>[c.id,c]))
  for (const id of ['transport','core','starter']) {
    assert.equal(checks[id].status,'fail')
    assert.ok(checks[id].fix)
  }
  assert.match(checks.transport.fix,/npm ci/)
  assert.match(checks.core.message,/wirecore\.wasm/)
  assert.match(checks.starter.message,/template\/game\.mjs/)
  for (const id of ['loopback','players','reconnect']) assert.equal(checks[id].status,'skip')
})

test('a failed interruption cannot be reported as a successful reconnect',()=>{
  // Exercise the failure path in an isolated process with real sockets.
  const code = [
    "import {Wire} from './web/wire.js'",
    "import {doctor} from './tools/doctor.mjs'",
    "Wire.prototype.interrupt = () => false",
    "process.exitCode = await doctor(['--json'])",
  ].join('\n')
  const result = spawnSync(process.execPath,['--input-type=module','-e',code],{
    cwd:root,windowsHide:true,encoding:'utf8',timeout:12000,
  })
  assert.ifError(result.error)
  assert.equal(result.status,1,result.stderr)
  const report = JSON.parse(result.stdout)
  assert.equal(report.ok,false)
  assert.equal(report.checks.find(c=>c.id==='players').status,'pass')
  assert.equal(report.checks.find(c=>c.id==='reconnect').status,'fail')
})

test('help and usage errors never accept network targets or silently discard options',()=>{
  assert.match(run(['--help']),/bundled starter/)
  for (const args of [['--lan'],['--url','private-marker'],['one','two'],['']]) {
    const report = run([...args,'--json'],{exit:2})
    assert.equal(report.ok,false)
    assert.match(report.error,/bloodwire doctor/)
  }
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {playtest} from '../tools/playtest.mjs'
import {resolve} from 'node:path'
import game from '../examples/coins/game.mjs'
import scenario from '../examples/coins/playtest.mjs'
import starter from '../template/game.mjs'
import demo from '../template/playtest.mjs'

const root=resolve(import.meta.dirname,'..')
function runCLI(folder,...args) {
  return spawnSync(process.execPath,['cli.mjs','playtest',folder,...args],
    {cwd:root,timeout:12000,windowsHide:true,encoding:'utf8'})
}

test('game pickup survives a cut, reconnect, and another pickup attempt', async()=>{
  const r=await playtest(game,scenario)
  assert.equal(r.ok,true)
  const {before,offline,returned,after}=r.phases
  assert.equal(offline.connected,false)
  assert.equal(returned.connected,true)
  assert.ok(before.tick<offline.tick && offline.tick<returned.tick && returned.tick<after.tick)
  assert.equal(after.values.coins,1)
  assert.doesNotMatch(JSON.stringify(r),/token|secret|auth|room/i)
})
test('the starter earns a real point before the socket is terminated', async()=>{
  const r=await playtest(starter,demo)
  assert.equal(r.ok,true)
  assert.equal(r.phases.after.values.score,1)
})
test('broken game CLI reports the lost field to CI and exits nonzero', ()=>{
  const cli=runCLI('examples/coins/buggy','--json')
  assert.equal(cli.status,1,cli.stderr)
  const r=JSON.parse(cli.stdout)
  assert.equal(r.ok,false)
  const f=r.failures[0]
  assert.equal(f.field,'coins')
  assert.equal(f.expected,1)
  assert.equal(f.actual,0)
  assert.equal(r.phases.returned.values.coins,0)
})
test('missing fields, failing hooks and a stalled test cannot falsely pass', async()=>{
  await assert.rejects(playtest(game,{keep:['coinz']}),/Missing player field/)
  await assert.rejects(playtest(game,{prepare(){throw Error('oops')}}),/oops/)
  await assert.rejects(playtest(game,{prepare:({until})=>until(()=>false)},1000),/Timed out/)
})

test('reject invalid options instead of silently running a different scenario', async()=>{
  for(const invalid of [null,[],true,'coins',()=>{}])
    await assert.rejects(playtest(game,invalid),/scenario object/)
  for(const invalid of [{},{keep:[]}])
    await assert.rejects(playtest(game,invalid),/Empty playtest/)
  for(const keep of [undefined,null,'coins',[null],[''],['coin-name'],Array(1)])
    await assert.rejects(playtest(game,{keep}),/keep must name/)
  await assert.rejects(playtest(game,{keep:['coins','coins']}),/Duplicate/)
  await assert.rejects(playtest(game,{keep:['coins'],preapre(){}}),/Unknown playtest option preapre/)
  await assert.rejects(playtest(game,{prepare:false}),/prepare must be a function/)
  await assert.rejects(playtest(game,{after:undefined}),/after must be a function/)
})

test('hooks cannot pass by returning false or skipping a wait',async()=>{
  await assert.rejects(playtest(game,{prepare:()=>false}),/prepare returned false/)
  await assert.rejects(playtest(game,{after:async()=>false}),/after returned false/)
  await assert.rejects(playtest(game,{prepare:({until})=>until(async()=>false)}),/synchronous/)
  await assert.rejects(playtest(game,{prepare({until}){until(()=>false)}}),/Await until/)
})

test('CLI distinguishes a missing scenario from a malformed playtest.mjs',t=>{
  const cache=resolve(root,'.cache')
  mkdirSync(cache,{recursive:true})
  const folder=mkdtempSync(resolve(cache,'scenario-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  writeFileSync(resolve(folder,'game.mjs'),"export default {move(){},spawn:()=>({coins:1})}")
  const transport=runCLI(folder)
  assert.equal(transport.status,0,transport.stderr)
  assert.match(transport.stdout,/No custom fields checked/)
  for(const [source,reason] of [
    ["export const keep=['coins']",/default export/],
    ['export default undefined',/default export/],
    ["export default {keeps:['coins']}",/Unknown playtest option keeps/],
    ["export default {keep:['coins'],after:null}",/after must be a function/],
    ['export default {}',/Empty playtest/],
    ['export default {prepare(){return false}}',/prepare returned false/],
  ]){
    writeFileSync(resolve(folder,'playtest.mjs'),source)
    const bad=runCLI(folder,'--json')
    assert.equal(bad.status,1,bad.stderr)
    assert.match(bad.stderr,reason)
    assert.equal(bad.stdout,'')
  }
  writeFileSync(resolve(folder,'playtest.mjs'),"export default {keep:['coins']}")
  const valid=runCLI(folder,'--json')
  assert.equal(valid.status,0,valid.stderr)
  const report=JSON.parse(valid.stdout)
  assert.equal(report.ok,true)
  assert.equal(report.phases.after.values.coins,1)
})

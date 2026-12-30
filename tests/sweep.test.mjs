import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {sweep,transportSchedule,junit} from '../tools/sweep.mjs'
import coins from '../examples/coins/game.mjs'
import buggy from '../examples/coins/buggy/game.mjs'
import pickup from '../examples/coins/playtest.mjs'
import spark from '../template/game.mjs'
import dash from '../template/playtest.mjs'

const local={players:[2],profiles:['clean']}
function cli(...args) {
  return spawnSync(process.execPath,['cli.mjs','sweep',...args], {
    cwd:resolve(import.meta.dirname,'..'),timeout:20000,windowsHide:true,encoding:'utf8'
  })
}
function scratch(t) {
  const path=mkdtempSync(join(tmpdir(),'bloodwire-sweep-'))
  t.after(()=>rmSync(path,{recursive:true,force:true}))
  return path
}

test('fault schedules repeat per seed, direction and peer, independent of arrival order',()=>{
  const a=transportSchedule(0), b=transportSchedule(0), c=transportSchedule(17)
  const samples=draw=>Array.from({length:24},()=>draw('p2','input'))
  const first=samples(a)
  for(const value of first) assert.ok(value>=0 && value<1)
  const interleaved=first.map(()=>{
    b('p1','input')
    b('p2','control')
    b('p2','snapshot')
    return b('p2','input')
  })
  assert.deepEqual(interleaved,first)
  assert.notDeepEqual(samples(c),first)
  assert.notDeepEqual(first,Array.from({length:24},()=>a('p2','snapshot')))
})

test('real Spark Rush sockets recover under seeded loss with four peers and the original score',async()=>{
  const random=Math.random
  const report=await sweep(spark,dash,{players:[4],profiles:['mobile'],seeds:[17]})
  assert.equal(Math.random,random)
  assert.equal(report.ok,true,JSON.stringify(report))
  const {metrics,checks}=report.cases[0]
  assert.deepEqual(checks.keep,['score'])
  assert.ok(checks.cutTick<checks.offlineTick && checks.offlineTick<checks.returnedTick)
  assert.equal(checks.confirmed,4)
  assert.ok(metrics.recoveryMs>0 && metrics.maxGapMs>0)
  assert.ok(metrics.inputs>0 && metrics.snapshots>0 && metrics.dropped>0)
  assert.doesNotMatch(JSON.stringify(report),/token|secret|auth|room|invite|\/wire|127\.0\.0\.1/i)
})

test('scenario drives an additional peer, checks a post-reconnect action and fails just one matrix cell',async()=>{
  let visits=0
  const report=await sweep(coins,{
    ...pickup,
    async prepare(ctx) {
      await pickup.prepare(ctx)
      const peer=ctx.peers[2]
      peer.input(1,0)
      await ctx.waitFor(peer,p=>p.x>0)
      peer.input(0,0)
    },
    async after(ctx) {
      visits++
      assert.equal(ctx.peers.length,3)
      assert.equal(ctx.signal.aborted,false)
      await pickup.after(ctx)
      if (ctx.seed===1) throw Error('expected <two> & "one"\ninvalid')
    }
  },{players:[3],profiles:['75,10,5'],seeds:[1,2]})
  assert.equal(visits,2)
  assert.equal(report.ok,false)
  assert.equal(report.passed,1)
  assert.equal(report.failed,1)
  assert.equal(report.cases[0].stage,'after')
  assert.equal(report.cases[1].ok,true)
  const xml=junit(report)
  assert.match(xml,/tests="2" failures="1"/)
  assert.match(xml,/expected &lt;two&gt; &amp; &quot;one&quot; invalid/)
  assert.equal(xml.match(/<testcase /g).length,2)
})

test('the first offline rule violation is caught even when the next snapshot can be dropped',async()=>{
  const report=await sweep(buggy,pickup,{players:[2],profiles:['220,60,40']})
  assert.equal(report.ok,false)
  const row=report.cases[0]
  assert.match(row.error,/coins changed at tick \d+ \(expected 1, got 0\)/)
  assert.ok(row.checks.offlineTick>row.checks.cutTick)
  assert.equal(row.stage,'recovery')
})

test('a transient rollback on a non-snapshot tick fails with class-based game rules',async()=>{
  class Game {
    #amount=9
    spawn(){return {coins:this.#amount}}
    move(){}
    tick({players,tick}){
      for(const p of players) p.coins=!p.connected && tick%3===1 ? 0 : this.#amount
    }
  }
  const result=await sweep(new Game(),{keep:['coins']},local)
  assert.equal(result.failed,1)
  assert.match(result.cases[0].error,/expected 9, got 0/)
})

test('invalid matrices, oversized bounds and invalid hooks are rejected before connecting',async()=>{
  for (const options of [
    {players:[1]}, {players:[5]}, {players:[2,2]}, {players:[]}, {players:'2'},
    {profiles:['typo']},{profiles:['501,0,0']},{profiles:['20,-1,0']},{profiles:['1,1,51']},
    {profiles:['a,1,0']},{profiles:['10,1,2.5']},{profiles:['wifi','wifi']},
    {seeds:[-1]},{seeds:[0x100000000]},{seeds:[null]},{seeds:[0,0]},
    {maxRecoveryMs:0},{maxGapMs:-2},{timeoutMs:999},{seed:17},
    {seeds:Array.from({length:11},(_,i)=>i)}
  ]) await assert.rejects(sweep(spark,dash,options))
  await assert.rejects(sweep({...coins,capacity:1}),/capacity/)
  await assert.rejects(sweep(coins,{keeps:['coins']}),/Unknown playtest/)
})

test('timeouts, forgotten waits, invalid predicates, game faults and missing fields cannot pass',async()=>{
  const ran=async (scenario, pattern, rules=coins, timeoutMs=8000)=>{
    const result=await sweep(rules,scenario,{...local,timeoutMs})
    assert.equal(result.failed,1)
    assert.match(result.cases[0].error,pattern)
  }
  await ran({prepare:({until})=>until(()=>false)},/Timed out.*prepare/,coins,1400)
  await ran({prepare({until}){until(()=>false)}},/Await until/)
  await ran({prepare:({until})=>until(async()=>false)},/synchronous/)
  await ran({prepare:()=>false},/prepare returned false/)
  await ran({keep:['missing']},/Missing player field/)
  await ran(undefined,/Server rule failed/,{...coins,tick(){throw Error('private details')}})
  await ran(undefined,/Server rule failed/,{...coins,leave(){throw Error('private details')}})
})

test('CI thresholds fail independently of gameplay assertions',async()=>{
  for (const [option,pattern] of [['maxGapMs',/Peer gap/],['maxRecoveryMs',/Recovery/]]) {
    const result=await sweep(coins,undefined,{...local,[option]:1})
    assert.equal(result.failed,1)
    assert.match(result.cases[0].error,pattern)
  }
})

test('CLI runs the complete product, returns JSON and JUnit, and cannot overwrite existing files',t=>{
  const path=scratch(t)
  const json=join(path,'out.json'), xml=join(path,'out.xml')
  const command=cli('examples/coins','--players','2,3','--seeds','42','--profile','clean',
    '--profile','30,5,0','--report',json,'--junit',xml,'--json')
  assert.equal(command.status,0,command.stderr+command.stdout)
  const result=JSON.parse(command.stdout)
  assert.equal(result.total,4)
  assert.equal(result.passed,4)
  assert.deepEqual(result,JSON.parse(readFileSync(json)))
  assert.equal(junit(result),readFileSync(xml,'utf8'))
  const repeat=cli('examples/coins','--report',json)
  assert.equal(repeat.status,1)
  assert.match(repeat.stderr,/new file/)
  assert.deepEqual(result,JSON.parse(readFileSync(json)))
})

test('CLI exits 1 on a real scoring failure and reports both failed cases',t=>{
  const path=scratch(t)
  const xml=join(path,'fail.xml')
  const command=cli('examples/coins/buggy','--players','2','--profile','wifi','--seeds','0,4294967295','--junit',xml)
  assert.equal(command.status,1,command.stderr)
  assert.match(command.stdout,/FAIL.*wifi.*seed 0.*coins changed/)
  assert.match(command.stdout,/0\/2 passed/)
  assert.match(readFileSync(xml,'utf8'),/tests="2" failures="2"/)
  writeFileSync(join(path,'game.mjs'),'export default {move(){}}')
  writeFileSync(join(path,'playtest.mjs'),'export default {typo: true}')
  const broken=cli(path,'--json')
  assert.equal(broken.status,1)
  assert.match(broken.stderr,/Unknown playtest/)
  assert.equal(broken.stdout,'')
})

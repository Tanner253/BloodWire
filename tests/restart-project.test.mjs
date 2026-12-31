import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'

const root = resolve(import.meta.dirname,'..')
const scratch = join(root,'.cache')
const game = "export default {move(){}, spawn(){return {coins:0}}}"
function fixture(t,rules=game,scenario) {
  mkdirSync(scratch,{recursive:true})
  const dir = mkdtempSync(join(scratch,'restart-project-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  writeFileSync(join(dir,'game.mjs'),rules)
  if (scenario) writeFileSync(join(dir,'playtest.mjs'),scenario)
  return dir
}

function run(folder,args=[],expected=0,temp) {
  const result = spawnSync(process.execPath,[join(root,'cli.mjs'),'restart-test',folder,...args],{
    cwd:root,windowsHide:true,encoding:'utf8',timeout:22000,
    env:temp ? {...process.env,TMP:temp,TEMP:temp,TMPDIR:temp} : process.env,
  })
  assert.ifError(result.error)
  assert.equal(result.status,expected,result.stdout+result.stderr)
  if (temp) assert.ok(!readdirSync(temp).some(file=>file.startsWith('bw-project-')))
  return args.includes('--json') ? JSON.parse(result.stdout) : result.stdout
}

test('SIGKILL replaces the actual game with the same two clients and fresh acknowledgments',()=>{
  const result = run('examples/coins',['--json'])
  assert.equal(result.mode,'SIGKILL')
  assert.equal(result.ok,true)
  assert.deepEqual(result.restored,{rooms:1,seats:2})
  assert.deepEqual(result.failures,[])
  const {before,returned,after} = result.phases
  for (const phase of [before,returned,after]) {
    assert.equal(phase.connected,true)
    assert.deepEqual(phase.values,{coins:1})
  }
  for (const [a,b] of [[before,returned],[returned,after]]) {
    assert.ok(a.tick<b.tick)
    for (const name of ['observer','player']) assert.ok(b.acks[name]>a.acks[name] && a.acks[name]>0)
  }
  assert.doesNotMatch(JSON.stringify(result),/token|secret|auth|[a-f0-9]{48}|127\.0\.0\.1/)
})

test('graceful replacement supports starter scenarios and human output',()=>{
  const output = run('template',['--graceful'])
  assert.match(output,/SIGTERM/)
  assert.match(output,/before.*score: 1/)
  assert.match(output,/returned.*score: 1/)
  assert.match(output,/after.*score: 1/)
  assert.match(output,/PASS/)
})

test('a module-scoped claim flag is lost on replacement and grants the same coin twice',t=>{
  const folder = fixture(t,[
    'let claimed = false',
    'export default {move(){}, spawn(){return {coins:0}},',
    "  action({player},name) { if (name==='take' && !claimed) { claimed=true; player.coins++ } } }",
  ].join('\n'),[
    "export default {keep:['coins'],async prepare({player,until}){",
    "  console.log('scenario running'); player.action('take'); await until(p=>p.coins===1)",
    "},async after({player,until}){",
    "  const tick=player.latest.tick; player.action('take'); await until((p,f)=>f.tick>=tick+6)",
    '}}',
  ].join('\n'))
  const result = run(folder,['--json'],1,folder)
  assert.equal(result.ok,false)
  assert.equal(result.phases.returned.values.coins,1)
  assert.deepEqual(result.failures,[{phase:'after',tick:result.phases.after.tick,
    field:'coins',expected:1,actual:2,missing:false}])
})

test('missing or misspelled scenarios and fields never become transport-only success',t=>{
  const folder = fixture(t)
  assert.match(run(folder,['--json'],1,folder).error,/Missing playtest\.mjs/)
  for (const [scenario,problem] of [
    ['export const keep=["coins"]',/default export/],
    ['export default {prepare(){}}',/at least one player field/],
    ['export default {keep:["coins"],aftre(){}}',/Unknown playtest option/],
    ['export default {keep:["coinz"]}',/Missing player field coinz/],
    ['export default {keep:["coins"],prepare(){return false}}',/prepare returned false/],
    ['export default {keep:["coins"],prepare({until}){until(()=>false)}}',/Await until/],
    ['export default {keep:["coins"],after(){return false}}',/after returned false/],
  ]) {
    writeFileSync(join(folder,'playtest.mjs'),scenario)
    const report = run(folder,['--json'],1,folder)
    assert.equal(report.ok,false)
    assert.match(report.error,problem)
  }
})

test('the first restored tick can lose a field and must report it as missing',t=>{
  const folder = fixture(t,[
    'let started=false',
    'export default {move(){}, spawn(){return {coins:0}},',
    '  action({player}) { player.coins=1 },',
    '  tick({players}) { if (!started) for(const p of players) if(p.coins) delete p.coins; started=true } }',
  ].join('\n'),"export default {keep:['coins'],async prepare({player,until}){player.action('take'); await until(p=>p.coins===1)}}")
  const result = run(folder,['--json'],1,folder)
  assert.equal(result.ok,false)
  const first = result.failures[0]
  assert.equal(first.phase,'returned')
  assert.equal(first.field,'coins')
  assert.equal(first.missing,true)
  assert.equal(first.expected,1)
})

test('invalid arguments, failed game startup and timeouts produce useful JSON and clean up',t=>{
  const folder = fixture(t,'export default {}',"export default {keep:['coins']}")
  assert.match(run(folder,['--timeout-ms','0','--json'],2,folder).error,/1000/)
  assert.match(run(folder,['--lan','--json'],2,folder).error,/lan/)
  assert.match(run(folder,['--json'],1,folder).error,/move/)
  writeFileSync(join(folder,'game.mjs'),game)
  writeFileSync(join(folder,'playtest.mjs'),"export default {keep:['coins'],prepare:({until})=>until(()=>false)}")
  const failed = run(folder,['--json','--timeout-ms','1500'],1,folder)
  assert.equal(failed.ok,false)
  assert.match(failed.error,/Timed out/)
})

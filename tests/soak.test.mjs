import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { runSoak } from '../tools/soak.mjs'

async function cli(...args) {
  const script = fileURLToPath(new URL('../tools/soak.mjs',import.meta.url))
  const child = spawn(process.execPath,[script,'--json',...args],{timeout:15000,windowsHide:true})
  let out = '', err = ''
  child.stdout.on('data',chunk=>{out+=chunk})
  child.stderr.on('data',chunk=>{err+=chunk})
  const [status,signal] = await once(child,'close')
  assert.equal(signal,null,err)
  assert.equal(err,'')
  assert.equal(out.trim().split('\n').length,1)
  return {status,report:JSON.parse(out)}
}

function checkTiming(summary) {
  assert.ok(summary.count>0)
  const {p50,p95,p99,max} = summary
  assert.ok(p50>=0 && p50<=p95 && p95<=p99 && p99<=max)
}

test('real rooms agree on snapshots and confirm every seeded socket recovery',async () => {
  const {status,report:r} = await cli('--rooms','3','--players','3','--seconds','2','--cuts','1','--seed','17')
  assert.equal(status,0,JSON.stringify(r))
  assert.equal(r.ok,true)
  assert.equal(r.clients,9)
  assert.equal(r.seed,17)
  assert.ok(r.durationMs>=2000)
  assert.ok(r.inputs>=r.ackMs.count && r.ackMs.count>=r.clients)
  assert.ok(r.serverFrames>0 && r.snapshots>r.serverFrames && r.comparisons>0)
  assert.equal(r.completedCuts,3)
  assert.equal(r.plannedCuts,3)
  assert.equal(r.cutsTruncated,false)
  assert.equal(r.cuts.length,3)
  assert.equal(r.recoveryMs.count,3)
  assert.equal(r.recoveryMs.max,Math.max(...r.cuts.map(c=>c.recoveryMs)))
  assert.ok(r.cuts.every((c,i) => i===0 || c.atMs>=r.cuts[i-1].atMs))
  for (const cut of r.cuts) {
    assert.equal(cut.offlineWitnesses,2)
    assert.equal(cut.confirmedBy,3)
    assert.ok(cut.atMs>0 && cut.recoveryMs>0 && cut.atMs+cut.recoveryMs<=r.durationMs+0.002)
  }
  const sorted = r.cuts.slice().sort((a,b)=>a.room-b.room)
  assert.deepEqual(sorted.map(c=>c.room),[1,2,3])
  assert.deepEqual(sorted.map(c=>c.player),[1,1,3])
  assert.equal(r.gapMs.count,r.snapshots-r.clients-r.completedCuts)
  for (const hist of [r.loopMs,r.ackMs,r.gapMs,r.recoveryMs]) checkTiming(hist)
  assert.ok(r.payload.bytesIn>0 && r.payload.bytesOut>0)
  assert.ok(Object.values(r.server).every(n=>n===0))
  const mem = r.resources
  assert.ok(mem.rssPeakMiB>=mem.rssStartMiB && mem.rssPeakMiB>=mem.rssEndMiB)
  assert.ok(mem.heapStartMiB>0 && mem.heapEndMiB>0 && mem.cpuMs>=0 && mem.cpuPercent>=0)
  assert.doesNotMatch(JSON.stringify(r),/token|credentials|ws:\/\/|session|R\d+P\d+/i)
})

test('single-seat run omits invented recovery timings and includes same-seat input acknowledgements',async () => {
  const report = await runSoak({rooms:1,players:1,seconds:1,seed:0})
  assert.equal(report.ok,true,JSON.stringify(report))
  assert.equal(report.comparisons,0)
  assert.equal(report.cuts.length,0)
  assert.equal(report.recoveryMs.count,0)
  for (const key of ['p50','p95','p99','max']) assert.equal(report.recoveryMs[key],null)
  assert.ok(report.snapshots>=2 && report.ackMs.count>0)
  assert.equal(report.snapshots-1,report.gapMs.count)
})

test('CI exit 1 keeps evidence and reports every exceeded timing and resource budget',async () => {
  const flags = ['--max-gap','--max-ack','--max-recovery','--max-loop','--max-rss']
  const {status,report} = await cli('--rooms','1','--players','2','--seconds','1.5',
    '--cuts','1',...flags.flatMap(flag=>[flag,'0']))
  assert.equal(status,1)
  assert.equal(report.ok,false)
  assert.equal(report.completedCuts,1)
  for (const flag of flags) assert.ok(report.errors.some(message=>message.startsWith(flag+' exceeded')))
})

test('configuration and remote addresses are refused before the measurement starts',async () => {
  for (const options of [{rooms:0},{rooms:65},{players:0},{players:33},{rooms:9,players:32},
    {cuts:2,seconds:1},{players:1,cuts:1},{'max-recovery':100},{seconds:0.9},{seconds:3601},
    {seed:-1},{seed:0x100000000},{'max-rss':Infinity},{'max-gap':''},{url:'ws://example.invalid'}]) {
    await assert.rejects(runSoak(options))
  }
  const {status,report} = await cli('--url','ws://example.invalid')
  assert.equal(status,2)
  assert.equal(report.ok,false)
  assert.ok(!Object.hasOwn(report,'snapshots'))
})

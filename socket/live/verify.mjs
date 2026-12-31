// Reconcile independently observed client events with the remote host's log.
import {execFileSync} from 'node:child_process'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'

const [region, executable] = process.argv.slice(2)
assert.ok(/^[a-z0-9-]{1,24}$/.test(region ?? '') && executable, 'Usage: node live/verify.mjs REGION BINARY')
const {BLOODWIRE_TEST_KEY:key, BLOODWIRE_TEST_URL:target} = process.env
assert.ok(/^[0-9a-f]{64}$/.test(key ?? ''), 'Set a fresh BLOODWIRE_TEST_KEY')
const url = new URL(target)
assert.ok(url.protocol === 'wss:' && url.pathname === '/wire' && !url.username && !url.password && !url.search && !url.hash)
url.protocol = 'https:'
url.pathname = '/report'
async function getLog() {
  const response = await fetch(url, {headers:{'X-BloodWire-Test':key}, redirect:'error',signal:AbortSignal.timeout(12000)})
  assert.equal(response.status,200)
  const rows = await response.json()
  assert.ok(Array.isArray(rows))
  return rows
}
assert.equal((await getLog()).length,0,'Start a fresh test host for this sweep')
const started = new Date().toISOString()
const observations = execFileSync(resolve(executable), [], {
  timeout:180000, encoding:'utf8', windowsHide:true, stdio:['ignore','pipe','inherit']
}).trim().split(/\r?\n/).map(line=>JSON.parse(line))
const splits = [1,2,63,125,126,127,256,512,768,898,899,1023]
assert.equal(observations.length, splits.length*2)
let host = await getLog()
for (let tries=0; tries<10 && host.some(row=>row.reply===null); tries++) {
  await delay(200)
  host = await getLog()
}
assert.equal(host.length, observations.length)
const runs = observations.map((row,i) => {
  const {split,mode,code,reason,ping,snapshots} = row
  const {reply,replyBytes,pong,pingMs,closeMs,failed} = host[i]
  assert.equal(split,splits[i>>1])
  assert.equal(mode,i%2?'complete':'close')
  assert.equal(split,host[i].split)
  assert.equal(mode,host[i].mode)
  assert.equal(code,1001)
  assert.equal(reason,'deploy')
  assert.equal(reply,code)
  assert.equal(replyBytes,0)
  assert.equal(ping,true)
  assert.equal(pong,true)
  assert.equal(snapshots,i%2)
  assert.ok(!failed && [pingMs,closeMs].every(n=>Number.isFinite(n)&&n>=0))
  return {region,split,mode,code,reason,reply,replyBytes,ping,pong,snapshots,pingMs,closeMs}
})
console.log(JSON.stringify({started,finished:new Date().toISOString(),runs}))

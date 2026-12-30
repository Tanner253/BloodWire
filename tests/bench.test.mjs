import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { startGame } from '../dev.mjs'
const start = () => startGame({folder:resolve(import.meta.dirname,'../template'),port:0})
import { Wire } from '../web/wire.js'

async function run(...args) {
  const child = spawn(process.execPath, [resolve(import.meta.dirname, '../tools/bench.mjs'), '--json', ...args],
    { windowsHide: true, timeout: 10000 })
  let text = '', stderr = ''
  child.stdout.on('data', data => { text += data })
  child.stderr.on('data', data => { stderr += data })
  const [status, signal] = await once(child, 'close')
  assert.equal(signal, null, stderr)
  assert.ok(text.trim(), stderr)
  return { status, report: JSON.parse(text) }
}

test('private hub reports real timings, acknowledgements and aggregate payload rates', async () => {
  const { status, report: r } = await run('--clients', '3', '--seconds', '0.65')
  assert.equal(status, 0, JSON.stringify(r))
  assert.equal(r.joined, 3)
  assert.equal(r.ok, true)
  assert.equal(r.gapMs.count, r.frames - r.joined)
  assert.ok(r.updates >= r.ackMs.count)
  for (const stat of [r.rttMs, r.gapMs, r.ackMs]) {
    assert.ok(stat.count >= 3 && stat.median >= 0)
    assert.ok(stat.median <= stat.p95 && stat.p95 <= stat.max)
  }
  assert.ok(Object.values(r.payload).every(n => n > 0))
})

test('existing arena joins by code, exercises inputs, and fails explicit thresholds', async t => {
  const app = await start()
  const url = app.url.replace('http:', 'ws:') + '/wire'
  const owner = new Wire({ url, autoReconnect: false })
  t.after(() => { owner.close(); app.close() })
  const ready = new Promise((resolve, reject) => owner.on('welcome', resolve).on('error', reject))
  owner.connect()
  const { room } = await ready
  owner.command('network', { latency: 60, loss: 0, jitter: 0 })
  const { status, report: r } = await run('--url', url, '--room', room, '--clients', '0', '--seconds', '0.8',
    '--max-gap', '5', '--max-rtt', '5')
  assert.equal(status, 1)
  assert.equal(r.clients, 1)
  assert.equal(r.room, room)
  assert.equal(r.joined, 1)
  assert.ok(r.ackMs.count > 0)
  assert.match(r.errors.join(' '), /RTT p95/)
  assert.match(r.errors.join(' '), /Snapshot gap/)
})

test('missing room reports rejected joins and fails without fabricated samples', async t => {
  const app = await start()
  t.after(() => app.close())
  const { status, report: r } = await run('--url', app.url.replace('http:', 'ws:') + '/wire',
    '--room', 'NOTAROOM', '--clients', '2')
  assert.equal(status, 1)
  assert.equal(r.joined, 0)
  assert.equal(r.joinErrors.length, 2)
  assert.match(r.joinErrors[0], /closed/)
  assert.equal(r.rttMs.median, null)
})

test('rejects off-machine destinations before sending any traffic', async () => {
  for (const url of ['ws://example.invalid/wire', 'ws://127.0.0.1@example.invalid/wire', 'ws://192.168.0.1/wire']) {
    const { status, report } = await run('--url', url)
    assert.equal(status, 2)
    assert.match(report.errors[0], /loopback/)
  }
})

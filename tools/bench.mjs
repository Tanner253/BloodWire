import { once } from 'node:events'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { createHub } from '../hub.mjs'
import { Wire } from '../web/wire.js'

const usage = `node tools/bench.mjs [--url ws://127.0.0.1:8791/wire] [--room CODE]
  --clients N    Players in one room, clamped to 1–32 (default 4)
  --seconds N    Measurement time, 0.25–300 seconds (default 5)
  --max-rtt MS   Fail if the 95th percentile round trip exceeds MS
  --max-gap MS   Fail if any snapshot gap exceeds MS
  --json         Print one JSON object
Without --url a private loopback hub starts and stops with the test.`

function options(args) {
  const str = { type: 'string' }
  const { values: v } = parseArgs({ args, options: {
    url: str, room: str, clients: str, seconds: str, 'max-rtt': str, 'max-gap': str, json: { type: 'boolean' },
  } })
  const clients = Number(v.clients ?? 4)
  const seconds = Number(v.seconds ?? 5)
  if (!Number.isInteger(clients) || v.clients === '') throw Error('--clients requires an integer')
  if (!(seconds >= 0.25 && seconds <= 300)) throw Error('--seconds must be between 0.25 and 300')
  for (const key of ['max-rtt', 'max-gap']) {
    if (v[key] !== undefined && (!v[key].trim() || !Number.isFinite(+v[key]) || +v[key] < 0))
      throw Error(`--${key} requires nonnegative milliseconds`)
  }
  if (v.room !== undefined && (!v.url || !/^[A-Za-z0-9]{1,32}$/.test(v.room))) throw Error('--room requires --url and a room code')
  if (v.url !== undefined) {
    const u = new URL(v.url)
    if (!['ws:', 'wss:'].includes(u.protocol) || !['127.0.0.1', '[::1]', 'localhost'].includes(u.hostname)
        || u.username || u.password || u.hash || u.search)
      throw Error('Only loopback WebSocket URLs without credentials, queries or fragments are allowed')
    if (u.hostname === 'localhost') u.hostname = '127.0.0.1'
    v.url = u.href
  }
  return { ...v, clients: Math.max(1, Math.min(32, clients)), seconds }
}

const round = n => Math.round(n * 100) / 100
function stats(samples) {
  samples.sort((a, b) => a - b)
  const count = samples.length
  if (!count) return { count, median: null, p95: null, max: null }
  const middle = Math.floor(count / 2)
  return { count, median: round((samples[middle] + samples[count - 1 - middle]) / 2),
    p95: round(samples[Math.ceil(count * .95) - 1]), max: round(samples.at(-1)) }
}

async function run({ url, room, clients, seconds, ...limits }) {
  const peers = [], joinErrors = [], errors = []
  const rtt = [], gaps = [], ack = []
  let server, hub, interval, measuring = false, closing = false
  function join(index) {
    const name = 'Bench-' + index
    const wire = new Wire({ url, room, name, autoReconnect: false })
    const peer = { wire, name, frames: 0, updates: 0, pongs: 0, acks: 0, pending: new Map(), pings: new Map() }
    peers.push(peer)
    return new Promise(done => {
      const timer = setTimeout(() => fail('Join timed out'), 3000)
      function fail(reason) {
        if (peer.failed || closing) return
        peer.failed = true
        clearTimeout(timer)
        const message = name + ': ' + String(reason).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 180)
        if (peer.joined) errors.push(message)
        else joinErrors.push(message)
        wire.close()
        done()
      }
      wire.on('status', s => {
        // A server rejection dispatches 'error' immediately after 'offline'.
        if (s === 'offline') queueMicrotask(() => fail(peer.joined ? 'Disconnected' : 'Connection failed'))
      }).on('error', m => fail(m.message)).on('welcome', m => {
        clearTimeout(timer)
        if (!m.room || !m.id) return fail('Invalid welcome')
        peer.joined = true
        room = m.room
        done()
      }).on('pong', ({ time }) => {
        if (!measuring || !peer.pings.has(time)) return
        rtt.push(performance.now() - peer.pings.get(time))
        peer.pings.delete(time)
        peer.pongs++
      }).on('frame', frame => {
        const player = Array.isArray(frame.players) && frame.players.find(p => p?.id === wire.id)
        if (player) peer.shared = Object.hasOwn(player, 'state')
        if (!measuring) return
        const now = performance.now()
        if (peer.frames++) gaps.push(now - peer.last)
        peer.last = now
        if (peer.pending.has(player?.ack)) {
          ack.push(now - peer.pending.get(player.ack))
          peer.acks++
          // A newer acknowledged state can supersede several earlier ones.
          for (const seq of peer.pending.keys()) {
            if (seq > player.ack) break
            peer.pending.delete(seq)
          }
        }
      }).connect()
    })
  }

  try {
    if (!url) {
      server = createServer()
      hub = createHub(server, { capacity: clients })
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      url = `ws://127.0.0.1:${server.address().port}/wire`
    }
    if (!room) await join(1)
    if (room) await Promise.all(Array.from({ length: clients - peers.length }, (_, i) => join(clients - i)))
    const online = peers.filter(p => p.joined)
    for (const p of online) {
      p.rx = p.wire.received
      p.tx = p.wire.sent
    }
    let step = 0
    function transmit() {
      for (const [i, p] of online.entries()) {
        if (p.failed) continue
        const now = performance.now()
        if (step % 5 === 0) {
          const time = performance.timeOrigin + now
          p.pings.set(time, now)
          p.wire.command('ping', { time })
        }
        if (p.shared === undefined) continue
        const x = round(Math.cos(i + step / 10)), y = round(Math.sin(i + step / 10))
        const seq = p.shared ? p.wire.sync({ x, y }) : p.wire.input(x, y)
        if (seq) { p.pending.set(seq, now); p.updates++ }
      }
      step++
    }
    const start = performance.now()
    if (online.length) {
      measuring = true
      transmit()
      interval = setInterval(transmit, 50)
      await sleep(seconds * 1000)
      measuring = false
    }
    const elapsed = online.length ? (performance.now() - start) / 1000 : 0
    let sent = 0, received = 0, frames = 0, updates = 0
    for (const p of online) {
      sent += p.wire.sent - p.tx
      received += p.wire.received - p.rx
      frames += p.frames
      updates += p.updates
      if (p.failed) continue
      if (p.frames < 2) errors.push(p.name + ': fewer than two snapshots')
      if (!p.pongs) errors.push(p.name + ': no ping replies')
      if (!p.acks) errors.push(p.name + ': no acknowledged updates')
    }
    const rttMs = stats(rtt), gapMs = stats(gaps), ackMs = stats(ack)
    if (rttMs.p95 > limits['max-rtt']) errors.push(`RTT p95 ${rttMs.p95} ms exceeds ${limits['max-rtt']} ms`)
    if (gapMs.max > limits['max-gap']) errors.push(`Snapshot gap ${gapMs.max} ms exceeds ${limits['max-gap']} ms`)
    const rate = bytes => elapsed ? Math.round(bytes / elapsed) : 0
    return { ok: !joinErrors.length && !errors.length, url, room: room || null, clients, joined: online.length,
      seconds: round(elapsed), frames, updates, rttMs, gapMs, ackMs,
      payload: { sent, received, sentBytesPerSecond: rate(sent), receivedBytesPerSecond: rate(received) },
      joinErrors, errors }
  } finally {
    closing = true
    clearInterval(interval)
    for (const peer of peers) peer.wire.close()
    hub?.close()
    server?.close()
  }
}

function summary(r) {
  const line = (label, m) => m.count
    ? `${label.padEnd(15)} median ${m.median} ms   p95 ${m.p95} ms   max ${m.max} ms   n=${m.count}`
    : label + '  no samples'
  return [
    `BloodWire  ${r.ok ? 'PASS' : 'FAIL'}  ${r.url}  room ${r.room || '-'}`,
    `${r.joined}/${r.clients} joined   ${r.seconds}s   ${r.frames} snapshots   ${r.updates} updates`,
    line('RTT', r.rttMs), line('Snapshot gap', r.gapMs), line('Update to ack', r.ackMs),
    `Payload   up ${r.payload.sentBytesPerSecond} B/s   down ${r.payload.receivedBytesPerSecond} B/s`,
    ...r.joinErrors, ...r.errors,
  ].join('\n')
}

export async function bench(args = []) {
  if (args.includes('--help')) { console.log(usage); return 0 }
  let config
  try {
    config = options(args)
    const report = await run(config)
    console.log(config.json ? JSON.stringify(report) : summary(report))
    return report.ok ? 0 : 1
  } catch (e) {
    if (args.includes('--json')) console.log(JSON.stringify({ ok: false, errors: [e.message] }))
    else console.error('BloodWire bench: ' + e.message)
    return config ? 1 : 2
  }
}

if (resolve(process.argv[1] || '') === import.meta.filename) process.exitCode = await bench(process.argv.slice(2))

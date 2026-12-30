import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createHub } from '../hub.mjs'
import { arena } from '../arena.mjs'
import { Wire } from '../web/wire.js'

// Observe the real SDK over loopback. Await protocol events rather than sleeping
// for a guessed number of server ticks.
function next(wire, type, matches = () => true) {
  return new Promise((resolve, reject) => {
    const abort = new AbortController()
    const timer = setTimeout(() => {
      abort.abort()
      reject(new Error(`Timed out awaiting ${type} for ${wire.name} (${wire.status})`))
    }, 4000)
    const done = () => {
      clearTimeout(timer)
      abort.abort()
    }
    wire.addEventListener(type, event => {
      if (!matches(event.detail)) return
      done()
      resolve(event.detail)
    }, { signal: abort.signal })
    if (type !== 'error') wire.addEventListener('error', event => {
      done()
      reject(new Error(event.detail.message))
    }, { signal: abort.signal })
  })
}

async function studio(t) {
  const server = createServer()
  const hub = createHub(server, { game: arena, bots: 3 })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const clients = []
  t.after(() => {
    for (const client of clients) client.close()
    hub.close()
    server.close()
  })
  const url = 'ws://127.0.0.1:' + server.address().port + '/wire'
  function client(name, room) {
    const wire = new Wire({ url, name, room })
    clients.push(wire)
    return wire
  }
  async function join(name, room) {
    const wire = client(name, room)
    const welcome = next(wire, 'welcome')
    wire.connect()
    await welcome
    assert.equal(wire.status, 'online')
    return wire
  }
  return { client, join, rooms: hub.rooms }
}

const pilot = (frame, wire) => frame.players.find(p => p.id === wire.id)
const humans = frame => frame.players.filter(p => !p.bot)
const bots = frame => frame.players.filter(p => p.bot).map(p => p.id)
const clean = { latency: 0, jitter: 0, loss: 0 }

test('two pilots see identical positions and input acknowledgements at the same tick', async t => {
  const { join } = await studio(t)
  const host = await join('Atlas')
  const guest = await join('Luna', host.room.toLowerCase())
  assert.equal(guest.room, host.room)
  assert.notEqual(host.id, guest.id)
  const initial = await next(host, 'frame', f => humans(f).length === 2)
  assert.equal(initial.owner, host.id)
  assert.equal(pilot(initial, guest).name, 'Luna')
  assert.ok(initial.players.every(p => !('token' in p)))

  const a = host.input(1, 0)
  const b = guest.input(0, -1)
  assert.equal(a, 1)
  assert.equal(b, 1)
  const seen = f => pilot(f, host)?.ack === a && pilot(f, guest)?.ack === b
  const [first, second] = await Promise.all([next(host, 'frame', seen), next(guest, 'frame', seen)])
  assert.deepEqual(first, second)
  assert.ok(first.tick > initial.tick)
  assert.ok(pilot(first, host).x > pilot(initial, host).x)
  assert.ok(pilot(first, guest).y < pilot(initial, guest).y)

  const stop = host.input(0, 0)
  host.command('input', { seq: a, x: -1, y: 0 })
  host.command('input', { seq: stop, x: -1, y: 0 })
  host.command('rename', { name: 'Atlas II' })
  const after = await next(guest, 'frame', f => pilot(f, host).name === 'Atlas II')
  assert.equal(pilot(after, host).ack, stop)
  assert.ok(pilot(after, host).vx >= 0, 'duplicate and older inputs cannot reverse the ship')
})

test('only the owner can add or remove bots, reset play and change the network', async t => {
  const { join } = await studio(t)
  const host = await join('Atlas')
  const guest = await join('Luna', host.room)
  assert.equal(host.owner, true)
  assert.equal(guest.owner, false)
  const initial = await next(guest, 'frame')
  const original = bots(initial)
  assert.ok(original.length > 0)

  guest.command('bot', { action: 'remove', id: original[0] })
  guest.command('bot', { action: 'add' })
  guest.command('network', { latency: 150, jitter: 30, loss: 10 })
  guest.command('reset')
  // Rename travels on the same ordered socket after all the denied commands.
  guest.command('rename', { name: 'Violet' })
  const denied = await next(host, 'frame', f => pilot(f, guest)?.name === 'Violet')
  assert.deepEqual(bots(denied), original)
  assert.deepEqual(denied.network, clean)
  assert.equal(denied.epoch, initial.epoch)

  host.command('bot', { action: 'add' })
  const added = await next(guest, 'frame', f => bots(f).length === original.length + 1)
  const extra = bots(added).find(id => !original.includes(id))
  assert.ok(extra)
  host.command('bot', { action: 'remove', id: original[0] })
  host.command('reset')
  const reset = await next(guest, 'frame', f => f.epoch === initial.epoch + 1)
  assert.deepEqual(bots(reset), [...original.slice(1), extra])
  assert.equal(humans(reset).length, 2)
  const settings = { latency: 90, jitter: 15, loss: 3 }
  host.command('network', settings)
  assert.deepEqual((await next(guest, 'network')).network, settings)
})

test('independent rooms isolate membership, movement, resets and network settings', async t => {
  const { join } = await studio(t)
  const a = await join('First')
  const b = await join('Second')
  assert.notEqual(b.room, a.room)
  const before = await next(b, 'frame')
  await join('Visitor', a.room)
  a.command('network', { ...clean, latency: 50 })
  a.command('reset')
  const seq = a.input(1, 0)
  const changed = await next(a, 'frame', f => pilot(f, a).ack === seq)
  assert.equal(changed.epoch, 1)
  assert.equal(changed.network.latency, 50)
  assert.equal(humans(changed).length, 2)

  const after = await next(b, 'frame')
  assert.deepEqual(humans(after), humans(before))
  assert.deepEqual(humans(after).map(p => p.name), ['Second'])
  assert.deepEqual(after.network, clean)
  assert.equal(after.epoch, before.epoch)
  assert.equal(after.owner, b.id)
})

test('configured round-trip latency delays input confirmation and reset cancels queued input', async t => {
  const { join } = await studio(t)
  const host = await join('Atlas')
  const guest = await join('Luna', host.room)
  const latency = 140
  host.command('network', { ...clean, latency })
  await next(guest, 'network')
  const started = performance.now()
  const seq = guest.input(1, 0)
  const confirmed = await next(host, 'frame', f => pilot(f, guest)?.ack === seq)
  assert.ok(performance.now() - started >= latency - 5, 'input and state must each traverse half the RTT')
  assert.equal(confirmed.network.latency, latency)

  // Input and reset are ordered on one socket. Only the input is delayed.
  host.input(1, 0)
  host.command('reset')
  const pong = next(host, 'pong', p => p.time === 123)
  host.command('ping', { time: 123 })
  await pong
  const later = await next(guest, 'frame', f => f.epoch === confirmed.epoch + 1)
  assert.equal(pilot(later, host).ack, 0)
  assert.equal(pilot(later, host).vx, 0)
})

test('loss drops input and snapshots while control packets keep working', async t => {
  const { join } = await studio(t)
  const host = await join('Atlas')
  const guest = await join('Luna', host.room)
  // Drive the real channel on either side of the loss threshold deterministically.
  const draw = t.mock.method(Math, 'random', () => 0.1)
  host.command('network', { ...clean, latency: 120, loss: 50 })
  await next(guest, 'network')
  const lost = guest.input(1, 0)
  guest.command('ping', { time: 456 })
  await next(guest, 'pong', p => p.time === 456)
  draw.mock.mockImplementation(() => 0.9)
  const recovered = await next(host, 'frame', f => f.network.loss === 50)
  assert.ok(recovered.dropped >= 3, 'lost input and at least one snapshot per pilot')
  assert.equal(recovered.dropped, recovered.sent)
  assert.equal(pilot(recovered, guest).ack, 0)
  const accepted = guest.input(-1, 0)
  assert.equal(accepted, lost + 1)
  const frame = await next(host, 'frame', f => pilot(f, guest).ack === accepted)
  assert.ok(pilot(frame, guest).vx < 0)
})

test('an interrupted owner reconnects to the same seat and resumes input', async t => {
  const { join, rooms } = await studio(t)
  const host = await join('Atlas')
  const guest = await join('Luna', host.room)
  const id = host.id
  const seq = host.input(1, 0)
  const before = await next(guest, 'frame', f => pilot(f, host)?.ack === seq)
  const previous = pilot(before, host)

  // Sever the transport from the server end, leaving the live SDK to retry.
  const retry = next(host, 'status', status => status === 'reconnecting')
  const offline = next(guest, 'frame', f => pilot(f, host)?.connected === false)
  const welcome = next(host, 'welcome')
  rooms.get(host.room).members.get(id).ws.terminate()
  await retry
  assert.equal(host.input(0, 1), undefined, 'offline input must not be buffered')
  const [away, resumed] = await Promise.all([offline, welcome])
  assert.equal(away.owner, id)
  assert.equal(resumed.id, id)
  assert.equal(resumed.room, guest.room)
  assert.equal(host.owner, true)

  const after = await next(guest, 'frame', f => pilot(f, host)?.connected === true)
  assert.equal(humans(after).length, 2)
  assert.equal(pilot(after, host).color, previous.color)
  assert.equal(pilot(after, host).ack, seq)
  const nextSeq = host.input(0, 1)
  assert.equal(nextSeq, seq + 1)
  const moving = await next(guest, 'frame', f => pilot(f, host).ack === nextSeq)
  assert.ok(pilot(moving, host).y > previous.y)
})

test('a departing owner keeps their seat until expiry, then ownership transfers', async t => {
  const { join, rooms } = await studio(t)
  const host = await join('Atlas')
  const guest = await join('Luna', host.room)
  host.close()
  const away = await next(guest, 'frame', f => pilot(f, host)?.connected === false)
  assert.equal(away.owner, host.id)
  assert.equal(guest.owner, false)

  // Advance this one expiry deadline to avoid waiting through the grace period.
  rooms.get(host.room).members.get(host.id).expires = 0
  const promoted = await next(guest, 'frame', f => f.owner === guest.id)
  assert.equal(guest.owner, true)
  assert.equal(pilot(promoted, host), undefined)
  guest.command('reset')
  await next(guest, 'frame', f => f.epoch === promoted.epoch + 1)
})

test('rejoining after expiry starts a fresh input sequence', async t => {
  const { join, rooms } = await studio(t)
  const host = await join('Atlas')
  const guest = await join('Luna', host.room)
  const oldId = guest.id
  // Simulate a long session close to the maximum acceptable sequence gap.
  guest.seq = 4095
  const last = guest.input(1, 0)
  await next(host, 'frame', f => pilot(f, guest)?.ack === last)
  guest.close()
  await next(host, 'frame', f => pilot(f, guest)?.connected === false)
  rooms.get(host.room).members.get(oldId).expires = 0
  await next(host, 'frame', f => !pilot(f, guest))

  const ready = next(guest, 'welcome')
  guest.connect()
  await ready
  assert.notEqual(guest.id, oldId)
  const first = guest.input(0, 1)
  assert.equal(first, 1)
  const frame = await next(host, 'frame', f => pilot(f, guest)?.ack === first)
  assert.ok(pilot(frame, guest).vy > 0)
})

test('new human pilots replace bots at capacity and a full human room rejects extra joins', async t => {
  const { client, join } = await studio(t)
  const host = client('Atlas')
  const ready = next(host, 'welcome')
  host.connect()
  const { capacity } = await ready
  for (let i = 1; i < capacity; i++) await join('Pilot ' + i, host.room)
  const full = await next(host, 'frame', f => humans(f).length === capacity)
  assert.equal(full.players.length, capacity)
  assert.deepEqual(bots(full), [])

  const extra = client('Late', host.room)
  const denied = next(extra, 'error')
  extra.connect()
  assert.match((await denied).message, /full/i)
  assert.equal(extra.status, 'offline')
  assert.equal(humans(await next(host, 'frame')).length, capacity)
})

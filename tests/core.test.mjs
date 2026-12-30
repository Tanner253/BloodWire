import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { makeCore } from '../web/core.js'

const module = new WebAssembly.Module(readFileSync(new URL('../web/wirecore.wasm', import.meta.url)))
const core = makeCore(module)
const expected = [66, 87, 1, 1, 120, 86, 52, 18, 129, 64, 1, 128]

test('Blood packet format matches the native golden vector without host imports', () => {
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  const a = core.pack(0x12345678, -1, 0.5, 0x8001)
  assert.deepEqual([...a], expected)
  assert.deepEqual(core.unpack(a), {seq: 0x12345678, x: -1, y: 64/127, buttons: 0x8001})
  const b = core.pack(0xffffffff, 1, -1, 65535)
  assert.deepEqual(core.unpack(b), {seq: 0xffffffff, x: 1, y: -1, buttons: 65535})
  assert.deepEqual([...a], expected)
  const nested = Buffer.from([42, ...expected, 42]).subarray(1, 13)
  assert.deepEqual(core.unpack(nested), core.unpack(a))
})

test('axis codes are canonical across every representable value', () => {
  for (let i = -127; i <= 127; i++) {
    const packet = core.pack(i + 128, i/127, -i/127)
    assert.equal(packet[8], i & 255)
    assert.equal(packet[9], -i & 255)
    const d = core.unpack(packet)
    assert.equal(d.x, i/127)
    assert.equal(d.y, (-i || 0)/127)
    assert.equal(d.buttons, 0)
  }
})

test('reject malformed frames, extra bytes, and numeric coercion', () => {
  const packet = new Uint8Array(expected)
  for (const v of [null, [], packet.buffer, packet.subarray(1), new Uint8Array(13), new Uint16Array(12)]) {
    assert.equal(core.unpack(v), null)
  }
  for (const [i, value] of [[0,0],[1,0],[2,2],[3,0],[8,128],[9,128]]) {
    const bad = packet.slice()
    bad[i] = value
    assert.equal(core.unpack(bad), null)
  }
  assert.equal(core.unpack(packet.fill(0, 4, 8)), null)
  for (const seq of [0, -1, '1', 1.5, Infinity, 0x100000001]) {
    assert.throws(() => core.pack(seq, 0, 0), RangeError)
  }
  for (const axis of [NaN, Infinity, -Infinity, '0', null, -1.01, 1.01]) {
    assert.throws(() => core.pack(1, axis, 0), RangeError)
    assert.throws(() => core.pack(1, 0, axis), RangeError)
  }
  for (const mask of [-1, NaN, 1.5, 65536, 0x100000000]) {
    assert.throws(() => core.pack(1, 0, 0, mask), RangeError)
  }
})

test('input expiry and clipped replay do not simulate already confirmed ticks', () => {
  assert.equal(core.ordered(20, 21), true)
  assert.equal(core.ordered(20, 20), false)
  assert.equal(core.ordered(20, 19), false)
  assert.equal(core.ordered(0, 4097), false)
  assert.equal(core.active(25, 25), true)
  assert.equal(core.active(26, 25), false)
  assert.equal(core.active(-1, 30), false)
  const segments = [[20,65], [65,89], [89,110]]
  assert.deepEqual(segments.map(([a,b]) => core.replayTicks(a,b,60,100,20)), [0,9,11])
  assert.equal(core.replayTicks(0, 0xffffffff, 0, 0xffffffff, 0xffffffff), 0xffffffff)
  assert.equal(core.replayTicks(5, 4, 1, 10, 20), 0)
})

test('jitter estimator adapts to early and late packets, then decays', () => {
  assert.equal(core.observeJitter(0, 66, 20), 1)
  assert.equal(core.observeJitter(0, 34, 20), 1)
  assert.equal(core.observeJitter(16, 50, 20), 15)
  assert.equal(core.bufferMs(0, 20), 50)
  assert.equal(core.bufferMs(10, 20), 70)
  assert.equal(core.bufferMs(500, 20), 250)
  assert.equal(core.bufferMs(500, 2), 500)
  assert.equal(core.bufferMs(Infinity, 20), 0)
  assert.equal(core.bufferMs(100, 0), 0)
})

test('input tape counts gaps and button edges, including simultaneous presses', () => {
  const empty = {count:0, missed:0, presses:0, malformedIndex:-1, outOfOrderIndex:-1}
  const tape = Buffer.concat([
    core.pack(9, -1, 1, 3), core.pack(12, 0, 0, 0x8002),
    core.pack(13, 0, 0, 0x8002), core.pack(15, 0, 0, 3),
  ])
  const original = Buffer.from(tape)
  const result = core.inspectTape(tape)
  assert.deepEqual(result, {...empty, count:4, missed:3, presses:4})
  assert.deepEqual(core.inspectTape(tape.subarray(0,47)), {
    ...empty, count:3, missed:2, presses:3, malformedIndex:3,
  })
  assert.deepEqual(core.inspectTape(new Uint8Array()), empty)
  assert.deepEqual(core.inspectTape(tape), result)
  assert.deepEqual(tape, original)
  const span = Buffer.concat([core.pack(1, 0, 0), core.pack(0xffffffff, 0, 0)])
  assert.equal(core.inspectTape(span).missed, 0xfffffffd)
})

test('the first invalid record stops a tape with a zero-based diagnostic', () => {
  const first = core.pack(44, 0, 0, 1)
  const tail = core.pack(99, 0, 0, 0xffff)
  for (const seq of [43,44]) {
    assert.deepEqual(core.inspectTape(Buffer.concat([first,core.pack(seq,1,0),tail])), {
      count:1, missed:0, presses:1, malformedIndex:-1, outOfOrderIndex:1,
    })
  }
  for (const i of [0,1,2,3,4,8,9]) {
    const malformed = core.pack(45,0,0,0xffff)
    malformed[i] = i < 8 ? 0 : 128
    assert.deepEqual(core.inspectTape(Buffer.concat([first,malformed,tail])), {
      count:1, missed:0, presses:1, malformedIndex:1, outOfOrderIndex:-1,
    })
  }
  assert.equal(core.inspectTape(new Uint8Array(3)).malformedIndex, 0)
})

test('the scratch page fits a full 4096-packet tape without disturbing codec state', () => {
  const tape = new Uint8Array(4096*12)
  for (let i=0; i<4096; i++) tape.set(core.pack(2*i+1, 0, 0, i%2 ? 0 : 65535), i*12)
  assert.deepEqual(core.inspectTape(tape), {
    count:4096, missed:4095, presses:32768, malformedIndex:-1, outOfOrderIndex:-1,
  })
  assert.throws(() => core.inspectTape(new Uint8Array(tape.length + 1)), RangeError)
  assert.throws(() => core.inspectTape(tape.buffer), TypeError)
  assert.deepEqual(core.unpack(core.pack(3,-1,1,8)), {seq:3,x:-1,y:1,buttons:8})
})

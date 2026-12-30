# BloodWire input v1

One binary message carries exactly one 12-byte input. The connection identifies the player and room. The packet contains movement and buttons only.

| Byte offset | Width | Encoding | Field |
| --- | --- | --- | --- |
| 0 | 2 | ASCII | BW |
| 2 | 1 | unsigned | version 1 |
| 3 | 1 | unsigned | message type 1 (input) |
| 4 | 4 | little-endian unsigned | sequence number 1–4294967295 |
| 8 | 1 | signed two's complement | X axis |
| 9 | 1 | signed two's complement | Y axis |
| 10 | 2 | little-endian unsigned | application-defined button bits |

Encode each finite axis in [−1,1] by multiplying by 127 and rounding to the nearest integer, with ties away from zero. Decode by dividing by 127. Reject −128, a zero sequence, invalid identification fields, or any length other than 12. For sequence 305419896, X −1, Y 0.5 and buttons 32769 the hex bytes are `42 57 01 01 78 56 34 12 81 40 01 80`.

## Using the core

Native Blood functions in [input.blood](input.blood) take caller-owned storage. `wirecore.encode(mut packet, input)` returns false on invalid input without writing. `wirecore.decode(packet)` returns an optional `wirecore.Input`. JavaScript's `makeCore(bytes)` exposes `pack(seq, x, y, buttons = 0)` returning a fresh Uint8Array or throwing RangeError. `unpack(bytes)` accepts Uint8Array and Node Buffer and returns a plain object or null.

| Blood | JavaScript | Behavior |
| --- | --- | --- |
| `ordered` | `ordered(last, seq)` | Accept forward progress of 1–4096 in one session. Start a new sequence before wraparound. |
| `active` | `active(ageTicks, maxTicks)` | The last input is usable through the inclusive deadline. Send keepalives while holding a control. |
| `replay_ticks` | `replayTicks(start, end, confirmed, target, limit)` | Count input ticks in [start, end) intersected with [confirmed, target) and the most recent limit ticks. The caller owns movement rules. |
| `observe_jitter` | `observeJitter(previousMs, elapsedMs, snapshotHz)` | Start at zero. For each arrival after the first, smooth the absolute difference from the expected interval with weight 1/16. |
| `buffer_ms` | `bufferMs(jitterMs, snapshotHz)` | Delay presentation by one snapshot interval plus twice the jitter. Cap at 250 ms unless a single interval is longer. |

Run `node tools/build.mjs --test` at the repository root for native tests and WebAssembly compilation, then `node --test tests/core.test.mjs` for packet compatibility and timing checks.

## Inspect a captured input stream

Concatenate v1 packets from one session in arrival order. The native Blood function `wirecore.inspect_tape(bytes)` reads a borrowed byte slice without heap allocation. The JavaScript wrapper uses a reusable WebAssembly scratch area and returns a fresh report.

```js
const tape = new Uint8Array(36)
tape.set(core.pack(9, 1, 0, 3), 0)
tape.set(core.pack(12, 0, 0, 2), 12)
tape.set(core.pack(13, 0, 0, 3), 24)
const report = core.inspectTape(tape)
// {count: 3, missed: 2, presses: 3, malformedIndex: -1, outOfOrderIndex: -1}
```

`count` covers the valid prefix. The first sequence establishes the baseline. Each jump contributes the number of skipped sequence numbers to `missed`, even for a gap larger than the live admission window. `presses` counts individual button bits that transition from off to on, starting with all buttons off.

The first malformed or truncated packet sets `malformedIndex`. A duplicate or decreasing sequence sets `outOfOrderIndex`. Both indices are zero-based and default to −1. Either error stops inspection before that record. Empty tapes are valid. Beyond 4096 packets (49152 bytes), Blood returns `.None` and JavaScript throws `RangeError`.

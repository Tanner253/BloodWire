// One instance per JS thread. A dedicated Wasm page holds two repr(C) bodies.
// Calls are synchronous and return JS objects, never references into Wasm.
export function makeCore(bytes) {
  const module = bytes instanceof WebAssembly.Module ? bytes : new WebAssembly.Module(bytes)
  const w = new WebAssembly.Instance(module).exports
  const ptr = w.memory.grow(1) * 65536
  const data = new Float64Array(w.memory.buffer, ptr, 10)
  // Two legacy 40-byte bodies, a 12-byte packet, then an aligned Input.
  const packet = new Uint8Array(w.memory.buffer, ptr + 80, 12)
  const input = new DataView(w.memory.buffer, ptr + 96, 24)
  // Reuse the same staging space on every call. The report and packet
  // scratch areas stay outside the tape so the methods can be interleaved.
  const report = new DataView(w.memory.buffer, ptr + 128, 20)
  const tape = new Uint8Array(w.memory.buffer, ptr + 256, 4096 * 12)
  // Ray and RayHit fit before the tape. The last 16 KiB hold 256 repr(C)
  // spheres, four float64 coordinates and a padded uint32 cover flag each.
  const ray = new Float64Array(w.memory.buffer, ptr + 160, 7)
  const hit = new DataView(w.memory.buffer, ptr + 216, 16)
  const spheres = new Float64Array(w.memory.buffer, tape.byteOffset + tape.byteLength, 256 * 5)
  const flags = new Uint32Array(w.memory.buffer, spheres.byteOffset, 256 * 10)
  const tick = n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff
  const validHz = n => Number.isFinite(n) && n > 0 && Number.isFinite(1000 / n)
  const ms = n => Number.isFinite(n) && n >= 0
  function write(p, i=0) {
    data[i] = p.x; data[i+1] = p.y; data[i+2] = p.vx || 0
    data[i+3] = p.vy || 0; data[i+4] = p.angle || 0
  }
  function read(p) {
    ;[p.x,p.y,p.vx,p.vy,p.angle] = data
    return p
  }
  return {
    accept: w.bw_accept, channel: w.bw_channel,
    submission(last, seq, sameRequest) {
      if (!tick(last) || !tick(seq)) return 0
      return w.bw_submission(last, seq, sameRequest === true ? 1 : 0)
    },
    ordered(last, seq) {
      return tick(last) && tick(seq) && !!w.bw_accept(last, seq)
    },
    active(ageTicks, maxTicks) {
      return tick(ageTicks) && tick(maxTicks) && !!w.bw_active(ageTicks, maxTicks)
    },
    replayTicks(start, end, confirmed, target, limit) {
      if (![start, end, confirmed, target, limit].every(tick)) return 0
      return w.bw_replay_ticks(start, end, confirmed, target, limit) >>> 0
    },
    observeJitter(previousMs, elapsedMs, snapshotHz) {
      if (!ms(previousMs) || !ms(elapsedMs) || !validHz(snapshotHz)) return 0
      return w.bw_jitter(previousMs, elapsedMs, snapshotHz)
    },
    bufferMs(jitterMs, snapshotHz) {
      if (!ms(jitterMs) || !validHz(snapshotHz)) return 0
      return w.bw_buffer_ms(jitterMs, snapshotHz)
    },
    castRay(origin, direction, maxDistance, bodies, skipIndex = bodies.length) {
      if (!Array.isArray(bodies) || bodies.length > 256 || !Number.isInteger(skipIndex) ||
          skipIndex < 0 || skipIndex > bodies.length) throw new RangeError('Invalid raycast bounds')
      ray.set([origin.x, origin.y, origin.z ?? 0, direction.x, direction.y, direction.z ?? 0, maxDistance])
      for (let i=0; i<bodies.length; i++) {
        const body = bodies[i]
        const j = 5*i
        spheres[j] = body.x
        spheres[j+1] = body.y
        spheres[j+2] = body.z ?? 0
        spheres[j+3] = body.radius
        flags[10*i+8] = body.blocker ? 1 : 0
      }
      if (!w.bw_raycast(ray.byteOffset, spheres.byteOffset, bodies.length, skipIndex, hit.byteOffset)) return null
      return {index:hit.getUint32(8,true), distance:hit.getFloat64(0,true)}
    },
    pack(seq, x, y, buttons = 0) {
      if (!tick(seq) || seq === 0 || !tick(buttons) || buttons > 65535 ||
          !Number.isFinite(x) || !Number.isFinite(y) ||
          !w.bw_pack(packet.byteOffset, packet.length, seq, x, y, buttons)) {
        throw new RangeError('Expected a positive uint32 sequence, axes in [-1, 1] and uint16 buttons')
      }
      return packet.slice()
    },
    unpack(bytes) {
      if (!(bytes instanceof Uint8Array) || bytes.length !== packet.length) return null
      packet.set(bytes)
      if (!w.bw_unpack(packet.byteOffset, packet.length, input.byteOffset)) return null
      return {
        seq: input.getUint32(16, true), x: input.getFloat64(0, true),
        y: input.getFloat64(8, true), buttons: input.getUint32(20, true),
      }
    },
    inspectTape(bytes) {
      if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected a Uint8Array of input packets')
      if (bytes.length > tape.length) throw new RangeError('Expected at most 4096 input packets')
      tape.set(bytes)
      if (!w.bw_inspect_tape(tape.byteOffset, bytes.length, report.byteOffset)) {
        throw new RangeError('Input tape exceeds the Blood core limit')
      }
      return {
        count: report.getUint32(0, true),
        missed: report.getUint32(4, true),
        presses: report.getUint32(8, true),
        malformedIndex: report.getInt32(12, true),
        outOfOrderIndex: report.getInt32(16, true),
      }
    },
    drive(p, x, y, age) { write(p); w.bw_drive(ptr,x,y,age); return read(p) },
    advance(p, x, y, ticks) { write(p); w.bw_advance(ptr,x,y,ticks); return read(p) },
    blend(a, b, f) { write(a); write(b,5); w.bw_blend(ptr,ptr+40,f); return read({...b}) },
    bot(p, t, speed) { write(p); w.bw_bot(ptr,t.x,t.y,speed); return read(p) },
    collects(p, t) { write(p); return Boolean(w.bw_collect(ptr,t.x,t.y)) }
  }
}

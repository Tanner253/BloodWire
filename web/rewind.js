import { makeCore } from './core.js'

const tickValue = n => Number.isSafeInteger(n) && n >= 0
const coordinate = n => Number.isFinite(n) && Math.abs(n) <= 1e9
const identity = id => typeof id === 'string' && id.length > 0 && id.length <= 128
const reject = reason => ({ok:false, reason})

// One instance per room. Only the server writes history and chooses the
// shooter identity, maximum range and policy limit. No live body is mutated.
export function createRewind(source, {
  maxRewindTicks = 12, maxBodies = 64, maxDistance = 1200,
} = {}) {
  if (!tickValue(maxRewindTicks) || maxRewindTicks > 24 ||
      !Number.isInteger(maxBodies) || maxBodies < 1 || maxBodies > 256 ||
      !coordinate(maxDistance) || maxDistance <= 0) {
    throw new RangeError('Expected 0–24 rewind ticks, 1–256 bodies and positive range up to 1e9')
  }
  const core = typeof source?.castRay === 'function' ? source : makeCore(source)
  const frames = new Array(maxRewindTicks + 1)
  const sessions = new Map()
  let now = null

  function record(tick, bodies) {
    if (!tickValue(tick) || (now !== null && tick <= now)) {
      throw new RangeError('Record strictly increasing nonnegative integer ticks')
    }
    if (!Array.isArray(bodies) || bodies.length > maxBodies) {
      throw new RangeError('Expected an array within the configured body limit')
    }

    // Validate and copy the complete frame before changing any room state.
    const saved = []
    const ids = new Set()
    for (const body of bodies) {
      const {id,x,y,z=0,radius,blocker=false} = body ?? {}
      if (!identity(id) || ids.has(id) || !coordinate(x) || !coordinate(y) || !coordinate(z) ||
          !coordinate(radius) || radius <= 0 || typeof blocker !== 'boolean') {
        throw new TypeError('Expected unique body IDs, finite positions and positive sphere radii')
      }
      ids.add(id)
      saved.push({id,x,y,z,radius,blocker})
    }
    for (const body of saved) {
      if (body.blocker) continue
      const session = sessions.get(body.id) ?? {seq:0,since:tick}
      // A returned body cannot fire from an earlier life.
      if (session.seen !== now) session.since = tick
      session.seen = tick
      sessions.set(body.id, session)
    }
    // Keep high-water marks through brief absences, bounded by the window.
    for (const [id,session] of sessions) {
      if (tick - session.seen > maxRewindTicks) sessions.delete(id)
    }
    frames[tick % frames.length] = {tick, bodies:saved}
    now = tick
  }

  function shoot(request) {
    const {shooter, seq, tick, dx, dy, dz=0, allowedAgeTicks=maxRewindTicks} = request ?? {}
    if (!identity(shooter) || !Number.isInteger(seq) || seq < 1 || seq > 0xffffffff ||
        !tickValue(tick) || !tickValue(allowedAgeTicks) || !Number.isFinite(dx) ||
        !Number.isFinite(dy) || !Number.isFinite(dz)) return reject('invalid')
    const scale = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz))
    if (!scale) return reject('invalid')
    if (now === null) return reject('missing')
    const ageTicks = now - tick
    if (ageTicks < 0) return reject('future')
    if (ageTicks > Math.min(allowedAgeTicks, maxRewindTicks)) return reject('stale')
    const frame = frames[tick % frames.length]
    if (frame?.tick !== tick) return reject('missing')
    const session = sessions.get(shooter)
    if (!session || session.seen !== now || tick < session.since) return reject('shooter')
    if (seq <= session.seq) return reject('replay')
    const index = frame.bodies.findIndex(body => body.id === shooter && !body.blocker)
    if (index < 0) return reject('shooter')
    const {x,y,z} = frame.bodies[index]
    const origin = {x,y,z}
    const direction = {x:dx/scale,y:dy/scale,z:dz/scale}
    const hit = core.castRay(origin, direction, maxDistance, frame.bodies, index)
    // Blocked shots and misses count as fired. Invalid requests never fire.
    session.seq = seq
    const body = hit && frame.bodies[hit.index]
    const distance = hit ? hit.distance : maxDistance
    const factor = distance / Math.hypot(direction.x, direction.y, direction.z)
    return {
      ok:true, kind:body ? (body.blocker ? 'blocked' : 'hit') : 'miss',
      id:body?.id ?? null, tick, ageTicks, distance, origin,
      point:{x:x+direction.x*factor, y:y+direction.y*factor, z:z+direction.z*factor},
    }
  }

  function clear() {
    frames.fill(undefined)
    sessions.clear()
    now = null
  }

  return {record, shoot, clear, get latestTick() { return now }}
}

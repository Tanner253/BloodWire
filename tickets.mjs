// The account service issues the bearer token. Only the TLS game host tracks
// admissions. Neither endpoint sends account identifiers to the simulation.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const code = /^[A-HJ-NP-Z2-9]{7}$/
const maxTTL = 300
const maxSpent = 4096
const hash = text => createHash('sha256').update(text).digest()
const sign = (secret, text) => createHmac('sha256', secret).update(text).digest('base64url')
function checkSecret(secret) {
  if (typeof secret !== 'string' || !/^[!-~]{32,256}$/.test(secret))
    throw Error('Use a separate random 32–256 character ASCII ticket key without spaces.')
}

// Call only in a trusted backend, after checking the user's session and room
// permission. The empty room is an explicit request for creation authority.
export function createTicketIssuer({secret} = {}) {
  checkSecret(secret)
  return function issue({userId, room, ttlSeconds = 60} = {}) {
    if (typeof userId !== 'string' || !userId.trim() || userId !== userId.trim() ||
        !userId.isWellFormed() || Buffer.byteLength(userId) > 256)
      throw Error('Provide a nonempty account ID up to 256 UTF-8 bytes.')
    if (typeof room !== 'string' || (room !== '' && !code.test(room)))
      throw Error('Specify a seven-character uppercase room code or an empty string to create.')
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > maxTTL)
      throw Error('Set ttlSeconds between 1 and 300.')
    const subject = sign(secret,'BloodWire account v1\0'+userId)
    const nonce = randomBytes(18).toString('base64url')
    const body = ['bw1',Date.now(),ttlSeconds,room,subject,nonce].join('.')
    return body+'.'+sign(secret,'BloodWire ticket v1\0'+body)
  }
}

const fits = token => typeof token === 'string' && token.length <= 180
const digest = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
const validNonce = value => typeof value === 'string' && /^[A-Za-z0-9_-]{24}$/.test(value)
function signed(secret, text, signature) {
  return digest(signature) && timingSafeEqual(Buffer.from(sign(secret,text)),Buffer.from(signature))
}
function verify(secret, token, room, boot, now) {
  if (!fits(token)) return
  const parts = token.split('.')
  if (parts.length !== 7 || parts[0] !== 'bw1' || parts[3] !== room ||
      !digest(parts[4]) || !validNonce(parts[5])) return
  const signature = parts.pop()
  if (!signed(secret,'BloodWire ticket v1\0'+parts.join('.'),signature)) return
  const issued = Number(parts[1]), ttl = Number(parts[2])
  const expires = issued + ttl*1000
  if (!Number.isSafeInteger(issued) || !Number.isInteger(ttl) || ttl < 1 || ttl > maxTTL ||
      issued < boot || issued > now + 2000 || expires <= now) return
  return {subject:parts[4], nonce:parts[5], expires}
}

// Internal, one per listener. A permit is committed synchronously only after
// successful seat allocation. Rejected full rooms do not burn a valid ticket.
export function createTicketGate({secret}) {
  checkSecret(secret)
  const occupied = new Set(), spent = new Map()
  let boot = Date.now(), highWater = boot, swept = boot
  let restored = false, opened = false
  const clock = () => highWater = Math.max(highWater,Date.now())
  const seatText = (subject,proof) => 'BloodWire reservation v1\0'+subject+'.'+proof
  const gateText = (time,entries) => 'BloodWire admissions v1\0'+JSON.stringify([time,entries])
  function sweep(now) {
    for (const [id,expires] of spent) if (expires <= now) spent.delete(id)
    swept = now
  }
  function permit(subject, proof, claims) {
    let held = !claims, released = false, saved
    if (held) occupied.add(subject)
    return {
      commit() {
        if (held) return
        if (released || occupied.has(subject) || spent.has(claims.nonce) || spent.size >= maxSpent)
          throw Error('Ticket reservation is no longer available.')
        spent.set(claims.nonce,claims.expires)
        occupied.add(subject)
        held = true
      },
      checkpoint() {
        if (!held) throw Error('Expected a committed ticket reservation.')
        if (!saved) {
          const text = proof.toString('base64url')
          saved = {subject,proof:text,seal:sign(secret,seatText(subject,text))}
        }
        return {...saved}
      },
      // The hub first checks the room, reservation deadline and resume token.
      // Expiry restricts admission. It does not end an existing session.
      resume(candidate) {
        return held && fits(candidate) && timingSafeEqual(proof,hash(candidate))
      },
      release() {
        if (held) occupied.delete(subject)
        held = false
        released = true
      },
    }
  }
  function check(auth, room) {
    opened = true
    const now = clock()
    const claims = verify(secret,auth,room,boot,now)
    if (!claims) return
    if (now >= swept+1000 || spent.size >= maxSpent) sweep(now)
    if (spent.size >= maxSpent || spent.has(claims.nonce) || occupied.has(claims.subject)) return
    return permit(claims.subject,hash(auth),claims)
  }
  check.checkpoint = () => {
    sweep(clock())
    const entries = [...spent]
    return {highWater,spent:entries,seal:sign(secret,gateText(highWater,entries))}
  }
  // Restore only during startup. A restart never reopens ordinary admission
  // for pre-boot tickets, even when the wall clock has moved backwards.
  check.restoreSpent = data => {
    const time = data?.highWater, entries = data?.spent
    if (opened || restored || !Number.isSafeInteger(time) || time < 0 ||
        !Array.isArray(entries) || entries.length > maxSpent || Object.keys(data).length !== 3)
      throw Error('Invalid ticket gate checkpoint.')
    const pending = new Map()
    for (const row of entries) {
      if (!Array.isArray(row) || row.length !== 2 || !validNonce(row[0]) || pending.has(row[0]) ||
          !Number.isSafeInteger(row[1]) || row[1] <= time || row[1] > time + maxTTL*1000 + 2000)
        throw Error('Invalid spent ticket checkpoint.')
      pending.set(row[0],row[1])
    }
    if (!signed(secret,gateText(time,entries),data.seal)) throw Error('Invalid ticket gate checkpoint.')
    boot = Math.max(boot,time)
    highWater = Math.max(highWater,boot)
    const now = clock()
    for (const [id,expires] of pending) if (expires > now) spent.set(id,expires)
    restored = true
  }
  check.restore = data => {
    const subject = data?.subject, proof = data?.proof
    if (opened || !restored || !digest(subject) || !digest(proof) || Object.keys(data).length !== 3 ||
        !signed(secret,seatText(subject,proof),data.seal) || occupied.has(subject))
      throw Error('Invalid ticket reservation checkpoint.')
    return permit(subject,Buffer.from(proof,'base64url'))
  }
  return check
}

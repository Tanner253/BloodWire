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
function verify(secret, token, room, boot, now) {
  if (!fits(token)) return
  const parts = token.split('.')
  if (parts.length !== 7 || parts[0] !== 'bw1' || parts[3] !== room) return
  const signature = parts.pop()
  if (!/^[A-Za-z0-9_-]{43}$/.test(signature)) return
  const expected = sign(secret,'BloodWire ticket v1\0'+parts.join('.'))
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) return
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
  const boot = Date.now(), occupied = new Set(), spent = new Map()
  let highWater = boot, swept = boot
  return function check(auth, room) {
    const now = highWater = Math.max(highWater, Date.now())
    const claims = verify(secret,auth,room,boot,now)
    if (!claims) return
    if (now >= swept+1000 || spent.size >= maxSpent) {
      for (const [id,expires] of spent) if (expires <= now) spent.delete(id)
      swept = now
    }
    const {subject, nonce, expires} = claims
    if (spent.size >= maxSpent || spent.has(nonce) || occupied.has(subject)) return
    const proof = hash(auth)
    return {
      commit() {
        spent.set(nonce,expires)
        occupied.add(subject)
      },
      // The hub first checks the room, reservation deadline and resume token.
      // Expiry restricts admission. It does not end an existing session.
      resume(candidate) {
        return fits(candidate) && timingSafeEqual(proof,hash(candidate))
      },
      release() { occupied.delete(subject) },
    }
  }
}

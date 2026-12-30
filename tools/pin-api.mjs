import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

export const pinDir = new URL(import.meta.url).searchParams.get('dir') || process.env.BLOODWIRE_PIN_DIR || fileURLToPath(new URL('../.pins/', import.meta.url))
const validNumber = /^[1-9]\d{0,8}$/
const maxBytes = 6 * 1024 * 1024

export async function numbers() {
  try {
    return (await readdir(pinDir)).filter(f => /^[1-9]\d{0,8}\.json$/.test(f))
      .map(f => Number(f.split('.')[0])).sort((a, b) => a - b)
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
}

export async function readPin(n) {
  if (!validNumber.test(n)) throw new Error('Expected a pin number')
  return JSON.parse(await readFile(join(pinDir, n + '.json'), 'utf8'))
}

export async function writePin(pin) {
  if (!validNumber.test(pin.n)) throw new Error('Expected a pin number')
  const tmp = join(pinDir, randomUUID() + '.tmp')
  await writeFile(tmp, JSON.stringify(pin, null, 2) + '\n', { flag: 'wx' })
  await rename(tmp, join(pinDir, pin.n + '.json'))
}

async function save(note, frame, png) {
  await mkdir(pinDir, { recursive: true })
  // Exclusive creation reserves this number even if two tabs submit together.
  let n = ((await numbers()).at(-1) ?? 0) + 1
  for (;;) {
    try {
      await writeFile(join(pinDir, n + '.png'), png, { flag: 'wx' })
      break
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
      n++
    }
  }
  await writePin({ n, created: new Date().toISOString(), note, frame })
  return n
}

function isLocal(req) {
  const peer = req.socket.remoteAddress
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer) &&
    /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/.test(req.headers.host)
}

function decodeImage(image) {
  const prefix = 'data:image/png;base64,'
  if (typeof image !== 'string' || !image.startsWith(prefix)) return
  const png = Buffer.from(image.slice(prefix.length), 'base64')
  if (png.length < 57 || png.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452' ||
      png.toString('hex', png.length - 8) !== '49454e44ae426082') return
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20)
  if (w && h && w <= 2048 && h <= 2048) return png
}

export async function handlePins(req, res) {
  const path = req.url.split('?')[0]
  if (path !== '/api/pins' && !path.startsWith('/api/pins/')) return false
  function reply(status, value) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
      'Cross-Origin-Resource-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff' })
    res.end(JSON.stringify(value))
    return true
  }
  if (!isLocal(req)) return reply(403, { error: 'Local requests only' })
  try {
    if (req.method === 'GET') {
      const n = path.slice('/api/pins/'.length)
      if (!validNumber.test(n)) return reply(404, { error: 'Pin not found' })
      return reply(200, await readPin(n))
    }
    if (path !== '/api/pins' || req.method !== 'POST') return reply(405, { error: 'Method not allowed' })
    const origin = (req.socket.encrypted ? 'https://' : 'http://') + req.headers.host
    if (req.headers.origin !== origin) return reply(403, { error: 'Same origin required' })
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
      return reply(415, { error: 'Expected JSON' })
    }
    const chunks = []
    let total = 0
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      total += chunk.length
      if (total > maxBytes) {
        req.resume()
        res.setHeader('Connection', 'close')
        return reply(413, { error: 'Picture too large' })
      }
      chunks.push(chunk)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const note = typeof body?.note === 'string' && body.note.trim()
    const frame = body?.frame
    if (!note || note.length > 600 || !Number.isSafeInteger(frame?.tick) ||
        !Array.isArray(frame.players) || !Array.isArray(frame.pickups) ||
        JSON.stringify(frame).length > 128 * 1024) {
      return reply(400, { error: 'Invalid note or frame' })
    }
    const png = decodeImage(body.image)
    if (!png) return reply(400, { error: 'Expected a PNG screenshot' })
    return reply(201, { n: await save(note, frame, png) })
  } catch (err) {
    if (err instanceof SyntaxError || err instanceof RangeError) return reply(400, { error: 'Invalid JSON' })
    if (err.code === 'ENOENT') return reply(404, { error: 'Pin not found' })
    return reply(500, { error: 'Pin storage error' })
  }
}

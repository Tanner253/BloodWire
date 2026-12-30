// Replays are bounded, line-delimited JSON. No game path, modules, URLs,
// account records, join envelopes or WebSocket objects are part of the format.


export const header = { format:'bloodwire-replay', version:1, hz:60 }
export const maxBytes = 64 * 1024 * 1024
export const maxRow = 512 * 1024
export const maxRows = 250_000

export function check(ok, reason) {
  if (!ok) throw new Error(reason)
}

// Refuse ambiguous state instead of quietly discarding it in JSON.stringify.
// Explicitly reject credential-shaped fields even inside arbitrary game data.
export function inspect(value, depth = 0) {
  check(depth <= 20, 'State exceeds 20 levels')
  if (value === null || typeof value === 'boolean') return
  if (typeof value === 'number') return check(Number.isFinite(value), 'Non-finite number')
  if (typeof value === 'string') return check(value.length <= 131072, 'String is too long')
  check(typeof value === 'object', 'Expected JSON data')
  if (Array.isArray(value)) {
    check(value.length <= 65536, 'Array is too long')
    for (const item of value) inspect(item, depth+1)
    return
  }
  const proto = Object.getPrototypeOf(value)
  check(proto === Object.prototype || proto === null, 'Expected plain JSON objects')
  for (const key of Object.keys(value)) {
    const field = key.toLowerCase().replace(/[^a-z0-9]/g, '')
    check(key.length <= 128 && !['__proto__','prototype','constructor'].includes(key), 'Disallowed field name')
    check(!/(token|secret|password|passwd|credential|cookie|authorization|privatekey|apikey|sessionid)/.test(field)
      && !['auth','session','headers','ws','socket'].includes(field), 'Credential or transport field refused')
    inspect(value[key], depth+1)
  }
}

export function plain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function fields(value, required, optional = []) {
  check(plain(value) && required.every(k => Object.hasOwn(value,k))
    && Object.keys(value).every(k => required.includes(k) || optional.includes(k)), 'Invalid record fields')
}

export function synchronous(value) {
  if (value && typeof value.then === 'function') {
    Promise.resolve(value).catch(() => {})
    throw new Error('Game hooks must run synchronously')
  }
  return value
}

export function parseRow(text, count) {
  try {
    const item = JSON.parse(text)
    inspect(item)
    return item
  } catch (error) {
    const reason = error instanceof SyntaxError || error instanceof TypeError ? 'Malformed JSON or UTF-8' : error.message
    throw new Error('Replay line ' + count + ' · ' + reason)
  }
}

export function *readRecords(lines) {
  let count = 0, started = false, finished = false
  for (const row of lines) {
    if (!started) {
      fields(row, ['format','version','hz'])
      check(Object.keys(header).every(k => row[k] === header[k]), 'Unsupported replay format or tick rate')
      started = true
    } else if (finished) {
      throw new Error('Unexpected data after replay footer')
    } else if (plain(row) && Object.hasOwn(row,'end')) {
      fields(row,['end'])
      check(row.end === count, 'Replay record count mismatch')
      finished = true
    } else {
      check(++count <= maxRows && plain(row), 'Invalid replay record')
      yield row
    }
  }
  check(finished, 'Incomplete replay. Stop the recorder cleanly before verifying.')
}

import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { check, parseRow, maxBytes, maxRow, maxRows } from './format.mjs'
import { verifyRows } from './browser.mjs'

export { formatReport } from './browser.mjs'
export { createRecorder } from './record.mjs'

// Bound the read even if the file grows while verification runs. Read
// raw bytes to keep a UTF-8 character or one JSON row spanning chunks intact.
function *lines(path) {
  const fd = openSync(path, 'r')
  try {
    const info = fstatSync(fd)
    check(info.isFile() && info.size <= maxBytes, 'Expected a regular replay file up to 64 MiB')
    const decoder = new TextDecoder('utf-8', {fatal:true})
    const buffer = Buffer.alloc(maxRow + 1)
    let count = 0, used = 0, total = 0
    for (;;) {
      const n = readSync(fd, buffer, used, buffer.length-used)
      if (!n) break
      total += n
      check(total <= maxBytes, 'Replay exceeds 64 MiB')
      used += n
      let start = 0
      for (;;) {
        const end = buffer.subarray(0,used).indexOf(10,start)
        if (end < 0) break
        check(++count <= maxRows+2 && end-start <= maxRow, 'Replay record limit exceeded')
        yield parseRow(decoder.decode(buffer.subarray(start,end)),count)
        start = end+1
      }
      buffer.copyWithin(0,start,used)
      used -= start
      check(used <= maxRow, 'Replay row exceeds 512 KiB')
    }
    check(!used, 'Incomplete replay row')
  } finally { closeSync(fd) }
}

export function verifyReplay(path, game, options) {
  return verifyRows(lines(path),game,options)
}

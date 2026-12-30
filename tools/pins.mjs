import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const base = fileURLToPath(new URL('../template/.pins/',import.meta.url))
const kit = existsSync(base) && !process.env.BLOODWIRE_PIN_DIR
if (kit) process.env.BLOODWIRE_PIN_DIR = base
const { numbers, pinDir, readPin, writePin } = await import('./pin-api.mjs')

const [action, number, ...detail] = process.argv.slice(2)
const usage = 'node tools/pins.mjs [all | look <n> | done <n> <what changed>]'
const show = pin => {
  const address = new URL('/', process.env.BLOODWIRE_URL || (kit?'http://127.0.0.1:8791/':'http://127.0.0.1:8787/'))
  address.searchParams.set('pin', pin.n)
  console.log('#' + pin.n, pin.created, 'tick', pin.frame.tick, pin.note)
  console.log('  Picture', join(pinDir, pin.n + '.png'))
  console.log('  Replay ', address.href)
  if (pin.done) console.log('  Closed ', pin.done.at, pin.done.what)
}

try {
  if (!action || action === 'all') {
    let count = 0
    for (const n of await numbers()) {
      const pin = await readPin(n)
      if (pin.done && !action) continue
      show(pin)
      count++
    }
    if (!count) console.log(action ? 'No pins yet.' : 'No open pins.')
  } else if (action === 'look') {
    show(await readPin(number))
  } else if (action === 'done' && detail.join(' ').trim()) {
    const pin = await readPin(number)
    pin.done = { at: new Date().toISOString(), what: detail.join(' ').trim() }
    await writePin(pin)
    show(pin)
  } else throw new Error(usage)
} catch (err) {
  console.error(err.code === 'ENOENT' ? 'Pin not found' : err.message)
  process.exitCode = 1
}

import {fileURLToPath} from 'node:url'
process.env.BLOODWIRE_PIN_DIR = fileURLToPath(new URL('../.pins',import.meta.url))
process.env.BLOODWIRE_URL ||= 'http://127.0.0.1:8791/'
await import('../../../tools/pins.mjs')

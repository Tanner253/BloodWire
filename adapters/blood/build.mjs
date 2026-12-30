import { blood } from '../../tools/build.mjs'
import { copyFileSync, mkdirSync } from 'node:fs'

// Blood 0.0.28 requires every workspace member below its workspace root.
// Mirror the canonical package here so the pilot uses the same codec as Wasm.
const core = new URL('./.cache/wirecore/', import.meta.url)
mkdirSync(core, {recursive:true})
for (const name of ['package.blood','input.blood','main.blood','rewind.blood']) {
  copyFileSync(new URL('../../wirecore/' + name, import.meta.url), new URL(name, core))
}

const cwd = 'adapters/blood'
blood(['pkg', 'fetch'], cwd)
blood(['check'], cwd)
blood(['lint'], cwd)
blood(['test', '--engine', 'native'], cwd)
blood(['build', 'pilot.main', '-o', process.platform === 'win32' ? 'bloodwire.exe' : 'bloodwire'], cwd)

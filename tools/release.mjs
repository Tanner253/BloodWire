// Build both distributions from explicit files. A developer's checkout may
// contain extra captures, editor databases, game projects and TLS material.
import { execFileSync } from 'node:child_process'
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { deepStrictEqual } from 'node:assert/strict'

const root = resolve(import.meta.dirname, '..')
const destination = resolve(process.argv[2] || join(root, 'dist'))
const cache = join(root, '.cache')
mkdirSync(cache, { recursive:true })
if (lstatSync(cache).isSymbolicLink()) throw Error('Release cache must be a local directory')
const scratch = mkdtempSync(join(cache, 'release-'))
const sdk = join(scratch, 'package')
const kit = join(scratch, 'BloodWire')
const runtime = join(scratch, 'runtime')
const npm = process.env.npm_execpath || (process.platform === 'win32'
  ? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js') : null)
const run = (cwd, args) => execFileSync(npm ? process.execPath : 'npm', npm ? [npm,...args] : args, {
  cwd, encoding:'utf8', windowsHide:true,
  env:{...process.env, npm_config_update_notifier:'false', npm_config_logs_dir:join(scratch,'logs')},
})

const shared = [
  'LICENSE', 'legal/Blood-LICENSE.txt', 'legal/Blood-third-party.md', 'legal/Unicode-LICENSE.txt',
  'cli.mjs', 'game.mjs', 'game.d.mts', 'hub.mjs', 'restart.mjs', 'recovery-store.mjs', 'dev.mjs', 'host.mjs', 'tickets.mjs', 'tickets.d.mts',
  'web/client.js', 'web/client.d.ts', 'web/wire.js', 'web/presence.js', 'web/presence.d.ts',
  'web/core.js', 'web/pins.js', 'web/wirecore.wasm', 'web/rewind.js', 'web/rewind.d.ts',
  'tools/restart-project.mjs', 'tools/restart-check.mjs', 'tools/restart-host.mjs', 'tools/input-size.mjs', 'tools/bench.mjs', 'tools/doctor.mjs', 'tools/playtest.mjs', 'tools/sweep.mjs', 'tools/soak.mjs',
  'tools/presence.mjs', 'tools/pin-api.mjs', 'tools/pins.mjs',
  'template/README.md', 'template/game.mjs', 'template/playtest.mjs',
  'template/public/index.html', 'template/public/style.css', 'template/public/art.js',
  'template/public/main.js', 'template/public/move.js',
  'examples/web.ts', 'examples/coins/game.mjs', 'examples/coins/playtest.mjs',
  'examples/coins/buggy/game.mjs', 'examples/coins/buggy/playtest.mjs',
  ...['game.mjs','playtest.mjs','public/forge.js','public/forge.css','public/index.html','tools/pins.mjs']
    .map(name=>'examples/forge/'+name),
  'examples/range/game.mjs',
  ...['draw.js','index.html','range.css','range.js','ridge.png','rules.js']
    .map(name => 'examples/range/public/' + name),
  'replay/README.md', 'replay/index.mjs', 'replay/record.mjs', 'replay/format.mjs',
  'replay/browser.mjs', 'replay/demo.mjs', 'replay/spark-rush.bwr',
  'SUBMIT.md', 'RESTART-PROJECT.md', 'RESTART.md', 'BENCH.md', 'DOCTOR.md', 'INTEGRATION.md', 'REWIND.md', 'SWEEP.md', 'SOAK.md', 'TICKETS.md',
  'wirecore/PROTOCOL.md', 'deployment/README.md',
  // Keep the protocol and rewind guides' links to the canonical Blood code usable offline.
  'wirecore/package.blood', 'wirecore/main.blood', 'wirecore/input.blood', 'wirecore/rewind.blood',
]
const kitOnly = [
  'Play BloodWire.cmd', 'DEVKIT.md', 'BUILD.md', 'VERIFY.md', 'verification/match.json', 'verification/soak.json',
  'package-lock.json', 'arena.mjs',
  'deployment/Dockerfile', 'deployment/Dockerfile.dockerignore', 'deployment/compose.yaml', 'deployment/recovery.yaml',
  'deployment/health.mjs',
  'tools/release.mjs', 'tools/forge-check.mjs', 'tools/receipt-crash.mjs', 'tools/accessibility.mjs', 'tools/build.mjs', 'tools/host-check.mjs', 'tools/kit-check.mjs',
  'tools/interop.mjs', 'tools/unity-playmode.mjs', 'tools/range-check.mjs', 'tools/lifecycle.mjs',
  'wirecore/input_tests.blood', 'wirecore/rewind_tests.blood',
  ...['submit','submit-client','restart-project','game-recovery','recovery-store','restart','host-restart','bench','core','doctor','drain','game','host','soak','network','playtest','presence','range','range-network',
    'reliability','replay','rewind','shared','sweep','tickets']
    .map(name => 'tests/' + name + '.test.mjs'),
  ...['README.md','workspace.blood','package.lock','build.mjs','smoke.mjs','client/package.blood',
    'client/client.blood','client/client_tests.blood','sample/main.blood','sample/package.blood']
    .map(name => 'adapters/blood/' + name),
  ...['README.md','project.godot','presence-check.mjs','BloodWire.gd','BloodWirePresence.gd','Main.gd','Main.tscn','Pins.gd','spark-rush.png']
    .map(name => 'adapters/godot/' + name),
  ...['README.md','README.md.meta','package.json','package.json.meta','Runtime.meta',
    'Runtime/BloodWire.Client.asmdef','Runtime/BloodWire.Client.asmdef.meta',
    'Runtime/BloodWirePresence.cs','Runtime/BloodWirePresence.cs.meta',
    'Runtime/WireClient.cs','Runtime/WireClient.cs.meta','Samples~/Arena/ArenaPin.cs',
    'Samples~/Arena/BloodWireArena.cs','Smoke~/Smoke.cs','Smoke~/build.ps1']
    .map(name => 'adapters/unity/' + name),
]
const pilot = 'adapters/blood/bloodwire.exe'
const scripts = ['start','dev','test','build','bench','playtest','presence','range','sweep','soak','test:lifecycle','release',
  'test:playtest','test:presence','test:range','test:types','test:devkit','test:interop',
  'test:playmode','test:forge','test:host-browser']
const wsFiles = [
  'LICENSE', 'README.md', 'package.json', 'browser.js', 'index.js', 'wrapper.mjs',
  ...['buffer-util','constants','event-target','extension','limiter','permessage-deflate',
    'receiver','sender','stream','subprotocol','validation','websocket-server','websocket']
    .map(name => 'lib/' + name + '.js'),
]

// Check every component, including symlinked parent directories and junctions.
function source(base, name) {
  let path = base
  for (const part of name.split('/')) {
    path = join(path, part)
    if (lstatSync(path).isSymbolicLink()) throw Error('Refusing linked release input: ' + name)
  }
  if (!lstatSync(path).isFile()) throw Error('Expected a file: ' + name)
  return path
}
function copy(into, name, as = name, base = root) {
  const file = source(base,name)
  const target = join(into,as)
  mkdirSync(dirname(target),{recursive:true})
  copyFileSync(file,target)
}
function json(into, value) {
  writeFileSync(join(into,'package.json'), JSON.stringify(value,null,2)+'\n')
}
function checkCapture(name) {
  const text = readFileSync(source(root,name),'utf8').trim()
  const lines = name.endsWith('.bwr') ? text.split(/\r?\n/) : [text]
  for (const line of lines) JSON.parse(line, (key, value) => {
    if (/^(?:token|auth|authorization|cookie|secret|password|session|private_key)$/i.test(key)) {
      throw Error('Unexpected private field in release capture: ' + name)
    }
    return value
  })
}
function checkPilot() {
  const bytes = readFileSync(source(root,pilot))
  if (bytes.toString('ascii',0,2) !== 'MZ') throw Error('Expected a Windows Blood binary')
  const paths = /[A-Za-z]:[\\/]+Users[\\/]|\/(?:Users|home)\//i
  for (const text of [bytes.toString('latin1'),bytes.toString('utf16le'),bytes.subarray(1).toString('utf16le')]) {
    if (paths.test(text)) throw Error('Rebuild the native adapter without local user paths')
  }
}

try {
  const manifest = JSON.parse(readFileSync(source(root,'package.json'),'utf8'))
  const lock = JSON.parse(readFileSync(source(root,'package-lock.json'),'utf8'))
  const { name, version, description, license, repository, homepage, type, engines, bin,
    exports, dependencies, devDependencies } = manifest
  if (name !== 'bloodwire' || !/^\d+\.\d+\.\d+$/.test(version) || lock.version !== version ||
      lock.name !== name || lock.packages[''].version !== version) throw Error('Check package name and version')
  deepStrictEqual(Object.keys(dependencies), ['ws'])
  deepStrictEqual(lock.packages[''].dependencies, dependencies)
  deepStrictEqual(lock.packages[''].devDependencies, devDependencies)
  for (const [path,pkg] of Object.entries(lock.packages)) {
    if (path && (!/^https:\/\/registry\.npmjs\.org\/[^?#]+\.tgz$/.test(pkg.resolved) ||
        !pkg.integrity?.startsWith('sha512-'))) throw Error('Expected pinned public dependencies')
  }
  checkCapture('verification/match.json')
  checkCapture('verification/soak.json')
  checkCapture('replay/spark-rush.bwr')
  for (const file of shared) {
    copy(sdk,file)
    copy(kit,file)
  }
  for (const file of kitOnly) copy(kit,file)
  copy(sdk,'INTEGRATION.md','README.md')
  copy(kit,'DEVKIT.md','README.md')
  if (existsSync(join(root,pilot))) {
    checkPilot()
    copy(kit,pilot)
  }

  const common = { name, version, private:true, type, description, license, repository, homepage,
    engines, exports, bin, dependencies }
  const commands = Object.fromEntries(scripts.filter(key => manifest.scripts[key])
    .map(key => [key,manifest.scripts[key]]))
  json(sdk,common)
  json(kit,{...common,scripts:commands,devDependencies})

  const [packed] = JSON.parse(run(sdk,['pack','--ignore-scripts','--json','--pack-destination',scratch]))
  if (packed.filename !== 'bloodwire-' + version + '.tgz') throw Error('Unexpected SDK filename')
  deepStrictEqual(packed.files.map(file => file.path.replaceAll('\\','/')).sort(),
    [...shared, 'README.md', 'package.json'].sort())
  copy(kit,packed.filename,packed.filename,scratch)

  // Fetch only the locked, integrity-checked runtime for offline Windows launch.
  // Never bundle the developer's node_modules directory or npm configuration.
  mkdirSync(runtime)
  copy(runtime,'package-lock.json')
  json(runtime,{...common,devDependencies})
  run(runtime,['ci','--omit=dev','--ignore-scripts','--no-fund','--no-audit','--prefer-offline'])
  for (const file of wsFiles) {
    const relative = 'node_modules/ws/' + file
    copy(kit,relative,relative,runtime)
  }

  const zip = join(scratch,'BloodWire-DevKit.zip')
  if (process.platform === 'win32') {
    execFileSync(join(process.env.SystemRoot,'System32/tar.exe'),['-a','-cf',zip,'BloodWire'],
      {cwd:scratch,windowsHide:true})
  } else {
    execFileSync('zip',['-qr',zip,'BloodWire'],{cwd:scratch})
  }
  mkdirSync(destination,{recursive:true})
  for (const file of [zip,join(scratch,packed.filename)]) {
    const output = join(destination,basename(file))
    if (existsSync(output) && lstatSync(output).isSymbolicLink()) throw Error('Linked output path')
    copyFileSync(file,output)
    console.log(output)
  }
} finally {
  if (dirname(realpathSync(scratch)) === realpathSync(cache) && basename(scratch).startsWith('release-')) {
    rmSync(scratch,{recursive:true,force:true,maxRetries:3})
  }
}

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const local = join(root, '.toolchain')
const windows = process.platform === 'win32'
const bin = join(local, 'bin')
const bundled = join(bin, windows ? 'blood.exe' : 'blood')
export const bloodExe = process.env.BLOOD || (existsSync(bundled) ? bundled : 'blood')

function newest(parent, suffix, file) {
  if (!existsSync(parent)) return
  return readdirSync(parent)
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .map(version => join(parent, version, suffix))
    .find(dir => existsSync(join(dir, file)))
}

// Use installed tools or the private toolchain without changing the shell.
export function bloodEnv() {
  const env = { ...process.env }
  if (!windows) return env

  const tools = process.env.PATH.split(delimiter)
  const llvm = env.BLOOD_CC ? dirname(env.BLOOD_CC)
    : tools.find(dir => existsSync(join(dir, 'clang.exe')) && existsSync(join(dir, 'wasm-ld.exe')))
      || newest(join(env.ProgramFiles, 'Unity/Hub/Editor'),
        'Editor/Data/PlaybackEngines/WebGLSupport/BuildTools/Emscripten/llvm', 'wasm-ld.exe')
  if (llvm) {
    env.BLOOD_CC ||= join(llvm, 'clang.exe')
    env.BLOOD_WASM_LD ||= join(llvm, 'wasm-ld.exe')
  }
  const key = Object.keys(env).find(k => k.toUpperCase() === 'PATH') || 'PATH'
  env[key] = [bin, llvm, ...tools].filter(Boolean).join(delimiter)

  const sdk = join(local, 'winsdk')
  if (existsSync(sdk)) {
    const finder = join(env['ProgramFiles(x86)'], 'Microsoft Visual Studio/Installer/vswhere.exe')
    const vs = spawnSync(finder, ['-latest', '-products', '*', '-requires',
      'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'],
      { encoding: 'utf8', windowsHide: true }).stdout?.trim()
    const crt = vs && newest(join(vs, 'VC/Tools/MSVC'), 'lib/x64', 'libcmt.lib')
    env.LIB = [env.LIB, sdk, crt].filter(Boolean).join(delimiter)
  }
  return env
}

const env = bloodEnv()
export function blood(args, cwd = 'wirecore') {
  console.log('> blood', ...args)
  const result = spawnSync(bloodExe, args, {
    cwd: resolve(root, cwd), env, stdio: 'inherit', windowsHide: true,
  })
  if (result.error?.code === 'ENOENT') throw Error('Blood compiler missing. See BUILD.md.')
  if (result.error) throw result.error
  if (result.status !== 0) throw Error(`blood ${args[0]} failed (${result.signal || result.status})`)
}

if (resolve(process.argv[1] || '') === import.meta.filename) {
  blood(['check'])
  blood(['lint'])
  blood(['test', '--engine', process.argv.includes('--test') ? 'native' : 'vm'])
  blood(['build', '--target', 'wasm32', '--emit', 'cdylib', '--opt', '2', '-o', '../web/wirecore.wasm'])
}

// Build the release allowlist, then check the files a developer receives.
// No global package installation, registry publication or running install scripts.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtemp,mkdir,readFile,rm,stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename,dirname,join,resolve} from 'node:path'

const root=resolve(import.meta.dirname,'..')
const npm=process.env.npm_execpath || (process.platform==='win32'
  ? join(dirname(process.execPath),'node_modules/npm/bin/npm-cli.js') : null)
const parent=resolve(tmpdir())
const scratch=await mkdtemp(join(parent,'bloodwire-check-'))
const {version}=JSON.parse(await readFile(join(root,'package.json'),'utf8'))
const run=(cwd,exe,...args)=>execFileSync(exe,args,{
  cwd,timeout:60000,encoding:'utf8',windowsHide:true,
  env:{...process.env,npm_config_update_notifier:'false'}
})
const node=(cwd,...args)=>run(cwd,process.execPath,...args)

function verify(where,cli,...args){
  const report=JSON.parse(node(where,cli,'doctor',...args,'--json'))
  assert.equal(report.version,version)
  assert.equal(report.ok,true)
  for(const id of ['core','players','reconnect',...(args.length?['project']:[])])
    assert.equal(report.checks.find(c=>c.id===id)?.status,'pass',id)
  assert.ok(report.checks.every(c=>c.status==='pass'))
}
try{
  node(root,'tools/release.mjs',scratch)
  const kit=join(scratch,'BloodWire')
  if(process.platform==='win32')run(scratch,'tar.exe','-xf','BloodWire-DevKit.zip')
  else run(scratch,'unzip','-q','BloodWire-DevKit.zip')
  const file='bloodwire-'+version+'.tgz'
  assert.ok((await readFile(join(kit,file))).equals(await readFile(join(scratch,file))))
  verify(kit,'cli.mjs','template')
  assert.equal((await stat(join(kit,'DOCTOR.md'))).isFile(),true)
  console.log('PASS · extracted DevKit, bundled ws and two-client recovery')
  const project=join(scratch,'first game')
  await mkdir(project)
  const args=['install','--ignore-scripts','--no-audit','--no-fund','--prefer-offline',join(scratch,file)]
  if(npm)node(project,npm,...args)
  else run(project,'npm',...args)
  const cli=join(project,'node_modules','bloodwire','cli.mjs')
  const shim=join(project,'node_modules','.bin',process.platform==='win32'?'bloodwire.cmd':'bloodwire')
  await stat(shim)
  verify(project,cli)
  node(project,cli,'restart-test')
  node(project,cli,'init','my-game')
  verify(project,cli,'my-game')
  node(project,cli,'playtest','my-game')
  const result=JSON.parse(node(project,cli,'restart-test','my-game','--json'))
  assert.ok(result.ok && result.phases.after.values.score===1)
  node(project,cli,'restart-test',join(project,'node_modules/bloodwire/examples/forge'),'--graceful')
  console.log('PASS · clean npm install, doctor, init and generated game playtest')
}finally{
  if(dirname(scratch)===parent && basename(scratch).startsWith('bloodwire-check-'))
    await rm(scratch,{recursive:true,force:true,maxRetries:3})
}

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import {join,resolve,dirname} from 'node:path'
const root=resolve(import.meta.dirname,'..')
const assets={
  'socket/sample/custom_tests.blood':'../../socket/fragment-example.txt',
  'examples/forge/game.mjs':'../../forge/rules.js',
  'verification/sweep.json':'../../sweep.json',
  'verification/soak.json':'../../soak.json',
  ...Object.fromEntries(['draw.js','range.js','range.css','ridge.png','rules.js'].map(name=>['examples/range/public/'+name,'../../range/'+name])),
  'web/rewind.js':'../../range/rewind.js',
  'verification/bug.json':'bug.json','verification/fixed.json':'fixed.json',
  'replay/browser.mjs':'browser.js', 'replay/format.mjs':'format.js',
  'replay/spark-rush.bwr':'spark-rush.bwr','template/game.mjs':'game.js',
  'template/public/move.js':'public/move.js','template/public/art.js':'public/art.js',
  'web/core.js':'core.js','web/wirecore.wasm':'wirecore.wasm','verification/match.json':'match.json'
}
for(const [src,name] of [...Object.entries(assets),['web/core.js','../../range/core.js'],['web/wirecore.wasm','../../range/wirecore.wasm']]){
  const dest=join(root,'site/lab/engine',name)
  await mkdir(dirname(dest),{recursive:true})
  const raw=await readFile(join(root,src))
  const data=src==='replay/browser.mjs'?Buffer.from(raw.toString().replaceAll('./format.mjs','./format.js')):raw
  if(process.argv.includes('--check')){
    if(!(await readFile(dest)).equals(data))throw Error('Refresh site assets: '+src)
  } else await writeFile(dest,data)
}

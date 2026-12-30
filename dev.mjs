import {createServer} from 'node:http'
import {networkInterfaces} from 'node:os'
import {copyFile, lstat, mkdir, readdir, readFile, realpath, writeFile} from 'node:fs/promises'
import {extname, isAbsolute, join, relative, resolve, sep} from 'node:path'
import {pathToFileURL} from 'node:url'
import {attachGame} from './game.mjs'

const root = import.meta.dirname
const web = new Set(['client.js','core.js','wire.js','pins.js','wirecore.wasm'])
const mime = {html:'text/html', css:'text/css', js:'text/javascript', mjs:'text/javascript',
  json:'application/json', wasm:'application/wasm', png:'image/png', webp:'image/webp',
  jpg:'image/jpeg',jpeg:'image/jpeg',svg:'image/svg+xml',ogg:'audio/ogg',mp3:'audio/mpeg',
  wav:'audio/wav',woff2:'font/woff2',glb:'model/gltf-binary',gltf:'model/gltf+json'}

export async function init(dir) {
  dir = resolve(dir)
  await mkdir(dir,{recursive:true})
  if ((await readdir(dir)).length) throw Error('Choose an empty project directory. No files were changed.')
  const starter=join(root,'template')
  if (!(await lstat(starter)).isDirectory() || !(await lstat(join(starter,'public'))).isDirectory())
    throw Error('Invalid starter folder')
  await mkdir(join(dir,'public'))
  for (const file of ['game.mjs','playtest.mjs','README.md','public/art.js','public/index.html',
    'public/main.js','public/move.js','public/style.css']) {
    const src=join(starter,file)
    if (!(await lstat(src)).isFile()) throw Error('Invalid starter file '+file)
    await copyFile(src,join(dir,file))
  }
  await mkdir(join(dir,'tools'),{recursive:true})
  for(const file of ['pins.mjs','pin-api.mjs']){
    const source = await readFile(join(root,'tools',file),'utf8')
    await writeFile(join(dir,'tools',file),source.replace('127.0.0.1:8787','127.0.0.1:8791'))
  }
  await writeFile(join(dir,'package.json'),JSON.stringify({type:'module',private:true},null,2)+'\n')
  await writeFile(join(dir,'.gitignore'),'node_modules/\n.pins/\n.env\n.env.*\n*.bwr\n*.pem\n*.p12\n*.key\n*.pfx\n*.crt\n')
}

export async function startGame({folder='.', port=8791, lan=false, dev=true,record}={}) {
  const base = resolve(folder)
  const publicDir = await realpath(join(base,'public')).catch(()=>{throw Error('Cannot find public/ in '+base+'  Run bloodwire init first.')})
  const {default:definition} = await import(pathToFileURL(join(base,'game.mjs')))
  const pins = new URL('./tools/pin-api.mjs',import.meta.url)
  pins.searchParams.set('dir',join(base,'.pins'))
  const {handlePins} = await import(pins)
  const addresses = lan ? Object.values(networkInterfaces()).flat().filter(i=>!i.internal && i.family==='IPv4' &&
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address)).map(i=>i.address) : []
  const hosts = new Set(['127.0.0.1','localhost',...addresses])
  const allowed = req=>hosts.has(req.headers.host?.split(':')[0]) &&
    (!req.headers.origin||req.headers.origin==='http://'+req.headers.host)
  const server = createServer(async(req,res)=>{
    function finish(code) {res.writeHead(code);res.end()}
    try {
      if(!allowed(req)) return finish(403)
      res.setHeader('Cache-Control','no-store')
      res.setHeader('X-Content-Type-Options','nosniff')
      res.setHeader('Referrer-Policy','no-referrer')
      res.setHeader('Cross-Origin-Resource-Policy','same-origin')
      if(dev && await handlePins(req,res))return
      if(!['GET','HEAD'].includes(req.method))return finish(405)
      const url = new URL(req.url,'http://localhost')
      const name = decodeURIComponent(url.pathname.slice(1)) || 'index.html'
      if(name==='health'){
        res.writeHead(200,{'Content-Type':'application/json'})
        return res.end(JSON.stringify({app:'BloodWire Kit',lan,dev}))
      }
      if(!name.split('/').every(s=>s && !s.startsWith('.') && !/[\\:\0]/.test(s)))return finish(404)
      let path
      if(name.startsWith('bloodwire/')){
        const asset = name.slice(10)
        if(!web.has(asset))return finish(404)
        path = join(root,'web',asset)
      } else {
        path = await realpath(join(publicDir,name))
        const rel = relative(publicDir,path)
        if (rel==='..' || rel.startsWith('..'+sep) || isAbsolute(rel)) return finish(404)
      }
      const body = await readFile(path)
      const type = mime[extname(path).toLowerCase().slice(1)]
      res.writeHead(200,{'Content-Type':typeof type==='string'?type:'application/octet-stream','Content-Length':body.length})
      res.end(body)
    } catch(e) {
      if(!res.headersSent) finish(e instanceof URIError?400:['ENOENT','EISDIR','ENOTDIR'].includes(e.code)?404:500)
      else res.end()
    }
  })
  let recorder,hub
  if (record!==undefined) {
    if (!dev) throw Error('Recording is restricted to development.')
    const out = resolve(record)
    const parent = await realpath(resolve(out,'..'))
    const rel = relative(publicDir,parent)
    if (rel!=='..' && !rel.startsWith('..'+sep) && !isAbsolute(rel)) throw Error('Keep recordings outside the public directory.')
    const {createRecorder} = await import('./replay/index.mjs')
    recorder = createRecorder(out)
  }
  try {
    hub = attachGame(server,definition,{allowOrigin:allowed,allowTools:dev,record:recorder?.record,joinInfo:()=>({inviteHosts:addresses})})
    await new Promise((ok,fail)=>{
      server.once('error',fail)
      server.listen(port,lan?'0.0.0.0':'127.0.0.1',ok)
    })
  } catch(error){await hub?.close();recorder?.close();throw error}
  let closed
  async function shutdown() {
    server.close()
    server.closeAllConnections()
    try { await hub.close() } finally { recorder?.close() }
  }
  return {url:'http://127.0.0.1:'+server.address().port,hub,addresses,close:()=>closed??=shutdown()}
}

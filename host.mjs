import {createHash, timingSafeEqual, X509Certificate} from 'node:crypto'
import {createServer} from 'node:https'
import {isIP} from 'node:net'
import {lstat, readFile, readdir, realpath} from 'node:fs/promises'
import {dirname, extname, isAbsolute, join, relative, resolve, sep} from 'node:path'
import {pathToFileURL} from 'node:url'
import {parseArgs} from 'node:util'
import {attachGame} from './game.mjs'
import {createPresenceHub} from './hub.mjs'
import {createTicketGate} from './tickets.mjs'

const help = `bloodwire host <game> --cert cert.pem --key key.pem [--public]
  --presence          Replace <game> with --presence for a private transform relay.\n  --bind <IP>         Default 127.0.0.1. Other interfaces require --origin.
  --port <number>     Default 9443
  --origin <https>    Exact site origin, e.g. https://play.example.org:9443
  --public            Serve public/ and the browser SDK. These assets are public.
  --max-clients <n>   Default 32 (1–256)
  --max-rooms <n>     Default 8 (1–64)
  --recovery-dir <path>  Private writable disk location for encrypted match recovery.
  --game-version <id>    Required with --recovery-dir. Keep stable across compatible releases.
  --rejoin-ms <n>        Time to reclaim previously active seats (1000–120000, default 30000).
  --drain-ms <n>      On SIGTERM or Ctrl+C, keep matches up to n ms (default 0, max 3600000).
                      Only reserved seats may reconnect. A second signal closes immediately.
Set BLOODWIRE_TICKET_KEY_FILE for per-account admission or BLOODWIRE_JOIN_KEY_FILE
for shared access. Recovery requires a separate BLOODWIRE_RECOVERY_KEY_FILE.
Direct environment values without _FILE also work. See TICKETS.md.`

const sdk = ['client.js','wire.js','core.js','wirecore.wasm','pins.js']
const types = {
  '.js':'text/javascript', '.mjs':'text/javascript', '.css':'text/css', '.html':'text/html',
  '.wasm':'application/wasm', '.json':'application/json', '.svg':'image/svg+xml',
  '.webp':'image/webp', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg',
  '.ico':'image/x-icon', '.woff2':'font/woff2', '.wav':'audio/wav', '.ogg':'audio/ogg',
  '.mp3':'audio/mpeg', '.glb':'model/gltf-binary', '.gltf':'model/gltf+json',
}

// Preload reviewed public paths once. Requests never become filesystem paths.
async function publicFiles(base, protectedPaths) {
  const assets = new Map()
  for (const file of protectedPaths) {
    const rel = relative(join(base,'public'),file)
    if (rel !== '..' && !rel.startsWith('..'+sep) && !isAbsolute(rel))
      throw Error('Store TLS and authentication files outside the public directory.')
  }
  let total = 0
  async function add(route, file) {
    const mime = types[extname(file).toLowerCase()]
    if (!mime) return
    const stat = await lstat(file)
    if (!stat.isFile() || stat.nlink !== 1 || protectedPaths.has(await realpath(file)))
      throw Error('Public assets must be ordinary files separate from credentials.')
    total += stat.size
    if (stat.size > 16*1024**2 || total > 64*1024**2 || assets.size >= 1024)
      throw Error('Public assets exceed the host limits. See deployment/README.md.')
    assets.set(route, {mime, body:await readFile(file)})
  }
  const hidden = new Set(['node_modules','bloodwire','api','tools','package.json','package-lock.json','game.mjs'])
  async function visit(dir, prefix = '', depth = 0) {
    if (depth > 8 || !(await lstat(dir)).isDirectory()) throw Error('Invalid public directory or symlink.')
    for (const entry of await readdir(dir,{withFileTypes:true})) {
      const name = entry.name
      if (hidden.has(name.toLowerCase()) || !/^[a-z0-9_-][a-z0-9_. -]*$/i.test(name)) continue
      const path = join(dir,name), route = prefix + '/' + encodeURIComponent(name)
      if (entry.isDirectory()) await visit(path,route,depth+1)
      else if (entry.isFile()) await add(route,path)
    }
  }
  await visit(join(base,'public'))
  if (!assets.has('/index.html')) throw Error('--public needs a public/index.html file.')
  for (const name of sdk) await add('/bloodwire/'+name,join(import.meta.dirname,'web',name))
  return assets
}

// Compare fixed-size digests. Join keys must be independently generated random tokens.
const digest = value => createHash('sha256').update(value,'utf8').digest()
const matches = (hash, value) => typeof value === 'string' && timingSafeEqual(hash,digest(value))
async function secret(env, name, paths) {
  const file = env[name+'_FILE']
  if (file !== undefined && (!file || env[name] !== undefined)) throw Error(`Configure only one of ${name} and ${name}_FILE.`)
  let token = env[name]
  if (file) {
    paths.add(await realpath(file))
    token = (await readFile(file,'utf8')).replace(/\r?\n$/,'')
  }
  if (token === undefined) return
  if (typeof token !== 'string' || !/^[!-~]{32,256}$/.test(token))
    throw Error(`Set ${name} or ${name}_FILE to a random 32–256 character ASCII token without spaces.`)
  return token
}

function exactOrigin(origin) {
  if (!origin) return
  let value
  try { value = new URL(origin) } catch {}
  if (!value || value.protocol !== 'https:' || value.origin !== origin)
    throw Error('--origin must be an exact HTTPS origin without a trailing slash, path or credentials.')
  return value.origin
}

export async function startHost({
  folder = '.', port = 9443, bind = '127.0.0.1', cert, key, origin, public:serve = false,
  maxClients = 32, maxRooms = 8, drainMs = 0, env = process.env, presence = false,
  recoveryDir, gameVersion, rejoinMs,
} = {}) {
  const loopback = bind === '127.0.0.1' || bind === '::1'
  if (!isIP(bind)) throw Error('--bind must be an IP address.')
  origin = exactOrigin(origin)
  if (!loopback && !origin) throw Error('A non-loopback bind requires --origin https://your-site.')
  for (const [name,n,min,max] of [
    ['port',port,0,65535],['max-clients',maxClients,1,256],['max-rooms',maxRooms,1,64],['drain-ms',drainMs,0,3600000],
  ]) {
    if (!Number.isInteger(n) || n < min || n > max) throw Error(`--${name} must be an integer from ${min} to ${max}.`)
  }
  if (!cert || !key) throw Error('TLS is required. Supply --cert and --key PEM file paths.')
  const protectedPaths = new Set([await realpath(cert),await realpath(key)])
  const shared = await secret(env,'BLOODWIRE_JOIN_KEY',protectedPaths)
  const signing = await secret(env,'BLOODWIRE_TICKET_KEY',protectedPaths)
  if (!!shared === !!signing)
    throw Error('Configure exactly one of BLOODWIRE_JOIN_KEY and BLOODWIRE_TICKET_KEY (or its _FILE).')
  const monitor = await secret(env,'BLOODWIRE_METRICS_KEY',protectedPaths)
  const access = shared && digest(shared)
  const metrics = monitor && digest(monitor)
  if (metrics && matches(metrics,shared ?? signing)) throw Error('Use separate keys for metrics and game access.')
  if (presence && serve) throw Error('Use --presence without --public.')
  const base = await realpath(folder)
  let recovery
  const restoreKey=await secret(env,'BLOODWIRE_RECOVERY_KEY',protectedPaths)
  if (recoveryDir!==undefined || gameVersion!==undefined || rejoinMs!==undefined || restoreKey) {
    if (presence) throw Error('Match recovery requires an authoritative game.')
    if (!recoveryDir?.trim() || !gameVersion?.trim() || !restoreKey)
      throw Error('Configure --recovery-dir, --game-version and BLOODWIRE_RECOVERY_KEY_FILE together.')
    if ([shared,signing,monitor].includes(restoreKey)) throw Error('Use a separate recovery key.')
    const directory=resolve(recoveryDir)
    // Check the lexical destination and the closest existing ancestor so
    // an alias to public/ cannot turn new checkpoints into static assets.
    let existing=directory
    for (;;) {
      try { await lstat(existing); break }
      catch(err) {
        if (err.code!=='ENOENT' || dirname(existing)===existing) throw err
        existing=dirname(existing)
      }
    }
    for(const path of [directory,resolve(await realpath(existing),relative(existing,directory))]){
      const rel=relative(join(base,'public'),path)
      if (rel!=='..' && !rel.startsWith('..'+sep) && !isAbsolute(rel))
        throw Error('Keep the recovery directory outside public/.')
    }
    recovery={directory,key:restoreKey,gameVersion,rejoinMs}
  }
  const assets = serve ? await publicFiles(base,protectedPaths) : new Map()
  const game = presence ? null : (await import(pathToFileURL(join(base,'game.mjs')))).default
  const certificate = await readFile(cert)
  const leaf = new X509Certificate(certificate)
  if (Date.parse(leaf.validFrom) > Date.now() || Date.parse(leaf.validTo) <= Date.now())
    throw Error('The TLS certificate is outside its validity period.')
  if (origin) {
    const name = new URL(origin).hostname.replace(/^\[|\]$/g,'')
    if (!(isIP(name) ? leaf.checkIP(name) : leaf.checkHost(name)))
      throw Error('The TLS certificate does not cover the requested --origin hostname.')
  }

  const allowed = new Set()
  let stopping = false, closed
  const sameSite = req => {
    const site = 'https://' + req.headers.host
    return !stopping && allowed.has(site) && (req.headers.origin === undefined || req.headers.origin === site)
  }
  const server = createServer({
    cert:certificate, key:await readFile(key), minVersion:'TLSv1.2', handshakeTimeout:5000,
    maxHeaderSize:8192, headersTimeout:5000, requestTimeout:10000, keepAliveTimeout:3000,
    connectionsCheckingInterval:2000,
  }, (req,res) => {
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    function send(status,body='',mime='text/plain') {
      res.writeHead(status,{'Content-Type':mime,'Content-Length':Buffer.byteLength(body)})
      res.end(req.method === 'HEAD' ? undefined : body)
    }
    const json = (code,value) => send(code,JSON.stringify(value),'application/json')
    if (!sameSite(req)) return send(403)
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405)
    if (req.url === '/health') {
      const ok=!hub.stats().recoveryFailed
      return json(ok?200:503,{ok})
    }
    if (req.url === '/ready') {
      const {clients,draining,recoveryFailed} = hub.stats()
      const ready = !draining && !recoveryFailed && clients < maxClients
      return json(ready ? 200 : 503,{ready})
    }
    if (metrics && req.url === '/metrics') {
      const bearer = /^Bearer ([!-~]{32,256})$/.exec(req.headers.authorization ?? '')
      if (!matches(metrics,bearer?.[1])) return send(401)
      return json(200,hub.stats())
    }
    if (!serve) return send(404)
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; " +
      "style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' wss://" +
      req.headers.host + "; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
    if (req.url === '/bloodwire/host.json') return json(200,{auth:true})
    const route = /^\/(?:index\.html)?(?:\?room=[a-zA-Z0-9]{7})?$/.test(req.url) ? '/index.html' : req.url
    const file = assets.get(route)
    if (!file) return send(404)
    send(200,file.body,file.mime)
  })
  server.maxConnections = maxClients * 2 + 32
  server.maxRequestsPerSocket = 100
  server.setTimeout(30000)
  const sockets = new Set()
  server.on('connection', socket => {
    sockets.add(socket)
    socket.once('close',() => sockets.delete(socket))
  })
  // A single bounded burst allowance needs no address history. Leave room
  // for the full roster to reconnect together after an interruption.
  const burst = Math.max(32, maxClients * 2)
  let balance = burst, previous = performance.now()
  function allowUpgrade(req) {
    if (!sameSite(req)) return false
    const now = performance.now()
    balance = Math.min(burst, balance + (now-previous) / 100)
    previous = now
    if (balance < 1) return false
    balance--
    return true
  }
  const makeHub = presence ? createPresenceHub : (server,opts) => attachGame(server,game,opts)
  const hub = makeHub(server,{
    allowOrigin:allowUpgrade, allowTools:false, recovery,
    ...(signing ? {ticketGate:createTicketGate({secret:signing})} : {authorize:({auth}) => matches(access,auth)}),
    maxRooms,maxClients,maxBufferedBytes:256*1024,maxQueuedPerClient:64,joinTimeoutMs:5000,
    onFault:() => console.error('BloodWire host fault. Inspect room and recovery metrics.'),
  })
  async function shutdown() {
    stopping = true
    const drained = new Promise(done => server.close(done))
    const deadline = setTimeout(()=>{ for (const socket of sockets) socket.destroy() },2000)
    try { await Promise.all([drained, hub.close()]) } finally { clearTimeout(deadline) }
  }
  const close = () => closed ??= shutdown()
  let draining
  function drain(ms = drainMs) {
    if (closed) return closed
    return draining ??= hub.drain(ms).then(close)
  }
  try {
    await new Promise((ok,fail) => {
      server.once('error',fail)
      server.listen(port,bind,()=>{ server.off('error',fail); ok() })
    })
  } catch (error) {
    await close()
    throw error
  }
  const bound = server.address().port
  const local = bind === '::1' ? '[::1]' : '127.0.0.1'
  const url = origin || new URL('https://'+local+':'+bound).origin
  allowed.add(url)
  if (!origin) allowed.add(new URL('https://localhost:'+bound).origin)
  return {url, port:bound, hub, drain, close}
}

export async function host(args = []) {
  if (args.includes('--help') || args.includes('-h')) return console.log(help)
  const str = {type:'string'}
  let parsed
  try {
    parsed = parseArgs({args,allowPositionals:true,options:{
      cert:str,key:str,bind:str,port:str,origin:str,'max-rooms':str,'max-clients':str,'drain-ms':str,
      public:{type:'boolean'},presence:{type:'boolean'},
      'recovery-dir':str,'game-version':str,'rejoin-ms':str,
    }})
  } catch { throw Error('Invalid host arguments. See bloodwire host --help.') }
  const {positionals, values:v} = parsed
  if (positionals.length !== (v.presence ? 0 : 1)) throw Error('Choose one game directory. See bloodwire host --help.')
  if (v['drain-ms'] !== undefined && !/^\d+$/.test(v['drain-ms'])) throw Error('--drain-ms requires milliseconds.')
  if (v['rejoin-ms']!==undefined && !/^\d+$/.test(v['rejoin-ms'])) throw Error('--rejoin-ms requires milliseconds.')
  const drainMs = Number(v['drain-ms'] ?? 0)
  const app = await startHost({folder:positionals[0],cert:v.cert,key:v.key,bind:v.bind,
    recoveryDir:v['recovery-dir'],gameVersion:v['game-version'],
    rejoinMs:v['rejoin-ms']===undefined ? undefined : Number(v['rejoin-ms']),
    origin:v.origin,port:Number(v.port ?? 9443),public:v.public,presence:v.presence,drainMs,
    maxClients:Number(v['max-clients'] ?? 32),maxRooms:Number(v['max-rooms'] ?? 8)})
  let stopping = false
  function detach() {
    process.off('SIGINT',stop)
    process.off('SIGTERM',stop)
  }
  function stop() {
    if (stopping) return app.close()
    stopping = true
    if (drainMs) console.log('BloodWire draining existing matches for up to ' + drainMs + ' ms.')
    return app.drain().finally(detach)
  }
  process.on('SIGINT',stop)
  process.on('SIGTERM',stop)
  console.log('BloodWire TLS  ' + app.url.replace('https:','wss:') + '/wire')
  if (v.public) console.log('Public web assets  ' + app.url + '/')
  return {...app,close:() => app.close().finally(detach),drain:ms => app.drain(ms).finally(detach)}
}

if (resolve(process.argv[1] || '') === import.meta.filename) {
  try { await host(process.argv.slice(2)) }
  catch (error) { console.error('BloodWire  ' + error.message); process.exitCode = 1 }
}

// Keep the entry point independent of ws, the game server and WebAssembly.
// A partial installation must still be able to explain what is missing.
import {readFile,stat} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {setTimeout as delay} from 'node:timers/promises'

const root = fileURLToPath(new URL('../',import.meta.url))
const help = 'bloodwire doctor [web-project] [--json]\n' +
  'Checks the installation and runs two local players through a disconnect and reconnect.\n' +
  'An optional web project gets a file layout check only. The live game is the bundled starter.'
const restore = 'Restore a complete DevKit or reinstall the same BloodWire package. In a checkout, restore the tracked files.'
const dependencies = 'In a checkout run npm ci. For the DevKit, extract the full archive. For npm, reinstall the BloodWire package.'
const webFiles = ['game.mjs','public/index.html']

async function file(folder,name) {
  try {
    const entry = await stat(join(folder,name))
    return entry.isFile() && entry.size > 0
  } catch { return false }
}

async function until(ready) {
  const end = performance.now()+3500
  while (!ready()) {
    if (performance.now() >= end) throw Error()
    await delay(10)
  }
}

async function diagnose(folder) {
  const report = {ok:true,version:null,node:process.versions.node,checks:[]}
  const pass = (id,message) => report.checks.push({id,status:'pass',message})
  const fail = (id,message,fix) => {
    report.ok = false
    report.checks.push({id,status:'fail',message,fix})
  }
  const skip = (id,reason) => report.checks.push({id,status:'skip',message:reason})
  // Only report fixed labels, never raw errors, paths, credentials or room codes.
  const [major,minor] = report.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 14)) {
    fail('runtime','Node '+report.node+' is too old.','Use Node 22.14.0 or later and verify node --version in this shell.')
  } else if (typeof WebSocket !== 'function' || typeof WebAssembly !== 'object') {
    fail('runtime','Node lacks WebSocket or WebAssembly.','Run standard Node with WebSocket and WebAssembly enabled. Check NODE_OPTIONS.')
  } else pass('runtime','Node '+report.node+' supports WebSocket and WebAssembly.')

  try {
    const pkg = JSON.parse(await readFile(join(root,'package.json'),'utf8'))
    if (pkg.name !== 'bloodwire' || typeof pkg.version !== 'string' ||
        !/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(pkg.version)) throw Error()
    report.version = pkg.version
    pass('package','BloodWire '+pkg.version)
  } catch { fail('package','Missing or invalid BloodWire package.json.',restore) }

  try {
    const {WebSocketServer} = await import('ws')
    if (typeof WebSocketServer !== 'function') throw Error()
    pass('transport','The ws server dependency loads.')
  } catch { fail('transport','Cannot load the ws server dependency.',dependencies) }

  let makeCore, module
  try {
    makeCore = (await import('../web/core.js')).makeCore
    module = new WebAssembly.Module(await readFile(join(root,'web/wirecore.wasm')))
    const core = makeCore(module)
    const bytes = core.pack(7,1,-1,513)
    const input = core.unpack(bytes)
    if (bytes.length!==12 || input?.seq!==7 || input.x!==1 || input.y!==-1 || input.buttons!==513) throw Error()
    pass('core','Compiled Blood core decoded a 12-byte binary input.')
  } catch { fail('core','Cannot load or run web/wirecore.wasm with web/core.js.',restore) }

  const starter = join(root,'template')
  const assets = ['template/README.md','template/playtest.mjs','template/public/main.js',
    'template/public/art.js','template/public/move.js','template/public/style.css',
    ...webFiles.map(name=>'template/'+name),'tools/pins.mjs','tools/pin-api.mjs','web/pins.js',
    'web/client.js','web/wire.js','dev.mjs','hub.mjs','game.mjs']
  const missing = []
  for (const name of assets) if (!await file(root,name)) missing.push(name)
  if (missing.length) fail('starter','Missing or empty files include '+missing.join(', ')+'.',restore)
  else pass('starter','Starter game, web SDK and development files are present.')

  // An optional folder is untrusted. Inspect file metadata only, never import it.
  const runnable = report.ok
  if (folder) {
    const absent = []
    for (const name of webFiles) if (!await file(folder,name)) absent.push(name)
    if (absent.length) fail('project','Expected nonempty project files '+absent.join(', ')+'.',
      'Choose the folder containing game.mjs and public/. For a new project, use bloodwire init in an empty folder.')
    else pass('project','Web project layout found. '+(await file(folder,'playtest.mjs')
      ? 'Includes playtest.mjs.' : 'Optional playtest.mjs is absent.'))
  }
  if (!runnable) {
    for (const id of ['loopback','players','reconnect']) skip(id,'Resolve installation errors first.')
    return report
  }

  let app, Wire
  const clients = []
  function client(name, room) {
    const wire = new Wire({url:app.url.replace('http:','ws:')+'/wire',room,name,core:makeCore(module)})
    clients.push(wire)
    const peer = {wire,player:id=>peer.frame?.players.find(p=>p.id===id)}
    wire.on('frame',frame=>{peer.frame=frame}).connect()
    return peer
  }
  let phase = 'loopback'
  try {
    Wire = (await import('../web/wire.js')).Wire
    const {startGame} = await import('../dev.mjs')
    // Ignore PORT and disable development controls, pin routes and recording.
    app = await startGame({folder:starter,port:0,lan:false,dev:false})
    pass('loopback','Listening on a temporary 127.0.0.1 port.')

    phase = 'players'
    const a = client('Pilot A')
    await until(()=>a.wire.status==='online')
    const {id,room} = a.wire
    const b = client('Pilot B',room)
    await until(()=>b.wire.status==='online')
    const both = check => [a,b].every(peer=>check(peer.player(id),peer.player(b.wire.id)))
    await until(()=>both((p,q)=>p?.connected && q?.connected && p.id!==q.id))
    const first = a.wire.input(0,0)
    const other = b.wire.input(0,0)
    if (!first || !other || !a.wire.command('action',{name:'dash',data:{}})) throw Error()
    await until(()=>both((p,q)=>p?.score===1 && p.ack===first && q?.ack===other))
    pass('players','Two players shared a room. Both saw the server award one point and acknowledge their inputs.')

    phase = 'reconnect'
    let offlineTick, reconnecting = false, resumed = false
    a.wire.on('status',status=>{
      if (status==='reconnecting') reconnecting = true
      if (status==='online' && reconnecting) resumed = true
    })
    b.wire.on('frame',frame=>{
      if (b.player(id)?.connected===false) offlineTick=frame.tick
    })
    if (!a.wire.interrupt()) throw Error()
    await until(()=>offlineTick && resumed)
    if (a.wire.id!==id || a.wire.room!==room) throw Error()
    const next = a.wire.input(0,1)
    if (next!==first+1) throw Error()
    await until(()=>both(p=>p?.connected && p.score===1 && p.ack===next) &&
      a.frame.tick>offlineTick && b.frame.tick>offlineTick)
    pass('reconnect','The original seat and point survived a disconnect. Both players saw a fresh input acknowledged.')
  } catch (err) {
    if (phase==='loopback') {
      if (['EACCES','EPERM','EADDRNOTAVAIL','EADDRINUSE','ERR_ACCESS_DENIED'].includes(err?.code))
        fail(phase,'Cannot start the local listener ('+err.code+').','Check local permissions for Node to bind an ephemeral port on 127.0.0.1.')
      else fail(phase,'The bundled game server could not start.',restore)
      skip('players','The local server did not start.')
    } else if (phase==='players') {
      fail(phase,'Two local clients could not confirm the score and inputs.',
        'Check that this process can open WebSockets on 127.0.0.1. Restore the bundled starter rules if edited.')
    } else fail(phase,'The reconnect did not preserve the seat, point and input sequence.',
      'Retry without suspending the process. If it persists, restore matching server, SDK and starter files.')
    if (phase!=='reconnect') skip('reconnect','Two live players are required.')
  } finally {
    for (const wire of clients) wire.close()
    await app?.close()
  }
  return report
}

export async function doctor(args = []) {
  let parsed
  try {
    parsed = parseArgs({args,allowPositionals:true,options:{json:{type:'boolean'},help:{type:'boolean',short:'h'}}})
    if (parsed.positionals.length>1 || parsed.positionals[0]?.trim()==='') throw Error()
  } catch {
    const message = 'Run bloodwire doctor [web-project] [--json]'
    if (args.includes('--json')) console.log(JSON.stringify({ok:false,error:message}))
    else console.error(message)
    return 2
  }
  const {values,positionals} = parsed
  if (values.help) {
    console.log(values.json ? JSON.stringify({help}) : help)
    return 0
  }
  const report = await diagnose(positionals.length ? resolve(positionals[0]) : null)
  if (values.json) console.log(JSON.stringify(report))
  else {
    for (const {id,status,message,fix} of report.checks) {
      console.log(status.toUpperCase()+'  '+id.padEnd(10)+'  '+message)
      if (fix) console.log('      Fix         '+fix)
    }
    console.log(report.ok ? 'Ready for local multiplayer.' : 'Resolve the failed checks and run doctor again.')
  }
  return report.ok ? 0 : 1
}

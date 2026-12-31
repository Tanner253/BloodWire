#!/usr/bin/env node
import {parseArgs} from 'node:util'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {spawn} from 'node:child_process'

const help = `BloodWire 0.7  ·  multiplayer development kit
  bloodwire doctor [my-game]      Check the installation, starter multiplayer and optional web project
  bloodwire soak --rooms 4        Exercise concurrent local rooms and reconnects
  bloodwire restart-test          Replace a local server mid-match, then verify progress and inputs
  bloodwire restart-test my-game  Run your playtest scenario across a server replacement
  bloodwire forge                 Craft an item, drop the receipt and test the retry
  bloodwire range                 Play the multiplayer hit registration demo
  bloodwire sweep my-game         Run seeded network and recovery tests in CI
  bloodwire presence              Share transforms without game server code on port 8792
  bloodwire playtest my-game      Check an actual disconnect, reconnect and retained player fields
  bloodwire init my-game          Create an editable project in an empty folder
  bloodwire dev my-game           Serve the game with network controls and local F9 notes
  bloodwire dev my-game --record run.bwr     Capture room activity for regression testing
  bloodwire replay run.bwr --game my-game   Check a capture against trusted game rules
  bloodwire serve my-game         Local server without development controls
  bloodwire host --help           Run a private TLS playtest with tickets or a join key
  bloodwire bench --help          Run local multiplayer load tests
  dev and serve accept --port 8791, --lan (trusted LAN only) and --open (Windows)`

async function main([command,...args]) {
  if (!command || ['--help','-h','help'].includes(command))return console.log(help)
  if (command==='restart-test') {
    if (!args.length || (args.length===1 && args[0]==='--graceful')) {
      const {runRestartCheck}=await import('./tools/restart-check.mjs')
      return runRestartCheck(args.length?'SIGTERM':'SIGKILL')
    }
    const {restartProjectCLI}=await import('./tools/restart-project.mjs')
    process.exitCode = await restartProjectCLI(args)
    return
  }
  if (command==='doctor') {
    const {doctor} = await import('./tools/doctor.mjs')
    process.exitCode = await doctor(args)
    return
  }
  if (command==='soak') {
    const {soakCLI} = await import('./tools/soak.mjs')
    process.exitCode = await soakCLI(args)
    return
  }
  if (command==='sweep') {
    const {sweepCLI} = await import('./tools/sweep.mjs')
    return sweepCLI(args)
  }
  if (command==='forge') {
    if (args.includes('--help')) return console.log('bloodwire forge [--port 8791] [--open]')
    const {values}=parseArgs({args,options:{port:{type:'string'},open:{type:'boolean'}}})
    return main(['dev',join(import.meta.dirname,'examples/forge'),
      ...(values.port===undefined?[]:['--port',values.port]),...(values.open?['--open']:[])])
  }
  if (command==='range') {
    if (args.includes('--help')) return console.log('bloodwire range [--port 8791] [--open] [--record match.bwr]')
    if (args.includes('--lan')) throw Error('This training range is for loopback use.')
    return main(['dev',join(import.meta.dirname,'examples/range'),...args])
  }
  if (command==='playtest') {
    const {playtestCLI} = await import('./tools/playtest.mjs')
    return playtestCLI(args)
  }
  if (command==='presence') {
    const {presenceCLI} = await import('./tools/presence.mjs')
    return presenceCLI(args)
  }
  if (command==='host') {
    const {host} = await import('./host.mjs')
    return host(args)
  }
  if (command==='replay') {
    if (args.includes('--help')) return console.log('bloodwire replay file.bwr --game trusted-game-folder [--json]')
    const {values,positionals} = parseArgs({args,allowPositionals:true,options:{game:{type:'string'},json:{type:'boolean'}}})
    if (positionals.length!==1 || !values.game) throw Error('Usage: bloodwire replay file.bwr --game trusted-game-folder [--json]')
    const {verifyReplay,formatReport}=await import('./replay/index.mjs')
    const {default:rules}=await import(pathToFileURL(resolve(values.game,'game.mjs')))
    const result=verifyReplay(resolve(positionals[0]),rules)
    console.log(values.json?JSON.stringify(result):formatReport(result))
    process.exitCode=result.ok ? 0 : 1
    return
  }
  if (command==='bench') {
    const {bench} = await import('./tools/bench.mjs')
    process.exitCode = await bench(args)
    return
  }
  if (!['dev','serve','init'].includes(command))throw Error(help)
  const {init,startGame} = await import('./dev.mjs')
  const {values,positionals} = parseArgs({args,allowPositionals:true,options:command==='init'?{}:{
    port:{type:'string'},lan:{type:'boolean'},open:{type:'boolean'},...(command==='dev'?{record:{type:'string'}}:{})
  }})
  if (positionals.length>1) throw Error('Choose one game directory.')
  const folder = resolve(positionals[0] || (command==='init'?'my-game':'.'))
  if(command==='init') {
    await init(folder)
    console.log('Created '+folder+'\nNext, run bloodwire dev "'+folder+'"')
    return
  }
  let port = Number(values.port ?? process.env.PORT ?? 8791)
  if (!Number.isInteger(port)||port<1||port>65535)throw Error('Port must be 1 to 65535.')
  const dev = command==='dev', lan=!!values.lan
  let app
  const record = values.record
  if (record!==undefined && !record.trim()) throw Error('Specify a new capture file after --record.')
  try {app = await startGame({folder,lan,dev,port,record})}
  catch(error) {
    if(error.code!=='EADDRINUSE')throw error
    if(values.open && !values.port && !record && !process.env.PORT) {
      app=await startGame({folder,lan,dev,port:0})
      port=Number(new URL(app.url).port)
    } else throw Error('Port '+port+' is busy. Stop the existing host or choose another port with --port.')
  }
  console.log('BloodWire  ·  '+app.url+'/   ·   '+folder)
  console.log('WebSocket  ws://127.0.0.1:'+port+'/wire')
  if(lan){
    console.log('LAN mode is active. Use a trusted network only.')
    for (const ip of app.addresses) console.log('LAN  http://'+ip+':'+port+'/')
  } else console.log('Local access only.')
  if(record)console.log('Recording local gameplay to '+resolve(record)+'. Press Ctrl+C to finalize.')
  console.log('Keep this window open. Ctrl+C stops the server.')
  process.once('SIGINT',()=>app.close())
  process.once('SIGTERM',()=>app.close())
  if(values.open && process.platform==='win32') {
    const shell=join(process.env.SystemRoot,'System32','rundll32.exe')
    const child=spawn(shell,['url.dll,FileProtocolHandler',app.url+'/'],{windowsHide:true,stdio:'ignore'})
    child.once('error',()=>console.log('Open '+app.url+'/ in a browser.'))
    child.unref()
  }
}
try {await main(process.argv.slice(2))}
catch (err){console.error('BloodWire  '+err.message);process.exitCode=1}

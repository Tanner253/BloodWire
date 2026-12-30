import {createServer} from 'node:http'
import {once} from 'node:events'
import {readFile} from 'node:fs/promises'
import {parseArgs} from 'node:util'
import {createPresenceHub} from '../hub.mjs'

const html = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>BloodWire / Presence</title>
<style>
:root{background:#090909;color:#ede5d9;font:16px/1.6 monospace;accent-color:#fa3441}
body{max-width:700px;margin:10vh auto;padding:0 5vw}b,a{color:#ff5058}h1{font-size:clamp(25px,6vw,54px);line-height:1.1}
section{border-block:1px solid #413839;margin:28px 0;padding-block:18px}
label{display:grid;grid-template-columns:4em 1fr 5em;gap:14px;padding:9px}
output{text-align:right}pre{white-space:pre-wrap}a{margin-right:20px}input{min-width:0}
</style>
<b>BLOODWIRE &nbsp; / &nbsp; PRESENCE</b><h1 id="title">Connecting…</h1>
<p>Enter this room code in Unity or Godot. Drag a slider and look for this player in your scene.</p>
<a id="join" target="_blank" rel="noopener">Open second client ↗</a><a href="/">New room</a>
<section id="axes"></section>
<b>OTHER PLAYERS</b><pre id="peers">Waiting for a second client…</pre>
<script type=module src="/panel.js"></script>`

async function panel(){
  const {connectPresence}=await import('/presence.js')
  const $=key=>document.getElementById(key)
  const room=new URLSearchParams(location.search).get('room')||''
  let client
  try {client=await connectPresence({url:'ws://'+location.host+'/wire',room,name:'Panel'})}
  catch(e){$('title').textContent=e.message;return}
  $('join').href='/?room='+client.room
  const pose={x:0,y:0,z:0,yaw:0}
  for(const key in pose){
    const label=document.createElement('label'),slider=document.createElement('input'),value=document.createElement('output')
    slider.type='range';slider.min=key==='yaw'?-180:-10;slider.max=-slider.min;slider.step=key==='yaw'?1:.1;slider.value=0
    slider.oninput=()=>{value.textContent=slider.value;pose[key]=+slider.value}
    slider.oninput()
    label.append(key,slider,value)
    $('axes').append(label)
  }
  setInterval(()=>{
    $('title').textContent=client.status==='online'?'Room '+client.room+' / '+client.id:client.status
    client.publish(pose)
  },50)
  client.onPeers(peers=>{
    $('peers').textContent=peers.map(p=>p.id+'  '+p.name+'  '+Object.entries(p.state).map(([k,v])=>k+' '+v.toFixed(1)).join('  ')).join('\n')||'Waiting for a second client…'
  })
  addEventListener('pagehide',()=>client.close())
}

export async function startPresence({port=8792,origin}={}) {
  if(!Number.isInteger(port)||port<0||port>65535)throw Error('Invalid port')
  if(origin && (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin) || new URL(origin).origin!==origin))
    throw Error('Use an exact local HTTP development origin')
  const files=new Map([['/',html],['/panel.js','('+panel.toString()+')()']])
  for(const file of ['presence.js','wire.js'])files.set('/'+file,await readFile(new URL('../web/'+file,import.meta.url)))
  const local=new Set()
  const allowed=req=>local.has(req.headers.host) && (!req.headers.origin ||
    req.headers.origin==='http://'+req.headers.host || req.headers.origin===origin)
  const server=createServer((req,res)=>{
    res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Cache-Control','no-store')
    const path=req.url.split('?')[0]
    if(!allowed(req)||!files.has(path)||req.method!=='GET'){res.writeHead(404);res.end();return}
    res.setHeader('Content-Type',path==='/'?'text/html; charset=utf-8':'text/javascript')
    res.end(files.get(path))
  })
  const hub=createPresenceHub(server,{allowOrigin:allowed})
  try {
    server.listen(port,'127.0.0.1')
    await once(server,'listening')
  } catch(e){await hub.close();throw e}
  const bound=server.address().port
  local.add('127.0.0.1:'+bound)
  local.add('localhost:'+bound)
  return {url:'http://127.0.0.1:'+bound,hub,async close(){server.close();server.closeAllConnections();await hub.close()}}
}

export async function presenceCLI(args){
  if(args.includes('--help'))return console.log('bloodwire presence [--port 8792] [--origin http://localhost:5173]  /  local only')
  const {values}=parseArgs({args,options:{port:{type:'string'},origin:{type:'string'}}})
  const port=Number(values.port??8792)
  if(!port)throw Error('Use a port from 1 to 65535')
  const app=await startPresence({port,origin:values.origin})
  console.log('Open '+app.url+'/ for a room code and live transform inspector.')
  console.log('Connect your characters to '+app.url.replace('http:','ws:')+'/wire')
  console.log('Local prototype only. Clients control their own positions. Ctrl+C stops the relay.')
  process.once('SIGINT',app.close)
  process.once('SIGTERM',app.close)
}

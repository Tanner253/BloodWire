// Isolated test fixture. Put a TLS-terminating WebSocket proxy in front.
import {createServer} from 'node:http'
import {WebSocketServer} from 'ws'
import {timingSafeEqual} from 'node:crypto'
import {performance} from 'node:perf_hooks'

const key = process.env.BLOODWIRE_TEST_KEY
if (!/^[a-f0-9]{64}$/.test(key ?? '')) throw Error('Set a fresh 64-character hex test key')
function authorized(req) {
  const value = req.headers['x-bloodwire-test']
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) &&
    timingSafeEqual(Buffer.from(value), Buffer.from(key))
}
const snapshot = Buffer.from(Array.from({length:1024}, (_, i) => (37*i + (i >> 8)) & 255))
const pulse = Buffer.from('tick')
const records = new Map()
const ws = new WebSocketServer({noServer:true, perMessageDeflate:false, maxPayload:1024})
const server = createServer((req,res) => {
  res.setHeader('Cache-Control','no-store')
  if (req.method !== 'GET' || req.url !== '/report' || !authorized(req)) {
    res.writeHead(404).end()
    return
  }
  res.writeHead(200,{'Content-Type':'application/json'})
  res.end(JSON.stringify([...records.values()]))
})

server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => socket.destroy())
  const match = /^\/wire\/([1-9]\d{0,3})\/(close|complete)$/.exec(req.url)
  if (!match || !authorized(req) || Number(match[1]) >= snapshot.length ||
      records.has(req.url) || records.size >= 24) return socket.destroy()
  const split = Number(match[1])
  const mode = match[2]
  ws.handleUpgrade(req, socket, head, client => {
    const row = {split, mode, pong:false, reply:null, pingMs:null, closeMs:null}
    records.set(req.url, row)
    const timer = setTimeout(() => client.terminate(), 12000)
    const fail = () => { row.failed = true; client.terminate() }
    client.on('error', fail)
    client.on('message', fail)
    const elapsed = start => Math.round(10*(performance.now()-start))/10
    let sentClose
    client.on('close', (code,reason) => {
      clearTimeout(timer)
      row.reply = code
      row.replyBytes = reason.length
      if (sentClose !== undefined) row.closeMs = elapsed(sentClose)
      console.log(JSON.stringify(row))
    })
    client.on('pong', data => {
      if (row.pong || !pulse.equals(data)) return fail()
      row.pingMs = elapsed(sentPing)
      row.pong = true
      if (mode === 'complete') client.send(snapshot.subarray(split), {binary:true,fin:true})
      sentClose = performance.now()
      client.close(1001, 'deploy')
    })
    client.send(snapshot.subarray(0, split), {binary:true,fin:false})
    const sentPing = performance.now()
    client.ping(pulse)
  })
})
server.listen(4000,'0.0.0.0', () => console.log('ready'))
setTimeout(() => process.exit(0), 240000).unref()

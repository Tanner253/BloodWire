// Real game server, four separate native processes, ephemeral loopback socket.
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { WebSocketServer } from 'ws'
import { attachGame } from '../../game.mjs'
import game from '../../template/game.mjs'

const exe = fileURLToPath(new URL(process.platform === 'win32' ? './bloodwire.exe' : './bloodwire', import.meta.url))
const server = createServer()
const hub = attachGame(server, game)
const clients = []
function launch(room, name, frames, port = server.address().port) {
  const child = spawn(exe, [room, String(port), name, String(frames)], {
    windowsHide:true, timeout:10000, stdio:['ignore','pipe','inherit'],
  })
  clients.push(child)
  let text = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', part => { text += part })
  return {
    code: async () => {
      if (!text.includes('\n')) await once(child.stdout, 'data', {signal:AbortSignal.timeout(3500)})
      const match = /^ROOM ([A-Z0-9]{7})/m.exec(text)
      assert.ok(match, 'Expected a room code from native host')
      return match[1]
    },
    finished: once(child, 'close').then(([status]) => ({status, text})),
  }
}

// Exercise compatibility over the actual Blood WebSocket transport. This
// endpoint predates binaryInput and accepts only text frames.
async function legacy() {
  const host = new WebSocketServer({host:'127.0.0.1',port:0})
  try {
    await once(host,'listening')
    const messages = []
    host.on('connection', socket => {
      socket.on('message', (data, binary) => {
        if (binary) { socket.close(1003); return }
        const msg = JSON.parse(data)
        messages.push(msg)
        if (msg.type === 'join') {
          socket.send(JSON.stringify({type:'welcome',room:'ABC2345',id:'p1',owner:true}))
        } else if (msg.type === 'action') {
          socket.send(JSON.stringify({type:'frame',tick:3,players:[{id:'p1',ack:1}]}))
        }
      })
    })
    const {status,text} = await launch('-', 'Legacy', 1, host.address().port).finished
    assert.equal(status,0,text)
    assert.match(text,/INPUT json/)
    assert.deepEqual(messages[1],{type:'input',seq:1,x:1,y:0,buttons:0})
    assert.equal(messages[2].name,'dash')
    console.log('Legacy host confirmed JSON input and dash action.')
  } finally {
    for (const socket of host.clients) socket.terminate()
    host.close()
  }
}

try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const owner = launch('-', 'Amber', 52)
  const code = await owner.code()
  const guests = ['Blue', 'Coral', 'Dusk'].map(name => launch(code, name, 30))
  const results = await Promise.all([owner, ...guests].map(c => c.finished))
  for (const {status, text} of results) {
    assert.equal(status, 0, text)
    assert.ok(text.includes('ROOM ' + code))
    assert.match(text, /INPUT wirecore-v1/)
    assert.match(text, /ack=[1-9][0-9]*/)
    assert.match(text, /FRAMES \d+ players=4/)
  }
  const members = [...hub.rooms.get(code).members.values()]
  assert.equal(members.length,4)
  for (const player of members) assert.ok(player.binaryInputs > 0, player.name + ' sent no binary movement')
  const roster = results[0].text.split(/\r?\n/).filter(line => /^ROSTER .* players=4 /.test(line))
  assert.equal(roster.length, 4)
  assert.equal(new Set(roster.map(s => s.split(' ')[1])).size, 1)
  console.log('ROOM ' + code)
  console.log(roster.join('\n'))
  assert.match(results[0].text, /EVENT spark/)
  console.log(results[0].text.split(/\r?\n/).filter(line => /^(EVENT|PLAYER|FRAMES)/.test(line)).join('\n'))
  console.log('All four native clients confirmed wirecore v1 movement.')
  await legacy()
} finally {
  for (const c of clients) if (c.exitCode === null) c.kill()
  await hub.close()
  server.close()
}

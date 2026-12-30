// Record a short, genuine two-client race with no external server.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { attachGame } from '../game.mjs'
import { Wire } from '../web/wire.js'
import sparkRush from '../template/game.mjs'
import { createRecorder, verifyReplay, formatReport } from './index.mjs'

export async function captureExample(path) {
  const server = createServer()
  const tape = createRecorder(path)
  const hub = attachGame(server,sparkRush,{record:tape.record})
  const clients = []
  try {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    function connect(name,room) {
      const url = 'ws://127.0.0.1:' + server.address().port + '/wire'
      const wire = new Wire({url,name,room,autoReconnect:false})
      clients.push(wire)
      return new Promise((ok,fail) => {
        wire.on('error',e => fail(new Error(e.message)))
          .on('welcome',() => ok(wire)).connect()
      })
    }
    const first = await connect('Sky')
    const second = await connect('Blaze',first.room)
    await new Promise((ok,fail) => {
      const timeout = setTimeout(() => fail(new Error('Race timed out')),5000)
      first.on('frame', frame => {
        if (frame.players.length === 2 && frame.players.every(p => p.score > 0)) {
          clearTimeout(timeout)
          ok()
        }
      })
      first.input(1,0)
      second.input(-1,0)
      first.command('action',{name:'dash',data:{}})
      second.command('action',{name:'dash',data:{}})
    })
  } finally {
    for (const client of clients) client.close()
    await hub.close()
    server.close()
    tape.close()
  }
  if (tape.error) throw tape.error
  return verifyReplay(path,sparkRush)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await captureExample(process.argv[2] || 'race.bwr')
  console.log(formatReport(result))
  process.exitCode = result.ok ? 0 : 1
}

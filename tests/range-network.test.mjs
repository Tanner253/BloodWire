import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { attachGame } from '../game.mjs'
import { connectGame } from '../web/client.js'
import { createRecorder, verifyReplay } from '../replay/index.mjs'
import game from '../examples/range/game.mjs'
import { limit } from '../examples/range/public/rules.js'

function next(client, type, matches) {
  return new Promise((resolve,reject) => {
    const timer = setTimeout(() => {
      off()
      reject(Error('Timed out waiting for range ' + type))
    },5000)
    const off = client.on(type,value => {
      if (!matches(value)) return
      clearTimeout(timer)
      off()
      resolve(value)
    })
  })
}

async function broadcast(shooter, observer, data) {
  const match = e => e.name === 'shot' && e.data.id === shooter.id && e.data.seq === data.seq
  const both = Promise.all([next(shooter,'event',match),next(observer,'event',match)])
  shooter.action('fire',data)
  const [local,remote] = await both
  assert.deepEqual(remote,local)
  return local.data
}

test('live range awards one delayed hit, denies replay and expired claims, then reproduces the match', async t => {
  const dir = mkdtempSync(join(tmpdir(),'bloodwire-range-'))
  const file = join(dir,'range.bwr')
  const tape = createRecorder(file)
  t.after(() => { unlinkSync(file); rmdirSync(dir) })
  const server = createServer()
  const hub = attachGame(server,game,{snapshotHz:30,record:tape.record})
  const clients = []
  let attempts = 0
  let hit
  try {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const url = 'ws://127.0.0.1:' + server.address().port + '/wire'
    const first = await connectGame({url,name:'Aster'})
    clients.push(first)
    const second = await connectGame({url,room:first.room,name:'Birch'})
    clients.push(second)
    const observed = []
    second.on('event',event => observed.push(event.name))

    // Aim using only positions actually received. Near the central crossing
    // the drone moves more than its radius in three snapshots (six ticks).
    // A busy CI worker can stall longer than the entire rewind window. Retry
    // only when the host's measured delay proves that actually happened.
    let eligible = 0
    let shot
    for (let i=0; i<3; i++) {
      const frame = await next(first,'frame',f => f.players.length === 2 && f.tick >= eligible &&
        Math.abs(f.world.drone.x - 480) < 85)
      const {x,y} = frame.world.drone
      shot = {x,y,tick:frame.tick,seq:++attempts}
      const later = await next(first,'frame',f => f.tick >= frame.tick+6)
      assert.ok(Math.abs(later.world.drone.x-x) > frame.world.drone.radius)
      hit = await broadcast(first,second,shot)
      const age = hit.tick-hit.shotTick
      assert.ok(age >= 6)
      if (age <= limit) break
      assert.equal(hit.rewound,'stale')
      eligible = hit.tick+8
    }
    assert.equal(hit.current,'miss')
    assert.equal(hit.rewound,'hit')
    assert.equal(hit.shotTick,shot.tick)
    assert.ok(hit.tick-shot.tick <= limit)

    const refused = next(first,'event',e=>e.name==='rejected' && e.data.seq===shot.seq)
    first.action('fire',shot)
    assert.equal((await refused).data.reason,'replay')

    // A second seat can use its own sequence 1. Its original aim point is
    // correct, but by now the target snapshot is outside the server window.
    await next(second,'frame',f => f.tick > shot.tick+limit)
    const expired = await broadcast(second,first,{...shot,seq:1,id:first.id,score:999})
    assert.equal(expired.rewound,'stale')
    assert.ok(expired.tick-expired.shotTick > limit)
    assert.equal(observed.includes('rejected'),false)

    const final = await next(second,'frame',f=>f.tick>expired.tick)
    const a = final.players.find(p=>p.id===first.id)
    const b = final.players.find(p=>p.id===second.id)
    assert.deepEqual([a.shots,a.score,b.shots,b.score],[attempts,1,1,0])
    assert.equal(hub.stats().faults,0)
  } finally {
    for (const client of clients) client.close()
    await hub.close()
    server.close()
    tape.close()
  }

  assert.equal(tape.error,null)
  const report = verifyReplay(file,game)
  assert.equal(report.ok,true,JSON.stringify(report.divergence))
  assert.equal(report.rooms,1)
  assert.equal(report.peakPlayers,2)
  assert.equal(report.actions,attempts+2)
  assert.equal(report.events,report.actions)
  assert.deepEqual(verifyReplay(file,game),report)
  const records = readFileSync(file,'utf8').trim().split('\n').map(line=>JSON.parse(line))
  const rejected = records.find(r=>r.hook==='action' && r.expected.events[0]?.name==='rejected')
  assert.equal(rejected.expected.events[0].to,rejected.id)
  // Replay must actually recompute timing. Forcing every claim to arrival
  // time would miss the original hit and must fail at an action hook.
  const changed = verifyReplay(file,{...game,action(ctx,name,data) {
    game.action(ctx,name,{...data,tick:ctx.tick})
  }})
  assert.equal(changed.ok,false)
  assert.equal(changed.divergence.hook,'action')
})

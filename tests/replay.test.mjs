import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, unlinkSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRecorder, formatReport, verifyReplay } from '../replay/index.mjs'
import { verifyText } from '../replay/browser.mjs'
import { captureExample } from '../replay/demo.mjs'
import game, { makeRules } from '../template/game.mjs'
import { attachGame } from '../game.mjs'
import { Wire } from '../web/wire.js'
import { connectGame } from '../web/client.js'
import { startGame } from '../dev.mjs'

const root = fileURLToPath(new URL('../',import.meta.url))
const sample = join(root,'replay/spark-rush.bwr')
const original = readFileSync(sample,'utf8')
const rows = text => text.trimEnd().split('\n').map(line => JSON.parse(line))
const encode = records => records.map(r => JSON.stringify(r)).join('\n') + '\n'

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(),'bloodwire-record-'))
  t.after(() => {
    for (const name of readdirSync(dir)) unlinkSync(join(dir,name))
    rmdirSync(dir)
  })
  return dir
}

function next(wire, type, matches = () => true) {
  return new Promise((resolve,reject) => {
    const controller = new AbortController()
    const timeout = setTimeout(() => {
      controller.abort()
      reject(new Error('Timed out waiting for ' + type))
    },4000)
    wire.addEventListener(type, event => {
      if (!matches(event.detail)) return
      controller.abort()
      clearTimeout(timeout)
      resolve(event.detail)
    },{signal:controller.signal})
  })
}

test('the checked-in race regenerates all 60 Hz steps, including pickups, without reading expected state', () => {
  const ticks = []
  const result = verifyReplay(sample,game,{onTick:frame => {
    ticks.push(frame.tick)
    // Consumers receive copies. Mutating an inspection frame cannot change the runner.
    frame.players[0].x = 0
    frame.world.seed = -1
  }})
  assert.equal(result.ok,true)
  assert.deepEqual(ticks,[1,2,3,4,5,6,7,8,9])
  assert.equal(result.inputs,18)
  assert.equal(result.events,2)
  assert.equal(result.actions,2)
  assert.equal(result.leaves,2)
  assert.match(formatReport(result),/^PASS  1 room · 2 players · 9 ticks/)
  assert.deepEqual(verifyReplay(sample,game),result)
})

test('browser and CLI entry points agree on clean play, scoring and changed movement', () => {
  const altered = {...game,move(p,input,dt) { game.move(p,input,dt); p.x += 1 }}
  for (const rules of [game,makeRules(2),altered])
    assert.deepEqual(verifyText(original,rules),verifyReplay(sample,rules))
  const score = verifyText(original,makeRules(2))
  assert.equal(score.ok,false)
  assert.deepEqual(score.divergence,{
    room:'3G94U4N', tick:7, hook:'tick', path:'players[1].score', expected:1, actual:2
  })
  const {divergence:d} = verifyReplay(sample,altered)
  assert.equal(d.hook,'move')
  assert.equal(d.player,'p1')
  assert.equal(d.path,'players[0].x')
  assert.equal(d.tick,1)
  assert.equal(d.actual,d.expected+1)
})

test('changes to named actions and emitted events surface on their original hooks', () => {
  const missing = verifyReplay(sample,{...game,action() {}})
  assert.equal(missing.divergence.hook,'action')
  assert.equal(missing.divergence.tick,0)
  const renamed = verifyReplay(sample,{...game,tick(ctx) {
    game.tick({...ctx,emit:(_,data) => ctx.emit('changed',data)})
  }})
  assert.equal(renamed.divergence.path,'events[0].name')
  assert.equal(renamed.divergence.expected,'spark')
  assert.equal(renamed.divergence.actual,'changed')
})

test('a new two-client race can be captured and checked against the same rules', async t => {
  const path = join(workspace(t),'live.bwr')
  const result = await captureExample(path)
  assert.equal(result.ok,true)
  assert.equal(result.players,2)
  assert.ok(result.events >= 2)
  assert.throws(() => createRecorder(path),{code:'EEXIST'})
  assert.deepEqual(verifyReplay(path,game),result)
})

test('real sessions preserve independent rooms, resets, reconnects, timeouts, names and slot reuse', async t => {
  const path = join(workspace(t),'sessions.bwr')
  const server = createServer()
  const tape = createRecorder(path)
  const hub = attachGame(server,game,{record:tape.record,allowTools:true,inputTimeoutTicks:3})
  const clients = []
  const secrets = ['private-admission-value']
  try {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    async function joinRoom(name,room) {
      const url = 'ws://127.0.0.1:' + server.address().port + '/wire'
      const wire = new Wire({url,name,room,auth:secrets[0]})
      clients.push(wire)
      const welcomed = next(wire,'welcome')
      wire.connect()
      secrets.push((await welcomed).token)
      return wire
    }
    const a = await joinRoom('Aster')
    const b = await joinRoom('Violet',a.room)
    const c = await joinRoom('Amber')
    assert.notEqual(a.room,c.room)
    a.command('rename',{name:'Aster II'})
    c.command('reset')
    const ack = a.input(.25,-.5,42)
    const input = await next(a,'frame',frame => frame.players[0].ack === ack)
    await next(a,'frame',frame => frame.tick >= input.tick+6)
    const away = next(a,'frame',frame => frame.players.some(p => p.id===b.id && !p.connected))
    const rejoined = next(b,'welcome')
    assert.ok(b.interrupt())
    await away
    await rejoined
    await next(a,'frame',frame => frame.players.some(p => p.id===b.id && p.connected))
    b.close()
    await next(a,'frame',frame => frame.players.some(p => p.id===b.id && !p.connected))
    hub.rooms.get(a.room).members.get(b.id).expires = 0
    await next(a,'frame',frame => frame.players.length === 1)
    const replacement = await joinRoom('Indigo',a.room)
    assert.notEqual(replacement.id,b.id)
    await next(replacement,'frame')
  } finally {
    for (const client of clients) client.close()
    await hub.close()
    server.close()
    tape.close()
  }
  assert.equal(tape.error,null)
  const data = readFileSync(path,'utf8')
  for (const secret of secrets) assert.ok(!data.includes(secret))
  assert.doesNotMatch(data,/"(auth|token|socket|credentials|headers)"/)
  const records = rows(data)
  const members = records.filter(r => r.hook==='tick').flatMap(r => r.members)
  assert.ok(members.some(m => m.connected === false && !m.input))
  assert.ok(members.some(m => m.input?.buttons === 42 && m.name==='Aster II'))
  assert.ok(members.some(m => m.ack === 1 && m.input?.buttons === 0))
  assert.equal(records.find(r => r.info?.name === 'Indigo').info.index,1)
  assert.equal(records.filter(r => r.hook === 'world').length,3)
  const result = verifyReplay(path,game)
  assert.equal(result.ok,true)
  assert.equal(result.rooms,2)
  assert.equal(result.players,4)
  assert.equal(result.peakPlayers,2)
})

test('a bad capture cannot evaluate a script or smuggle credentials', t => {
  const path = join(workspace(t),'invalid.bwr')
  const errors = []
  const tape = createRecorder(path,{onError:e => errors.push(e)})
  const rules = tape.record(game,'TEST')
  rules.world('TEST')
  rules.action({players:[],player:{id:'p1'},world:{}},'noop',{payload:{accessToken:'hidden'}})
  tape.close()
  assert.equal(errors.length,1)
  assert.doesNotMatch(readFileSync(path,'utf8'),/hidden/)
  assert.throws(() => verifyReplay(path,game),/Incomplete replay/)

  const mutate = fn => {
    const data = rows(original)
    fn(data)
    return encode(data)
  }
  for (const invalid of [
    original.slice(0,-1), original.split('\n').slice(0,-2).join('\n')+'\n',
    '{"format":"unknown"}\n', 'x\n', ' '.repeat(524289)+'\n',
    mutate(r => {r[0].version = 999}),
    mutate(r => {r[1].module = './untrusted.mjs'}),
    mutate(r => {r[2].info.token = 'private'}),
    mutate(r => {r[3].info.index = -1}),
    mutate(r => {r[4].name = '()=>{}'}),
    mutate(r => {r[6].members[0].input.y = 4}),
    mutate(r => {r[7].tick++}),
    mutate(r => {r[8].members.pop()}),
    mutate(r => {r.at(-1).end++}),
    original.replace('"goal":12','"__proto__":{"hidden":true},"goal":12')
  ]) assert.throws(() => verifyText(invalid,game))
})

test('CLI exits zero on match and nonzero on a different trusted game or truncated capture', t => {
  const dir = workspace(t)
  const url = pathToFileURL(join(root,'template/game.mjs')).href
  writeFileSync(join(dir,'game.mjs'),'import { makeRules } from '+JSON.stringify(url)+'\nexport default makeRules(2)\n')
  function replay(path,folder,json=false) {
    const args = ['cli.mjs','replay',path,'--game',folder]
    if (json) args.push('--json')
    return spawnSync(process.execPath,args,{cwd:root,encoding:'utf8',windowsHide:true,timeout:10000})
  }
  const pass = replay(sample,'template')
  assert.equal(pass.status,0,pass.stderr)
  assert.match(pass.stdout,/^PASS/)
  const mismatch = replay(sample,dir,true)
  assert.equal(mismatch.status,1)
  assert.deepEqual(JSON.parse(mismatch.stdout),verifyText(original,makeRules(2)))
  const unfinished = join(dir,'unfinished.bwr')
  writeFileSync(unfinished,original.slice(0,-4))
  const bad = replay(unfinished,'template')
  assert.equal(bad.status,1)
  assert.match(bad.stderr,/Incomplete replay/)
})

test('a hook failure never becomes a green partial recording or exposes exception text', t => {
  const dir = workspace(t)
  const path = join(dir,'broken.bwr')
  const broken = {...game,tick(){ throw new TypeError('private debugging details') }}
  const result = verifyReplay(sample,broken)
  assert.equal(result.ok,false)
  assert.equal(result.divergence.hook,'tick')
  assert.equal(result.divergence.tick,1)
  assert.equal(result.divergence.actual,'TypeError')
  assert.doesNotMatch(formatReport(result),/private debugging/)

  const tape = createRecorder(path,{onError:() => {}})
  const rules = tape.record(broken,'LOOP')
  const world = rules.world('LOOP')
  assert.throws(() => rules.tick({tick:1,world,players:[],emit(){}}),TypeError)
  tape.close()
  assert.match(tape.error.message,/Game hook failed/)
  assert.throws(() => verifyReplay(path,game),/Incomplete replay/)
})

test('UTF-8 records spanning read buffers keep targeted events, data and order', t => {
  const path = join(workspace(t),'unicode.bwr')
  const tape = createRecorder(path)
  const rule = {
    world:() => ({banner:'青'.repeat(30000)}),
    move(p,input) { p.x += input.x },
    spawn:() => ({x:0}),
    tick({players,emit,tick}) {
      const event = {tick,value:players[0].x}
      emit('personal',event,'p1')
      event.value = 'later mutation'
    }
  }
  const room = 'ROOM'
  const live = tape.record(rule,room)
  const world = live.world(room)
  const info = {id:'p1',name:'月',bot:false,index:0}
  const p = {...live.spawn(info), id:info.id, name:info.name, connected:true, ack:1}
  for (let tick=1; tick<=8; tick++) {
    live.move(p,{x:0.5,y:0,buttons:0},1/60)
    live.tick({tick,players:[p],world,room,dt:1/60,emit(){}})
  }
  tape.close()
  const text = readFileSync(path,'utf8')
  assert.ok(Buffer.byteLength(text)>524288)
  const result = verifyReplay(path,rule)
  assert.equal(result.events,8)
  assert.deepEqual(result,verifyText(text,rule))
  const changed = {...rule,tick(ctx) {
    rule.tick({...ctx,emit:(name,data) => ctx.emit(name,data)})
  }}
  assert.equal(verifyReplay(path,changed).divergence.path,'events[0].to')
})

test('the development host records quantized input after latency and finishes the file on close', async t => {
  const path = join(workspace(t),'dev.bwr')
  const options = {folder:join(root,'template'),port:0,record:path}
  await assert.rejects(startGame({...options,dev:false}),/development/)
  const app = await startGame(options)
  let pilot
  try {
    pilot = await connectGame({url:app.url.replace('http','ws')+'/wire',name:'Aster',move:game.move})
    assert.ok(pilot.simulate({latency:60}))
    pilot.input(.3,-.1,235)
    await new Promise((resolve,reject) => {
      const timeout = setTimeout(() => reject(new Error('No gameplay frame')),3500)
      pilot.on('frame',frame => {
        if (frame.players[0].ack > 0 && frame.players[0].x > 118) {
          clearTimeout(timeout)
          resolve()
        }
      })
    })
  } finally {
    pilot?.close()
    await app.close()
  }
  const ticks = rows(readFileSync(path,'utf8')).filter(r => r.hook==='tick')
  const firstApplied = ticks.find(row => row.members[0].input?.buttons === 235)
  assert.ok(firstApplied)
  assert.ok(Math.abs(firstApplied.members[0].input.x - .3) < .001)
  assert.ok(verifyReplay(path,game).ok)
})

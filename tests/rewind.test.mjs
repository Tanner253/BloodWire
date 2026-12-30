import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { attachGame } from '../game.mjs'
import { connectGame } from '../web/client.js'
import { makeCore } from '../web/core.js'
import { createRewind } from '../web/rewind.js'

const bytes = readFileSync(new URL('../web/wirecore.wasm',import.meta.url))
const module = new WebAssembly.Module(bytes)
const core = makeCore(module)
const body = (id,x,y=0,radius=1,z=0) => ({id,x,y,z,radius})
const player = body('p',0)
const target = body('t',10)
const shot = (tick,seq=1,more={}) => ({shooter:'p',seq,tick,dx:1,dy:0,...more})
const close = (a,b) => assert.ok(Math.abs(a-b) < 1e-8, a+' vs '+b)
const denied = (result,reason) => assert.deepEqual(result,{ok:false,reason})

test('compiled Blood matches the native ray vectors, including the last staging slot', () => {
  assert.deepEqual(WebAssembly.Module.imports(module),[])
  assert.ok(WebAssembly.Module.exports(module).some(e => e.name === 'bw_raycast'))
  const bodies = [
    player, body('edge',30,0,2,2), body('near',16,0,4), body('next',15),
    {...body('wall',-10,0,5),blocker:true},
  ]
  const cast = list => core.castRay(player,{x:8,y:0},30,list,0)
  assert.deepEqual(cast(bodies),{index:2,distance:12})
  assert.deepEqual(cast(bodies.slice(0,2)),{index:1,distance:30})
  assert.deepEqual(cast([player,target,{...body('cover',12,0,3),blocker:true}]),{index:2,distance:9})
  const full = Array.from({length:256},(_,i) => body(String(i),20,20))
  full[255] = target
  const tape = Buffer.concat(Array.from({length:4096},(_,i) => core.pack(i+1,0,0,i%2)))
  assert.deepEqual(cast(full),{index:255,distance:9})
  assert.equal(core.inspectTape(tape).count,4096)
  assert.deepEqual(cast(full),{index:255,distance:9})
  assert.throws(()=>cast([...full,target]),RangeError)
  assert.equal(core.castRay(player,{x:0,y:0},20,[target]),null)
  assert.equal(core.castRay(player,{x:1,y:Infinity},20,[target]),null)
})

test('authoritative past position overrides client claims and mutable game objects', () => {
  const history = createRewind(bytes,{maxDistance:20})
  const source = [{...player},{...target}]
  history.record(100,source)
  source[0].x = 4
  source[1].y = 8
  history.record(105,source)
  const result = history.shoot(shot(100,1,{origin:{x:99},id:'other',maxDistance:1}))
  assert.deepEqual(result,{ok:true,kind:'hit',id:'t',tick:100,ageTicks:5,distance:9,
    origin:{x:0,y:0,z:0},point:{x:9,y:0,z:0}})
  result.origin.x = 200
  assert.equal(history.shoot(shot(100,2)).distance,9)
  assert.deepEqual(history.shoot(shot(105,3)),{ok:true,kind:'miss',id:null,tick:105,ageTicks:0,
    distance:20,origin:{x:4,y:0,z:0},point:{x:24,y:0,z:0}})
  assert.equal(source[0].x,4)
})

test('moving cover uses the same historical tick, blocks ties and prevents shots from inside', () => {
  const history = createRewind(module)
  const wall = {...body('wall',12,0,3),blocker:true}
  history.record(0,[player,wall,target])
  history.record(1,[player,target,wall])
  history.record(2,[player,target,{...wall,x:0}])
  history.record(3,[player,target,{...wall,y:4}])
  for (const tick of [0,1,2]) {
    const result = history.shoot(shot(tick,tick+1))
    assert.equal(result.kind,'blocked')
    assert.equal(result.id,'wall')
    assert.equal(result.distance,tick===2?0:9)
  }
  assert.equal(history.shoot(shot(3,4)).kind,'hit')
  denied(history.shoot(shot(1,5,{shooter:'wall'})),'shooter')
})

test('3D positive roots, tangencies, range limits and extreme direction scales', () => {
  const history = createRewind(core,{maxDistance:8})
  history.record(0,[player,body('behind',0,-6,2,-8),body('off',0,5,1),body('aim',0,6,2,8)])
  const r = history.shoot(shot(0,1,{dx:0,dy:3,dz:4}))
  assert.equal(r.id,'aim')
  close(r.distance,8)
  close(r.point.y,4.8)
  close(r.point.z,6.4)
  history.record(1,[player,body('edge',8,1)])
  assert.equal(history.shoot(shot(1,2,{dx:Number.MIN_VALUE})).kind,'hit')
  assert.equal(history.shoot(shot(1,3,{dx:Number.MAX_VALUE})).distance,8)
  history.record(2,[player,body('inside',0,0,3)])
  assert.equal(history.shoot(shot(2,4)).distance,3)
  history.record(3,[player,body('beyond',9.001),body('behind',-2)])
  assert.equal(history.shoot(shot(3,5)).kind,'miss')
  // Naive |center|² - dot² loses this clear miss at large ranges.
  assert.equal(core.castRay(player,{x:1,y:0},1e9,[body('far',1e9,2,1)]),null)
})

test('bounded ring rejects gaps, future and stale ticks; policy can only tighten the window', () => {
  const history = createRewind(core,{maxRewindTicks:24})
  denied(history.shoot(shot(100)),'missing')
  for (let t=100;t<=220;t++) if (t!==204) history.record(t,[player,target])
  assert.equal(history.latestTick,220)
  denied(history.shoot(shot(221)),'future')
  denied(history.shoot(shot(204)),'missing')
  denied(history.shoot(shot(195,1,{allowedAgeTicks:999})),'stale')
  denied(history.shoot(shot(219,1,{allowedAgeTicks:0})),'stale')
  assert.equal(history.shoot(shot(196,1,{allowedAgeTicks:24})).ageTicks,24)
  history.clear()
  assert.equal(history.latestTick,null)
  history.record(0,[player])
  assert.equal(history.shoot(shot(0)).kind,'miss')
  const current = createRewind(core,{maxRewindTicks:0})
  current.record(4,[player])
  current.record(5,[player])
  denied(current.shoot(shot(4)),'stale')
  assert.equal(current.shoot(shot(5)).kind,'miss')
})

test('replay state is per room and shooter, counts misses and cover, and handles absent shooters', () => {
  const a = createRewind(core)
  const b = createRewind(core)
  const bodies = [player,target,{...body('wall',4),blocker:true}]
  a.record(1,bodies)
  b.record(1,bodies)
  assert.equal(a.shoot(shot(1,4)).kind,'blocked')
  denied(a.shoot(shot(1,4)),'replay')
  denied(a.shoot(shot(1,3)),'replay')
  assert.ok(a.shoot(shot(1,1,{shooter:'t',dx:-1})).ok)
  assert.ok(b.shoot(shot(1,4)).ok)
  assert.equal(a.shoot(shot(1,5,{dx:-1})).kind,'miss')
  denied(a.shoot(shot(1,5)),'replay')
  a.record(2,[target])
  denied(a.shoot(shot(1,6)),'shooter')
  a.record(3,bodies)
  denied(a.shoot(shot(1,6)),'shooter')
  denied(a.shoot(shot(3,5)),'replay')
  assert.ok(a.shoot(shot(3,0xffffffff)).ok)
  denied(a.shoot(shot(3,1)),'replay')
})

test('bad server records fail atomically; untrusted shots return typed rejections', () => {
  for (const options of [{maxBodies:0},{maxBodies:257},{maxDistance:Infinity},{maxDistance:-1},
    {maxRewindTicks:-1},{maxRewindTicks:25},{maxRewindTicks:2.5}]) {
    assert.throws(()=>createRewind(core,options),RangeError)
  }
  const history = createRewind(core,{maxBodies:2})
  history.record(4,[player,target])
  for (const bodies of [[player,player],[player,target,body('b',1)],[body('b',NaN)],
    [body('x',0,0,0)],[body('',1)],[{...player,z:null}],[{...player,blocker:1}],[null]]) {
    assert.throws(()=>history.record(5,bodies))
  }
  for (const tick of [-1,3,4,5.1,NaN,Number.MAX_SAFE_INTEGER+1]) {
    assert.throws(()=>history.record(tick,[]),RangeError)
  }
  assert.equal(history.latestTick,4)
  denied(history.shoot(null),'invalid')
  for (const fields of [{seq:0},{seq:1.1},{seq:0x100000000},{tick:'4'},{tick:-1},{dx:0},
    {dy:null},{dz:NaN},{dy:Infinity},{dx:'1'},{shooter:{}},{allowedAgeTicks:-1}]) {
    denied(history.shoot(shot(4,1,fields)),'invalid')
  }
  denied(history.shoot(shot(4,1,{shooter:'fake'})),'shooter')
  assert.equal(history.shoot(shot(4)).kind,'hit')
})

test('two live clients cannot forge shooter identity, range or origin in game actions', async t => {
  const server = createServer()
  const rooms = new WeakMap()
  const hub = attachGame(server,{
    world() {
      const world = {}
      rooms.set(world,createRewind(core,{maxRewindTicks:24,maxDistance:12}))
      return world
    },
    spawn:({index})=>({x:index*10,y:0,radius:1}),
    move(){},
    tick({world,players,tick}) { rooms.get(world).record(tick,players) },
    action({player,world,emit},name,data) {
      if (name!=='fire') return
      const {seq,tick,dx,dy} = data
      emit('shot',rooms.get(world).shoot({shooter:player.id,seq,tick,dx,dy}),player.id)
    },
  })
  const clients = []
  t.after(async () => {
    for (const c of clients) c.close()
    await hub.close()
    server.close()
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const url = 'ws://127.0.0.1:'+server.address().port+'/wire'
  const a = await connectGame({url,name:'first'})
  clients.push(a)
  const b = await connectGame({url,room:a.room,name:'second'})
  clients.push(b)
  function next(name,match) {
    return new Promise((resolve,reject)=>{
      const timeout = setTimeout(()=>{off();reject(Error('Timed out waiting for '+name))},3500)
      const off = a.on(name,value=>{
        if (!match(value)) return
        clearTimeout(timeout)
        off()
        resolve(value)
      })
    })
  }
  const {tick} = await next('frame',f=>f.players.length===2)
  const event = next('event',e=>e.name==='shot')
  a.action('fire',{seq:1,tick,dx:1,dy:0,shooter:b.id,origin:{x:100},maxDistance:1})
  const {data} = await event
  assert.equal(data.id,b.id)
  assert.equal(data.origin.x,0)
  assert.equal(data.distance,9)
})

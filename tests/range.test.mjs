import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {makeCore} from '../web/core.js'
import {createRewind} from '../web/rewind.js'
import {compare,target,validShot} from '../examples/range/public/rules.js'
import game from '../examples/range/game.mjs'
const core=makeCore(readFileSync(new URL('../web/wirecore.wasm',import.meta.url)))
const shot={...target(216),seq:1,tick:216}

test('the same ray misses on arrival but hits the old drone, or expires beyond 200 ms',()=>{
  const report=compare(createRewind,core,shot,9)
  assert.equal(report.current,'miss')
  assert.equal(report.rewound,'hit')
  assert.equal(compare(createRewind,core,shot,0).current,'hit')
  assert.equal(compare(createRewind,core,shot,12).rewound,'hit')
  assert.equal(compare(createRewind,core,shot,13).rewound,'stale')
  assert.equal(compare(createRewind,core,{...shot,x:0},9).rewound,'miss')
  assert.equal(validShot('fire',{...shot,x:Infinity}),false)
})

test('a seat can score only once per shot, including after reconnect',()=>{
  const player={...game.spawn(),id:'p1',connected:true}
  const events=[]
  const ctx={players:[player],world:game.world(),player,emit:(name,data)=>events.push({name,data})}
  for(let tick=210;tick<=225;tick++)game.tick({...ctx,tick})
  const act=shot=>game.action({...ctx,tick:225},'fire',shot)
  act(shot)
  assert.equal(player.score,1)
  act(shot)
  assert.equal(events.at(-1).data.reason,'replay')
  player.connected=false
  game.tick({...ctx,tick:226})
  player.connected=true
  game.tick({...ctx,tick:227})
  act(shot)
  act({...shot,seq:2})
  assert.equal(events.at(-1).data.reason,'missing')
  assert.equal(player.score,1)
})

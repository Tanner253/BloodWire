import {readFileSync} from 'node:fs'
import {makeCore} from '../../web/core.js'
import {createRewind} from '../../web/rewind.js'
import {createLane,validShot,target} from './public/rules.js'

const core=makeCore(readFileSync(new URL('../../web/wirecore.wasm',import.meta.url)))
const lanes=new WeakMap()
export default {
  capacity:8,
  world:()=>({drone:target(0)}),
  spawn:()=>({score:0,shots:0,lastSeq:0}),
  move(){},
  validateAction:validShot,
  tick({players,world,tick}){
    world.drone=target(tick)
    for(const player of players){
      if(!player.connected){lanes.delete(player);continue}
      if(!lanes.has(player))lanes.set(player,createLane(createRewind,core))
      lanes.get(player).record(tick)
    }
  },
  action({player,emit,tick},name,shot){
    if(!validShot(name,shot))return
    // Never grant a second point for an old shot, even after a reconnect.
    const result=shot.seq<=player.lastSeq?{error:'replay'}:lanes.get(player)?.fire(shot)??{error:'missing'}
    if(result.error){
      emit('rejected',{seq:shot.seq,reason:result.error,tick},player.id)
      return
    }
    player.lastSeq=shot.seq
    player.shots++
    if(result.rewound==='hit')player.score++
    emit('shot',{id:player.id,...result})
  }
}

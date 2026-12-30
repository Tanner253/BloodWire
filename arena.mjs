// Example game adapter. Room membership, impairment and transport live in hub.mjs.
const palette = ['#ff6256','#43dcee','#ac8bff','#ffbf57','#6bf2a6','#fc88d6','#769dff','#e8ee7d']
const spawn = [[560,365, -.42],[825,210,2.5],[345,222,.3],[880,522,-2.3],
  [380,515,-.6],[195,345,.2],[1000,335,3.1],[565,562,-1]]
const names = ['Vega','Orbit','Nova','Comet','Io','Echo','Juno','Zen']
const round = n=>Math.round(n*100)/100
export function arena({core}) {
  let pickups, next, seed, cycle
  const pilots = new Map()
  function random() {
    seed = (Math.imul(seed,1664525)+1013904223) >>> 0
    return seed / 4294967296
  }
  function crystals() {
    next=1; seed=8159; cycle=0
    pickups=[[255,212],[685,174],[480,533],[1010,408],[678,466],[394,357],[901,602]]
      .map(([x,y])=>({x,y,id:next++}))
  }
  function place(slot,id,bot,name) {
    const [x,y,angle]=spawn[slot]
    return {slot,id,x,y,vx:0,vy:0,angle,score:0,color:palette[slot],bot,
      name:bot?names[slot]:name, goal:null}
  }
  crystals()
  return {
    join({id,bot,name}) {
      const slot = spawn.findIndex((_,s)=>![...pilots.values()].some(p=>p.slot===s))
      pilots.set(id,place(slot,id,bot,name))
    },
    leave(id) {pilots.delete(id)},
    reset() {
      crystals()
      for (const p of pilots.values()) pilots.set(p.id,place(p.slot,p.id,p.bot,p.name))
    },
    step(tick, members) {
      cycle++
      for (const p of pilots.values()) {
        const m=members.get(p.id)
        p.name=m.bot?p.name:m.name
        if (p.bot) {
          if(!p.goal || Math.hypot(p.x-p.goal.x,p.y-p.goal.y)<12 || cycle%310===0) {
            const opening={1:{x:1080,y:320},2:{x:124,y:150},3:{x:770,y:630}}
            p.goal = cycle===1&&opening[p.slot] ? opening[p.slot] : random() < .56
              ? pickups[Math.floor(random()*pickups.length)]
              : {x:125+random()*950,y:110+random()*500}
          }
          core.bot(p,p.goal,.30+p.slot*.027)
        } else {
          core.drive(p,m.x,m.y,tick-m.applied)
        }
        for(let i=0;i<pickups.length;i++) {
          if (!core.collects(p,pickups[i])) continue
          p.score++
          let target
          for(let j=0;j<25;j++) {
            target={x:Math.round(85+random()*1030),y:Math.round(105+random()*520),id:next}
            if([...pickups,...pilots.values()].every(b=>Math.hypot(target.x-b.x,target.y-b.y)>98)) break
          }
          next++
          pickups[i]=target
        }
      }
    },
    snapshot(members) {
      return {pickups, players:[...pilots.values()].map(p=>{
        const m=members.get(p.id)
        return {id:p.id,name:p.name,color:p.color,bot:p.bot,x:round(p.x),y:round(p.y),
          vx:round(p.vx),vy:round(p.vy),angle:round(p.angle),score:p.score,
          ack:m.seq,connected:m.bot||!!m.ws}
      })}
    }
  }
}

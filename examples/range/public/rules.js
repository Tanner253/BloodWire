// Server rules shared with the isolated, browser-only training range.
// Every pilot looks down the same lane. There are no client-owned hitboxes.
export const limit = 12
export const gun = Object.freeze({ id:'gun', x:480, y:518, z:-840, radius:1 })
export function target(tick) {
  const angle = (tick % 216) * Math.PI / 108
  return { id:'drone', x:480+310*Math.sin(angle), y:244+53*Math.sin(angle*2+.4), z:0, radius:38 }
}
export function validShot(name,shot){
  return name==='fire' && Number.isSafeInteger(shot?.seq) && shot.seq>0 && shot.seq<=0xffffffff &&
    Number.isSafeInteger(shot.tick) && shot.tick>=0 &&
    Number.isFinite(shot.x) && shot.x>=0 && shot.x<=960 && Number.isFinite(shot.y) && shot.y>=0 && shot.y<=540
}
export function createLane(createRewind,core) {
  // Separate histories keep the comparison independent. A real game needs only
  // the first history. Neither ray can move the live target or change the clock.
  const past = createRewind(core,{maxRewindTicks:limit,maxBodies:2,maxDistance:1500})
  const now = createRewind(core,{maxRewindTicks:0,maxBodies:2,maxDistance:1500})
  let last = -Infinity
  return {
    record(tick) {
      const bodies=[gun,target(tick)]
      past.record(tick,bodies)
      now.record(tick,bodies)
    },
    fire(shot) {
      if(!validShot('fire',shot))return {error:'invalid'}
      const tick=now.latestTick
      if(tick===null)return {error:'missing'}
      if(tick-last<8)return {error:'cooldown'}
      const ray={shooter:gun.id,seq:shot.seq,tick:shot.tick,dx:shot.x-gun.x,dy:shot.y-gun.y,dz:-gun.z}
      const checked=past.shoot(ray)
      if(!checked.ok && checked.reason!=='stale')return {error:checked.reason}
      const arrival=now.shoot({...ray,tick})
      if(!arrival.ok)return {error:arrival.reason}
      last=tick
      return {tick,shotTick:shot.tick,x:shot.x,y:shot.y,seq:shot.seq,
        current:arrival.kind,rewound:checked.ok?checked.kind:'stale'}
    }
  }
}
export function compare(createRewind,core,shot,delayTicks) {
  if(!validShot('fire',shot)||!Number.isInteger(delayTicks)||delayTicks<0||delayTicks>24||
    !Number.isSafeInteger(shot.tick+delayTicks)) throw RangeError('Invalid shot')
  const lane=createLane(createRewind,core)
  for(let i=0;i<=delayTicks;i++)lane.record(shot.tick+i)
  return lane.fire(shot)
}

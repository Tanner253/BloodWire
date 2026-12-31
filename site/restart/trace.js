// Shared by the web inspector and the film. Positions and counters always come
// from observed states. In particular, there is no interpolation across a cut.
export function restartTrace(data) {
  const check = (ok,why) => { if(!ok) throw Error('Invalid restart capture · '+why) }
  const time = n => Number.isFinite(n) && n>=0
  const count = n => Number.isSafeInteger(n) && n>=0
  check(['ws','wss'].includes(data.transport) && ['SIGKILL','SIGTERM'].includes(data.mode),'transport or stop mode')
  check(data.players===2 && Array.isArray(data.frames) && data.frames.length>0,'two-player trace required')
  check(time(data.cutMs) && time(data.offlineMs) && time(data.recoveryMs),'timings')
  const ids = data.before.players.map(p=>p.id)
  check(new Set(ids).size===2 && ids.every(id=>/^p\d+$/i.test(id)),'player IDs')
  function snapshot(frame) {
    check(count(frame.tick) && frame.players.length===2,'tick or roster')
    const players=ids.map(id=>{
      const p=frame.players.find(p=>p.id===id)
      check(p && time(p.x) && p.x<=960 && time(p.y) && p.y<=480 && count(p.ack) && count(p.score),'player state')
      return {id,x:p.x,y:p.y,ack:p.ack,score:p.score}
    })
    return {tick:frame.tick,players}
  }
  const phases=['before','restored','after']
  const [before,restored,after]=phases.map(name=>snapshot(data[name]))
  check(restored.tick>=before.tick && after.tick>=restored.tick,'summary ticks')
  for (const [i,a] of before.players.entries()) {
    const b=restored.players[i], c=after.players[i]
    check(a.score===b.score && a.x===b.x && a.y===b.y,'restored scores or positions differ')
    check(c.ack>b.ack,'both players need fresh acknowledged input')
  }
  check(after.players.some((p,i)=>p.x!==restored.players[i].x || p.y!==restored.players[i].y),'no new movement')
  let previousMs=-1,previousTick=-1
  const frames=data.frames.map(f=>{
    check(time(f.ms) && f.ms>=previousMs && f.tick>=previousTick && phases.includes(f.phase),'snapshot sequence')
    previousMs=f.ms
    previousTick=f.tick
    return {...snapshot(f),ms:f.ms,phase:f.phase}
  })
  const transport=data.transport==='wss'?'WSS / PUBLIC INTERNET':'WS / LOCAL'
  return {before,restored,after,frames,transport,mode:data.mode,cutMs:data.cutMs,
    offlineMs:data.offlineMs,recoveryMs:data.recoveryMs}
}

export function drawBoard(ctx,state,history=[],t=0) {
  const c=ctx, tau=Math.PI*2
  const ink=['#ff5c49','#63dfef']
  const box=(x,y,w,h,fill)=>{c.fillStyle=fill;c.fillRect(x,y,w,h)}
  function line(x,y,x2,y2,color,w=1) {
    c.strokeStyle=color
    c.lineWidth=w
    c.beginPath()
    c.moveTo(x,y)
    c.lineTo(x2,y2)
    c.stroke()
  }
  function ring(x,y,radius,color,stroke=1) {
    c.beginPath()
    c.arc(x,y,radius,0,tau)
    c.strokeStyle=color
    c.lineWidth=stroke
    c.stroke()
  }
  function halo(x,y,r,color) {
    const gradient=c.createRadialGradient(x,y,0,x,y,r)
    gradient.addColorStop(0,color+'55')
    gradient.addColorStop(.48,color+'16')
    gradient.addColorStop(1,color+'00')
    box(x-r,y-r,r*2,r*2,gradient)
  }
  c.save()
  c.beginPath()
  c.rect(0,0,960,480)
  c.clip()
  box(0,0,960,480,'#0e0e12')
  halo(65,350,560,'#531921')
  halo(945,120,490,'#103540')
  for(let x=0;x<=960;x+=40)line(x,0,x,480,'#ceb7ae11')
  for(let y=0;y<=480;y+=40)line(0,y,960,y,'#ceb7ae11')
  for(let x=0;x<=960;x+=40)for(let y=0;y<=480;y+=40)box(x-1,y-1,2,2,'#f0c6b641')
  c.setLineDash([5,9])
  line(480,0,480,480,'#e5c4be56')
  line(0,240,960,240,'#e5c4be40')
  ring(480,240,104,'#e5c4be58')
  c.setLineDash([])
  for (const radius of [71,76]) ring(480,240,radius,'#e5c4be4d',1.5)
  c.fillStyle='#a5999b35'
  c.beginPath()
  for (const [x,y] of [[485,197],[454,245],[478,245],[469,283],[510,231],[486,231],[485,197]]) c.lineTo(x,y)
  c.fill()
  for (let i=0;i<2;i++) {
    const color=ink[i], x=i===0?14:946,sign=i===0?1:-1
    for(const y of [14,466]) {
      line(x,y,x+sign*190,y,color,3)
      line(x,y,x,y+(y===14?62:-62),color,3)
    }
    for(let j=0;j<14;j++)box(x-2,184+j*8,5,3,color+'8c')
    const p=state.players[i]
    const trail=history.slice(-14).filter(f=>f.tick<state.tick).map(f=>f.players[i])
    trail.push(p)
    for(let j=1;j<trail.length;j++){
      const previous=trail[j-1],current=trail[j]
      c.globalAlpha=.1+.62*j/trail.length
      line(previous.x,previous.y,current.x,current.y,color,1+6*j/trail.length)
    }
    c.globalAlpha=1
    halo(p.x,p.y,105,color)
    c.save()
    c.translate(p.x,p.y)
    ring(0,0,32+2*Math.sin(t*3+i),color+'91',1.5)
    ring(0,0,24,'#060609',6)
    ring(0,0,22,color,3)
    c.shadowColor=color
    c.shadowBlur=12
    const last=trail.findLast(q=>Math.hypot(q.x-p.x,q.y-p.y)>.02)
    c.rotate(last?Math.atan2(p.y-last.y,p.x-last.x):i*Math.PI)
    c.fillStyle=color
    c.beginPath()
    for (const [x,y] of [[16,0],[-10,-13],[-5,0],[-10,13]]) c.lineTo(x,y)
    c.fill()
    c.restore()
    const other=state.players[1-i]
    const flip=Math.abs(p.x-other.x)<60 && Math.abs((p.y-51)-other.y)<50
    const tx=Math.min(930,Math.max(30,p.x)),ty=p.y<71 || (flip && p.y<410)?p.y+55:p.y-51
    box(tx-26,ty-15,52,30,'#09080a')
    c.textAlign='center'
    c.fillStyle=color
    c.font='700 22px OpenMono, monospace'
    c.fillText(p.id.toUpperCase(),tx,ty+8)
  }
  c.restore()
}

export function captions(r) {
  const score=r.before.players.map(p=>p.score).join(' to ')
  const ms=value=>Number(value.toFixed(1))+' ms'
  return [
    [0,2.65,'[Instrumental music]\nTwo players. Can their match survive a host restart?'],
    [2.65,6.2,'Spark Rush at tick '+r.before.tick+'.\nThe score is '+score+'.'],
    [6.2,9.8,'[Impact] '+r.mode+'. First disconnect to\nboth welcome messages took '+ms(r.offlineMs)+'.'],
    [9.8,14.3,'At tick '+r.restored.tick+' both seats are back.\nTheir scores and positions match.'],
    [14.3,17.6,'Both clients verified movement\n'+ms(r.recoveryMs)+' after the first disconnect.'],
    [17.6,19.9,'That time includes a deliberate pause\nbefore sending movement.'],
    [19.9,24,'Keep the recovery key separate.\nSet a persistent directory and a game version.'],
  ]
}

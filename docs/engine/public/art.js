// Rendering stays separate from simulation. All coordinates are in game units.
import { width, height } from './move.js'

const tau = Math.PI * 2

function disk(c, x, y, r, color) {
  c.beginPath()
  c.arc(x, y, r, 0, tau)
  c.fillStyle = color
  c.fill()
}

function glow(c, x, y, r, color, strength) {
  const g = c.createRadialGradient(x,y,0,x,y,r)
  g.addColorStop(0,color)
  g.addColorStop(1,color+'00')
  c.save()
  c.globalAlpha *= strength
  c.fillStyle = g
  c.fillRect(x-r, y-r, r*2, r*2)
  c.restore()
}

function box(c, x, y, w, h, r, fill, stroke) {
  c.beginPath()
  c.roundRect(x,y,w,h,r)
  if (fill) { c.fillStyle = fill; c.fill() }
  if (stroke) { c.strokeStyle = stroke; c.stroke() }
}

function bolt(c, x, y, scale, color) {
  c.save()
  c.translate(x,y)
  c.scale(scale,scale)
  c.beginPath()
  c.moveTo(0,-11)
  c.lineTo(8,-11)
  c.lineTo(1,-2)
  c.lineTo(7,-2)
  c.lineTo(-6,12)
  c.lineTo(-2,2)
  c.lineTo(-9,2)
  c.closePath()
  c.fillStyle = color
  c.fill()
  c.restore()
}

// Bake the floor and neon rails once at display resolution.
function floor(c) {
  c.fillStyle = '#090e20'
  c.fillRect(0,0,width,height)
  glow(c,105,20,460,'#173a69',.48)
  glow(c,810,440,540,'#4c246f',.38)
  glow(c,480,240,370,'#15356b',.25)
  c.lineWidth = 1
  for (let x=0; x<width; x+=40) for (let y=0; y<height; y+=40) {
    c.fillStyle = '#9baff407'
    c.fillRect(x+1,y+1,38,38)
    c.fillStyle = '#95b1fb30'
    c.fillRect(x-1,y-1,2,2)
  }
  c.strokeStyle = '#6784cc38'
  c.setLineDash([5,9])
  c.beginPath()
  c.moveTo(480,18); c.lineTo(480,462)
  c.moveTo(18,240); c.lineTo(942,240)
  c.stroke()
  c.setLineDash([])
  for (const r of [71,76,106]) {
    c.beginPath()
    c.arc(480,240,r,0,tau)
    c.stroke()
  }
  disk(c,480,240,70,'#161c39')
  bolt(c,480,240,3.1,'#293258')
  for (let i=0;i<60;i++) {
    const a = i*tau/60
    c.fillStyle = i%5 ? '#3c4775' : '#6071a2'
    c.fillRect(479+Math.cos(a)*82,239+Math.sin(a)*82,2,2)
  }
  box(c,12,12,936,456,23,null,'#678adf70')
  for (const sx of [1,-1]) for (const sy of [1,-1]) {
    c.save()
    c.translate(sx>0?0:width,sy>0?0:height)
    c.scale(sx,sy)
    const ink = sx === sy ? '#9168ff' : '#39cde7'
    glow(c,102,0,133,ink,.14)
    glow(c,0,102,133,ink,.14)
    c.lineWidth = 3
    c.strokeStyle = ink
    c.shadowColor = ink
    c.shadowBlur = 12
    c.beginPath()
    c.moveTo(6,132); c.lineTo(6,34); c.lineTo(34,6); c.lineTo(158,6)
    c.stroke()
    box(c,398,5,81,3,1,ink)
    box(c,5,199,3,40,1,ink)
    c.shadowBlur = 0
    c.strokeStyle = ink + '50'
    for (let i=0;i<6;i++) {
      c.beginPath()
      c.moveTo(168+i*9,10); c.lineTo(173+i*9,3)
      c.stroke()
    }
    c.restore()
  }
}

function spark(c, p, phase) {
  c.save()
  c.translate(p.x, p.y + 2*Math.sin(phase))
  glow(c,0,0,37,'#ffad24',.23 + .05*Math.cos(phase))
  disk(c,0,0,15,'#ffaf231c')
  disk(c,0,0,12,'#40273b')
  c.lineWidth = 1.3
  c.strokeStyle = '#ffb33b'
  c.stroke()
  c.shadowColor = '#ffb620'
  c.shadowBlur = 7
  bolt(c,0,0,.77,'#ffdf51')
  c.shadowBlur = 0
  bolt(c,-.4,-.8,.65,'#fff29f')
  const a = phase*.6
  disk(c,16*Math.cos(a),16*Math.sin(a),1.4,'#fff6bc')
  c.restore()
}

function pilot(c, p, phase, mine) {
  const color = p.color
  const dx = p.dx, dy = p.dy
  c.save()
  if (!p.connected) c.globalAlpha = .35
  c.translate(p.x,p.y)
  disk(c,0,7,19,'#02051498')
  c.translate(0,1.6*Math.sin(phase))

  c.save()
  c.rotate(Math.atan2(dy,dx))
  if (p.boost > 0) {
    const plume = c.createLinearGradient(-88,0,-13,0)
    plume.addColorStop(0,color+'00')
    plume.addColorStop(.82,color)
    plume.addColorStop(1,'#ffffff')
    box(c,-88,-5,78,10,5,plume)
    box(c,-65,-12,53,3,1,plume)
    box(c,-65,9,53,3,1,plume)
  }
  glow(c,-18,0,19,color,.52)
  c.fillStyle = color
  c.beginPath()
  c.moveTo(31,0); c.lineTo(23,-5); c.lineTo(23,5)
  c.fill()
  c.restore()

  glow(c,0,0,46,color,.29)
  disk(c,0,0,21,'#070b1c')
  disk(c,0,0,19,color)
  disk(c,0,0,17,'#192442')
  const shell = c.createLinearGradient(0,-17,0,17)
  shell.addColorStop(0,'#e8fdff')
  shell.addColorStop(.24,color)
  shell.addColorStop(1,'#13213f')
  disk(c,0,-1,16,shell)
  for (const side of [-1,1]) {
    box(c,side*17-4,-6,8,12,3,'#131a32')
    box(c,side*18-2,-4,4,8,2,color)
  }
  box(c,-14,-8,28,17,8,'#0a1026')
  box(c,-11,-6,22,5,3,'#233351')
  c.shadowColor = color
  c.shadowBlur = 7
  for (const eye of [-6,6]) box(c,eye-2+dx*2,-3+dy*2,4,7,2,color)
  c.shadowBlur = 0
  box(c,-4,11,8,2,1,color)
  c.font = 'bold 13px "Segoe UI", sans-serif'
  c.textAlign = 'center'
  c.lineWidth = 4
  c.lineJoin = 'round'
  c.strokeStyle = '#080b1c'
  const label = mine ? 'YOU' : p.name
  const x = Math.min(width-50-p.x,Math.max(50-p.x,0))
  c.strokeText(label,x,-28,96)
  c.fillStyle = color
  c.fillText(label,x,-28,96)
  c.restore()
}

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d')
  const background = document.createElement('canvas')
  const bursts = []

  function burst(data) {
    bursts.push({...data, start:performance.now()})
  }

  function draw(frame) {
    const scale = canvas.clientWidth * window.devicePixelRatio / width
    const w = Math.round(width*scale)
    if (!w) return
    if (background.width !== w || !background.ready) {
      canvas.width = background.width = w
      canvas.height = background.height = Math.round(height*scale)
      const bg = background.getContext('2d')
      bg.scale(scale,scale)
      floor(bg)
      background.ready = true
    }
    ctx.setTransform(1,0,0,1,0,0)
    ctx.drawImage(background,0,0)
    ctx.scale(scale,scale)
    if (!frame) return
    const t = frame.tick / 20
    frame.pickups.forEach((p,i) => spark(ctx,p,t + i*1.25))
    frame.players.forEach((p,i) => pilot(ctx,p,t+i,p.id===frame.myId))
    const now = performance.now()
    while (bursts.length && now - bursts[0].start > 440) bursts.shift()
    for (const b of bursts) {
      const f = Math.max(0,(now-b.start)/440)
      ctx.globalAlpha = 1-f
      for (let i=0;i<12;i++) {
        const angle = i*tau/12, radius = (i%2 ? 58 : 39)*Math.sqrt(f)
        disk(ctx,b.x+radius*Math.cos(angle),b.y+radius*Math.sin(angle),3-f*2,i%2 ? b.color : '#ffde66')
      }
      ctx.globalAlpha = 1
    }
  }
  return { draw, burst }
}

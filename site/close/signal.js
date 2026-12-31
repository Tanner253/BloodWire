// Decorative rendering of the payload count. The 1,024 cells fill toward the
// center, keeping a one-byte gap visible at the last split. Colors are symbolic.
const canvas = document.getElementById('signal')
const ctx = canvas.getContext('2d')
const cells = []
for (let row = 0; row < 32; row++) {
  for (let col = 0; col < 32; col++) {
    const x = (col - 15.5) / 12.6
    const y = (16 - row) / 11.5
    const core = (x*x + y*y - 1) ** 3 - x*x*y*y*y
    const light = Math.exp(-((x+.6)**2+(y-.68)**2)*13)
    const noise = Math.sin(row*289 + col*673)*.09
    const strength = Math.max(.08, Math.min(1, .48 + .22*y - .12*x + light*.47 + noise))
    cells.push({row,col,heart:core <= 0, strength, distance:x*x+y*y})
  }
}
cells.sort((a,b) => b.distance - a.distance)
const red = '255,62,48'
const mint = '99,255,190'
function glow(x,y,radius,color,alpha) {
  const g = ctx.createRadialGradient(x,y,0,x,y,radius)
  g.addColorStop(0,'rgba('+color+','+alpha+')')
  g.addColorStop(.25,'rgba('+color+','+alpha*.34+')')
  g.addColorStop(1,'rgba('+color+',0)')
  ctx.fillStyle = g
  ctx.fillRect(x-radius,y-radius,2*radius,2*radius)
}

function wire(side,span,cy,t,color,quiet) {
  ctx.save()
  ctx.scale(side,1)
  const y = (u,k) => (Math.sin(14*u + t*1.8 + k)*.47 + Math.cos(7*u - t + k*2)*.6) *
    Math.sin(u*Math.PI) * Math.min(span*.11,36) + k*3
  const steps = Math.max(24,Math.ceil(span/6))
  for (let i = -12; i <= 12; i++) {
    const k = i/11
    ctx.beginPath()
    for (let j=0;j<=steps;j++) ctx.lineTo(j/steps*span,cy+y(j/steps,k))
    ctx.strokeStyle = 'rgba('+color+','+(quiet ? .08 : i%8 === 0 ? .67 : .24)+')'
    ctx.stroke()
  }
  if (!quiet) {
    for (let i=0;i<13;i++) {
      const f = (i*.618 + t*(.2+.025*(i%5))) % 1
      const u = side === 1 ? f : 1-f
      const x = span*u
      const h = cy+y(u, (i%5-2)*.4)
      glow(x,h,13,color,.8)
      ctx.fillStyle = '#ffebcb'
      ctx.fillRect(x-1,h-1,2,2)
    }
  }
  ctx.restore()
}

export function draw(t, count, broken) {
  if (!ctx || !canvas.clientWidth) return
  const scale = Math.min(devicePixelRatio || 1, 2)
  const w = canvas.clientWidth
  const h = canvas.clientHeight
  const width = Math.round(w*scale), height = Math.round(h*scale)
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  ctx.setTransform(scale,0,0,scale,0,0)
  ctx.clearRect(0,0,w,h)
  const small = matchMedia('(max-width: 700px)').matches
  const cx = w*.5
  const cy = small ? 48+h*.5 : h*.5
  const size = small ? (h-100)*.91 : h*.9
  const cell = size/32
  const full = count === 1024
  const color = full ? mint : red
  const pulse = Math.max(0,Math.sin(t*4.7))**6 + .46*Math.max(0,Math.sin(t*4.7-1.35))**10
  ctx.fillStyle = '#ebbeaf25'
  for (let x = cx%19; x<w; x+=19) for (let y=cy%19; y<h; y+=19) ctx.fillRect(x,y,1,1)
  glow(cx,cy,size*.98,color,.18+pulse*.06)
  for (const side of [-1,1]) {
    ctx.save()
    const x = cx+side*size*.48
    ctx.translate(x,0)
    ctx.globalCompositeOperation = 'lighter'
    wire(side, cx-size*.48, cy+(small ? 0 : size*.31), t,side<0?red:color,side===1 && broken)
    ctx.restore()
  }
  ctx.save()
  ctx.translate(cx,cy)
  ctx.scale(1+.022*pulse,1+.022*pulse)
  for (let i=0;i<cells.length;i++) {
    const {row,col,heart,strength} = cells[i]
    const side = col < 15.5+Math.sin(row*.73)*1.5 ? -1 : 1
    const x = (col-16 + (broken && heart ? side*.53 : 0))*cell
    const y = (row-16 + (broken && heart ? side*.48 : 0))*cell
    if (i>=count) {
      ctx.fillStyle = heart ? '#4c302c' : '#34201d'
    } else if (heart) {
      const v = strength
      ctx.fillStyle = full ?
        'rgb('+Math.round(9+156*v)+','+Math.round(123+130*v)+','+Math.round(88+142*v)+')' :
        'rgb('+Math.round(124+173*v)+','+Math.round(10+146*v**3)+','+Math.round(9+107*v**3)+')'
    } else {
      ctx.fillStyle = 'rgba('+color+',.14)'
    }
    ctx.fillRect(x,y,cell*.84,cell*.84)
  }
  ctx.globalCompositeOperation = 'lighter'
  if (broken) {
    for (let i=0;i<36;i++) {
      const a = i*33.61
      const f = (t*.41 + i*.911)%1
      const x = Math.cos(a)*f*size*.095
      const y = Math.sin(a)*f*size*.56
      ctx.fillStyle = 'rgba(255,161,131,'+(1-f)+')'
      ctx.fillRect(x,y,1+i%2,2+i%3)
    }
    for (const d of [-1,1]) {
      glow(d*cell*1.4,0,cell*6,color,.55)
      glow(d*cell*1.4,0,cell*1.1,color,.8)
    }
  } else {
    glow(0,0,size*.28,color,.24+.12*pulse)
  }
  ctx.restore()
}

import {target} from './rules.js'

const milk='#fff3d6', vermilion='#ff4338', dark='#110910', red='#b51220', gold='#ffb64b', ice='#88fff0'
export function makeRenderer(canvas,image){
  const c=canvas.getContext('2d',{alpha:false})
  const box=(x,y,w,h,col)=>{c.fillStyle=col;c.fillRect(x,y,w,h)}
  const line=(x,y,u,v,col,w=2)=>{c.lineWidth=w;c.strokeStyle=col;c.beginPath();c.moveTo(x,y);c.lineTo(u,v);c.stroke()}
  const type=(s,x,y,sz=16,color=milk,align='left')=>{
    c.font='700 '+sz+'px OpenMono, monospace';c.textAlign=align;c.fillStyle=color;c.fillText(s,x,y)
  }
  function glow(x,y,r,color){
    const g=c.createRadialGradient(x,y,0,x,y,r)
    g.addColorStop(0,color);g.addColorStop(1,'transparent')
    box(x-r,y-r,2*r,2*r,g)
  }
  function brackets(x,y,r,color,w=3,len=13){
    for(const a of [-1,1])for(const b of [-1,1]){
      box(x+a*r,y+b*r,-a*len,b*w,color)
      box(x+a*r,y+b*r,-a*w,-b*len,color)
    }
  }
  function mark(x,y,color=milk,scale=1){
    c.save();c.translate(x,y);c.scale(scale,scale)
    for(let j=0;j<4;j++){
      c.rotate(Math.PI/2)
      box(-3,10,6,16,dark);box(-1.5,11,3,14,color)
      box(-8,28,16,1,color)
    }
    box(-2,-2,4,4,color);c.restore()
  }
  function drone(p,t,ghost=false){
    const x=Math.round(p.x), y=Math.round(p.y)
    c.save();c.translate(x,y)
    c.rotate(.063*Math.cos(t*Math.PI/108))
    c.scale(3.3,3.3)
    if(!ghost){
      c.globalCompositeOperation='lighter'
      glow(0,1,24,'#ff3d1c80')
      c.globalCompositeOperation='source-over'
    }
    // Mirrored, individually articulated turbine arms around a recessed lens.
    for(const sign of [-1,1]){
      c.save();c.scale(sign,1)
      const pulse=Math.sin(t*.8+sign)
      box(6,-3,17,5,dark);box(10,-2,8,1,'#b4857b')
      box(14,-4,3,10,dark);box(15,-5,5,2,dark)
      box(10,0,2,4,dark);box(11,4,6,1,dark)
      c.translate(18,Math.sin(t*.13)*.8)
      box(-4,0,8,6,dark);box(-3,6,6,1,dark)
      if(!ghost){
        glow(0,8,10,'#ffc876bb')
        box(-2,6,4,6+pulse*2,vermilion)
        box(-1,6,2,4+pulse*1.5,milk)
        box(1,7,1,2,gold)
        box(-.5,14+pulse*2,1,1.5,gold)
      }
      box(-5,-6,10,7,dark);box(-4,-8,8,3,dark)
      box(-3,-9,6,1,dark);box(-1,-12,2,4,dark)
      box(-3,-7,6,2,'#66565f');box(-4,-5,8,4,'#c69580');box(-4,-5,7,2,milk)
      box(-4,0,8,2,red);box(-4,0,7,1,vermilion)
      box(-2,3,4,1,'#984136');box(-1,-11,2,1,vermilion)
      const span=4+Math.abs(Math.sin(t*1.13))*6
      box(-span,-11,span*2,1,dark);box(-span,-11,span*1.6,.5,milk)
      c.restore()
    }
    for(const [r,col] of [[12,dark],[10,'#725058'],[9,'#d4b29b'],[8,milk],[7,dark],[5,'#692331'],[4,red],[3,vermilion]]){
      box(-r,-Math.round(r*.6),2*r,Math.round(r*.6)*2,col)
      box(-Math.round(r*.6),-r,Math.round(r*.6)*2,2*r,col)
      box(-Math.round(r*.8),-Math.round(r*.8),Math.round(r*.8)*2,Math.round(r*.8)*2,col)
    }
    box(-3,-10,6,1,milk);box(-3,9,6,2,dark)
    box(-4,10,8,1,'#b08172');box(-2,12,4,1,dark)
    if(!ghost){c.globalCompositeOperation='lighter';glow(0,0,8,'#ff3b23ce');c.globalCompositeOperation='source-over'}
    box(-2,-1,4,2,milk);box(-1,-2,2,4,milk)
    c.restore()
  }
  function cannon(aim,kick,t){
    c.save()
    const x=480+(aim.x-480)*.14
    c.translate(x,540+kick*22)
    c.rotate((aim.x-480)/2250)
    c.scale(3.4,3.4)
    box(-24,-21,48,24,dark);box(-18,-28,36,11,dark)
    box(-14,-36,28,12,dark);box(-10,-39,20,3,dark)
    for(const d of [-1,1]){
      c.save();c.scale(d,1)
      box(11,-40,3,9,dark);box(12,-39,1,3,gold)
      box(2,-36,8,1,'#be7362');box(3,-34,10,2,'#6b3740')
      box(4,-31,9,3,'#331f2b');box(12,-31,1,4,'#985058')
      box(14,-27,3,7,'#752636');box(16,-26,1,4,vermilion)
      box(18,-19,4,14,'#552838');box(20,-18,2,1,'#c1443a')
      for(let n=0;n<3;n++)box(19,-16+n*3,4,1,dark)
      box(11,-17,7,17,'#3a1d28');box(12,-15,4,13,'#8b292a');box(13,-15,3,1,vermilion)
      box(13,-13,1,7,'#d84c3d');box(10,-12,1,10,'#651522')
      box(6,-31,2,7,vermilion);box(6,-31,1,7,gold)
      box(8,-23,6,2,'#8b5652');box(8,-20,2,9,dark)
      c.restore()
    }
    box(-9,-22,18,1,'#a74438');box(-7,-21,14,3,'#3f2025')
    box(-7,-16,14,9,'#59162a');box(-6,-15,12,7,dark)
    for(let i=-4;i<6;i+=2)box(i,-13,1,3,kick>.6?red:gold)
    box(-7,-5,14,1,'#86373b');box(-6,-3,12,1,'#38212e')
    c.restore()
    return {x:x+(aim.x-480)*.05,y:414+kick*22}
  }
  return function render({tick=0,aim,report,elapsed=2,showHud=true,aimLock=false,trace=false,peers=[]}={}){
    c.save()
    c.setTransform(canvas.width/960,0,0,canvas.height/540,0,0)
    c.imageSmoothingEnabled=false
    const age=report?elapsed:100
    const kick=Math.max(0,1-age*6)**2
    const at=target(tick)
    const cur=aim||{x:480,y:263}
    c.drawImage(image,0,0,960,540)
    for(let i=0;i<62;i++){
      const x=(i*617+90+tick*(.12+i%3*.11)+Math.sin(tick*.04+i)*9)%960
      const y=540-((i*293+tick*(.26+i%5*.14))%510)
      c.globalAlpha=(.24+.22*Math.sin(tick*.06+i))*(y/540+.45)
      box(x|0,y|0,2+i%3,2+i%3,gold)
    }
    c.globalAlpha=1
    if(report&&trace){
      const to=target(report.tick),from=target(report.shotTick)
      c.globalAlpha=.52;drone(to,report.tick,true);c.globalAlpha=1
      c.setLineDash([6,5]);line(from.x,from.y,to.x,to.y,gold,2);c.setLineDash([])
      brackets(to.x,to.y,45,gold)
      box(to.x-51,to.y-78,102,24,dark);type('ARRIVAL',to.x,to.y-60,17,gold,'center')
    }
    drone(at,tick)
    brackets(at.x,at.y,50,aimLock?ice:'#ffe9be',2,11)
    if(trace){
      box(at.x-52,at.y+56,104,24,dark);type('FIRED',at.x,at.y+74,17,milk,'center')
    }
    const muzzle=cannon(cur,kick,tick)
    for(const p of peers){
      if(p.age>.25)continue
      c.globalAlpha=1-p.age*4
      line(142,540,p.x,p.y,ice,4)
      c.globalAlpha=1
    }
    if(report&&age<.52){
      c.globalCompositeOperation='lighter'
      c.globalAlpha=Math.max(0,1-age*5)
      glow(muzzle.x,muzzle.y,130,'#ff7036')
      line(muzzle.x,muzzle.y,report.x,report.y,'#ff8128',12)
      line(muzzle.x,muzzle.y,report.x,report.y,milk,4)
      glow(report.x,report.y,110,'#ffcc70')
      if(report.rewound==='hit')for(let i=0;i<48;i++){
        const a=i*13.1,v=80+(i*327)%405
        const x=report.x+Math.cos(a)*age*v,y=report.y+Math.sin(a)*age*v+age*age*340
        c.globalAlpha=Math.max(0,1-age*2)
        box(Math.round(x),Math.round(y),3+i%6,3+i%6,i%2?milk:gold)
      }
      c.globalCompositeOperation='source-over'
      c.globalAlpha=1
    }
    if(age<.4&&report.rewound==='hit'){
      for(const a of [1,-1])for(const b of [1,-1])line(cur.x+a*10,cur.y+b*10,cur.x+a*25,cur.y+b*25,ice,4)
    }else mark(cur.x,cur.y,aimLock?ice:milk,1.15)
    if(showHud){
      for(let k=0;k<2;k++){
        const g=c.createLinearGradient(0,k?540:0,0,k?435:92)
        g.addColorStop(0,'#080706dc');g.addColorStop(1,'transparent')
        box(0,k?435:0,960,k?105:92,g)
      }
      brackets(480,270,0,'transparent')
      box(27,29,10,10,vermilion);type('RANGE  /  01',50,42,19)
      type('TICK  '+String(tick).padStart(5,'0'),932,42,19,milk,'right')
      type(trace?'SHOT TRACE':'AIM + FIRE',28,507,19)
      type('60 HZ',932,507,19,milk,'right')
    }
    c.restore()
  }
}

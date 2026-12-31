// Four packet paths leave the aorta and follow the engraved cables.
// The pressure wave, ECG and bursts share one clock. No network measurements.
import {makeCore} from './range/core.js'
const $=id=>document.getElementById(id)
const anatomy=document.querySelector('.anatomy')
const plate=$('pulse'),c=plate.getContext('2d')
const monitor=$('ecg').getContext('2d')
const reduce=matchMedia('(prefers-reduced-motion: reduce)')
const isStill=()=>reduce.matches || document.documentElement.hasAttribute('data-still')
const control=$('pulseToggle')
control.onclick=()=>{
  const paused=document.documentElement.toggleAttribute('data-still')
  control.setAttribute('aria-pressed',String(paused))
  control.title=paused?'Resume heart and ticker':'Pause heart and ticker'
  control.firstElementChild.textContent=paused?'▶':'Ⅱ'
  update()
}
const ports=[...document.querySelectorAll('.port')]
const online=[true,true,true,true]
const phase0=[.07,.17,.04,.13]
const leads=[
 'M554 652 C526 549 340 647 424 454 S492 184 351 215 S297 101 152 122 L88 149',
 'M578 652 Q561 473 748 389 C817 338 719 108 854 97 S1029 183 1104 147 L1160 170',
 'M571 667 Q735 392 900 443 C1127 456 910 624 1069 661 L1160 700',
 'M578 649 C568 824 522 807 572 1007 S382 1080 318 1088 S231 1144 177 1139 L126 1160']
const veins=[
 'M690 465 Q616 582 591 674 C572 758 595 834 556 910',
 'M719 445 Q785 520 781 627 L809 829',
 'M689 469 Q679 539 641 630 C725 705 710 764 718 873',
 'M701 496 Q667 580 605 620 Q563 636 501 707',
 'M678 512 L599 559 L516 582',
 'M677 494 C567 452 536 546 429 561 L341 627',
 'M533 518 Q385 620 414 825',
 'M651 624 Q597 763 645 990',
 'M658 483 L736 364 Q798 314 892 342',
 'M559 426 Q582 153 744 197 L799 253',
 'M575 647 L517 743 L460 822',
 'M668 672 L651 752 L678 883']
function sample(d){
  const path=document.createElementNS('http://www.w3.org/2000/svg','path')
  path.setAttribute('d',d)
  const length=path.getTotalLength()
  return Array.from({length:161},(_,i)=>path.getPointAtLength(length*i/160))
}
const wires=leads.map(sample),fibres=veins.map(sample)
function halo(color){
  const pad=document.createElement('canvas')
  pad.width=pad.height=128
  const p=pad.getContext('2d'),g=p.createRadialGradient(64,64,0,64,64,64)
  for(const [pos,opacity] of [[0,'ff'],[.14,'bc'],[.37,'65'],[.72,'17'],[1,'00']])g.addColorStop(pos,color+opacity)
  p.fillStyle=g;p.fillRect(0,0,128,128)
  return pad
}
const flare=halo('#ff2e18'),spark=halo('#ffc67a')
function light(x,y,r,alpha,src=flare){
  c.globalAlpha=Math.min(1,Math.max(0,alpha))
  c.drawImage(src,x-r,y-r,r*2,r*2)
}
function travel(points,u,w,size,a){
  if(u<0||u>1.19)return
  const idx=Math.min(160,Math.floor(160*u))
  const head=points[idx]
  for(let k=0;k<6;k++){
    const end=idx-k*5
    if(end<1)break
    const start=Math.max(0,end-6)
    c.beginPath();c.moveTo(points[start].x,points[start].y)
    for(let i=start+1;i<=end;i++)c.lineTo(points[i].x,points[i].y)
    c.strokeStyle=k===0?'#fff4d3':'#ff4d25'
    c.lineWidth=w*(1-k/8)
    c.globalAlpha=a*(1-k/6)
    c.stroke()
  }
  light(head.x,head.y,size*2,a)
  light(head.x,head.y,size*.75,a,spark)
  c.fillStyle='#fff9df';c.globalAlpha=a;c.fillRect(head.x-w,head.y-w,w*2,w*2)
}
function pressure(p){
  const bell=(center,sigma)=>Math.exp(-(((p-center)/sigma)**2))
  return bell(.105,.05)+.54*bell(.277,.065)
}
function ecg(p,bpm){
  const m=monitor
  m.clearRect(0,0,480,62)
  const d=x=>Math.sin(2*x)*.5+4*Math.exp(-((x-42)**2)/120)-7*Math.exp(-((x-74)**2)/27)+30*Math.exp(-((x-84)**2)/14)-18*Math.exp(-((x-92)**2)/18)+7*Math.exp(-((x-120)**2)/110)
  m.lineWidth=3;m.strokeStyle='#ff483a';m.beginPath()
  const len=160*72/bpm
  for(let x=0;x<480;x++){
    const pos=(((x-470)/len-p+.55)%1+1)%1
    m.lineTo(x,34-d(pos*160))
  }
  m.stroke()
}
export function renderHeart(phase,force=0,rate=72){
  c.setTransform(plate.width/1254,0,0,plate.height/1254,0,0)
  c.clearRect(0,0,1254,1254)
  const beat=pressure(phase)
  c.globalCompositeOperation='lighter'
  light(557,638,490+120*beat,.1+.58*beat+.35*force)
  light(700,790,310,.27*pressure((phase+.94)%1)+.2*force)
  if(anatomy && !isStill()){
    // A slight recoil with each of the two pressure peaks, then a slower return.
    const kick=beat-.43*pressure((phase+.93)%1)+force*.84
    anatomy.style.transform='translateY('+(-1.15*kick)+'%) rotate('+(-1.65*kick)+'deg)'
  }
  light(611,357,215,.38*pressure((phase+.12)%1))
  for(let j=0;j<fibres.length;j++){
    const u=((phase*1.48-j%3*.08)+1.48)%1.48
    travel(fibres[j],u,2.4,16,.28+.33*beat+.2*force)
  }
  for(let k=0;k<4;k++){
    const tip=wires[k][160], t=(phase+1-phase0[k])%1
    if(!online[k]){
      c.globalCompositeOperation='source-over'
      c.globalAlpha=.65;c.fillStyle='#080808';c.fillRect(tip.x-48,tip.y-58,135,102)
      c.globalCompositeOperation='lighter'
      continue
    }
    travel(wires[k],t*1.52,5+force*2,32+force*25,.91)
    const flash=Math.exp(-((t-.66)**2)/.0064)
    light(tip.x,tip.y,90+flash*38,.21+flash*.69,spark)
    c.globalAlpha=.9;c.fillStyle='#ff463a'
    c.fillRect(tip.x-6,tip.y-5,12,10)
  }
  if(force>.025){
    const r=(1-force)*760
    c.beginPath();c.arc(568,599,r,0,Math.PI*2);c.strokeStyle='#ff3d23';c.lineWidth=1+5*force;c.globalAlpha=force*.85;c.stroke()
    for(let i=0;i<44;i++){
      const x=568+Math.sin(i*7)*r*(.7+.1*(i%6)), y=599+Math.cos(i*7)*r
      light(x,y,8+9*force,force)
    }
  }
  c.globalCompositeOperation='source-over';c.globalAlpha=1
  ecg(phase,rate)
}
let phase=0,tap=-10000,fast=false,visible=true,prev=0,rate=72,rateText=0,raf
function frame(now){
  if(isStill())return update()
  const since=Math.max(0,now-tap)
  rate=72+Math.round(Math.max(0,1-since/3200)*76)+(fast?20:0)
  if(rate!==rateText){$('bpm').textContent=rate+' BPM';rateText=rate}
  phase=(phase+Math.min(55,now-prev)*rate/60000)%1
  renderHeart(phase,Math.max(0,1-since/650),rate)
  prev=now
  raf=visible && !isStill() ? requestAnimationFrame(frame) : null
}
const ticker=document.querySelector('.ticker')
const packet=document.querySelector('.packet')
const hint=$('tutorial').textContent
let restore,seq=0,original
const engine=fetch(new URL('./range/wirecore.wasm',import.meta.url))
  .then(r=>r.arrayBuffer()).then(makeCore).catch(()=>null)
function reset(){
  clearTimeout(restore)
  restore=setTimeout(()=>{
    if(packet.matches(':focus, :hover') || $('tutorial')===document.activeElement || lab.open)return
    ticker.style.visibility=''
    packet.hidden=true
    delete $('tutorial').dataset.ready
    $('tutorial').textContent=hint
  },8500)
}
async function input(x,y,buttons){
  trigger()
  const core=await engine
  if(!core){$('tutorial').textContent='Could not load the Blood core';return}
  seq=seq===0xffffffff?1:seq+1
  const packed=core.pack(seq,x,y,buttons)
  const decoded=core.unpack(packed)
  original=decoded
  const axis=n=>n.toFixed(2)
  $('tutorial').dataset.ready='yes'
  $('tutorial').textContent='#'+decoded.seq+' · X '+axis(decoded.x)+' Y '+axis(decoded.y)+' · Inspect ↗'
  $('bits').replaceChildren(...Array.from(packed,(value,i)=>{
    const byte=document.createElement('span')
    byte.textContent=value.toString(16).padStart(2,'0').toUpperCase()
    byte.title=i<4?'BloodWire v1 input':i<8?'Sequence':i===8?'Horizontal axis':i===9?'Vertical axis':'Buttons'
    if(!isStill())byte.animate([{opacity:.1,transform:'translateY(65%)'},{opacity:1,transform:'none'}],
      {duration:200,delay:i*14,fill:'backwards'})
    return byte
  }))
  ticker.style.visibility='hidden'
  packet.hidden=false
  reset()
}
packet.addEventListener('pointerenter',()=>clearTimeout(restore))
packet.addEventListener('pointerleave',reset)
packet.addEventListener('focus',()=>clearTimeout(restore))
packet.addEventListener('blur',reset)
const lab=$('inputLab')
packet.onclick=async()=>{
  const core=await engine
  if(!original || !core)return
  clearTimeout(restore)
  const {seq,x,y,buttons}=original
  $('moveX').value=Math.round(x*127)
  $('moveY').value=Math.round(y*127)
  $('keyBit').checked=!!(buttons&1)
  $('truncate').checked=false
  const check=()=>{
    const a=Number($('moveX').value)/127,b=Number($('moveY').value)/127
    const bytes=core.pack(seq,a,b,Number($('keyBit').checked))
    const input=$('truncate').checked?bytes.slice(0,11):bytes
    const result=core.unpack(input)
    const hex=(i,n)=>Array.from(input.slice(i,i+n),v=>v.toString(16).toUpperCase().padStart(2,'0')).join(' ')
    $('headerBytes').textContent=hex(0,4)
    $('seqBytes').textContent=hex(4,4)
    $('axesBytes').textContent=hex(8,2)
    $('keyBytes').textContent=hex(10,2)+(input.length<12?' ×':'')
    $('outX').value=a.toFixed(2)
    $('outY').value=b.toFixed(2)
    $('decoded').classList.toggle('bad',!result)
    $('decoded').textContent=result?'Decoded #'+result.seq+' · '+input.length+' bytes · Buttons '+result.buttons:
      'Rejected · Received '+input.length+' of 12 bytes'
  }
  lab.oninput=check
  check()
  lab.showModal()
}
lab.onclose=reset
$('tutorial').onclick=()=>{
  if($('tutorial').dataset.ready)packet.click()
  else input(0,0,1)
}
function trigger(){
  tap=performance.now()
  phase=.01
  if(isStill())renderHeart(.45,0,72)
}
$('beat').onclick=e=>{
  const rect=e.currentTarget.getBoundingClientRect()
  const axis=n=>Math.max(-1,Math.min(1,n*2-1))
  const x=e.detail?axis((e.clientX-rect.x)/rect.width):0
  const y=e.detail?axis((e.clientY-rect.y)/rect.height):0
  input(x,y,1)
}
$('beat').onkeydown=e=>{
  const aim={ArrowUp:[0,-1],ArrowRight:[1,0],ArrowDown:[0,1],ArrowLeft:[-1,0]}[e.key]
  if(aim){e.preventDefault();if(!e.repeat)input(...aim,0)}
}
$('beat').onpointerenter=e=>{fast=e.pointerType!=='touch'}
$('beat').onpointerleave=()=>{fast=false}
for(const [i,b] of ports.entries()){
  b.onclick=()=>{
    online[i]=!online[i];b.setAttribute('aria-pressed',String(online[i]))
    $('peers').textContent='0'+online.filter(Boolean).length+' / 04 LINKS'
    delete $('tutorial').dataset.ready
    $('tutorial').textContent=b.textContent.slice(3)+(online[i]?' connected':' offline')+' · Tap to pack'
    trigger()
    reset()
  }
}
function update(){
  cancelAnimationFrame(raf)
  control.hidden=reduce.matches
  if(isStill()&&anatomy){anatomy.style.transform='';$('bpm').textContent='72 BPM';rateText=72}
  if(visible&&!document.hidden){
    renderHeart(.46,0,72)
    if(!isStill())raf=requestAnimationFrame(frame)
  }
}
new IntersectionObserver(entries=>{visible=entries[0].isIntersecting;update()}).observe(plate)
reduce.addEventListener('change',update);document.addEventListener('visibilitychange',update)
update()

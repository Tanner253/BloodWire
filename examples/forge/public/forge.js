import {connectGame} from '/bloodwire/client.js'
import {installPins} from '/bloodwire/pins.js'

const $ = id => document.getElementById(id)
const canvas = $('art')
const ctx = canvas.getContext('2d',{willReadFrequently:true})
const gold = '#d99555'
const glass = '#ffd1a2'
const fixed = new URLSearchParams(location.search).get('pin')
let frame, game, pending, online = false
const inventory = f => f?.players.find(p=>p.id===f.myId)

// The scene is deterministic at every inventory state so F9 can redraw it.
function draw(p) {
  const c = ctx
  c.setTransform(2,0,0,2,0,0)
  function path(d,fill,stroke,width=1) {
    const shape = new Path2D(d)
    if(fill){c.fillStyle=fill;c.fill(shape)}
    if(stroke){c.strokeStyle=stroke;c.lineWidth=width;c.stroke(shape)}
  }
  function oval(x,y,w,h,color,stroke) {
    c.beginPath(); c.ellipse(x,y,w,h,0,0,Math.PI*2)
    if(color){c.fillStyle=color;c.fill()}
    if(stroke){c.strokeStyle=stroke;c.lineWidth=1;c.stroke()}
  }
  function wash(x,y,r,from,to){
    const g=c.createRadialGradient(x,y,0,x,y,r)
    g.addColorStop(0,from);g.addColorStop(1,to)
    return g
  }
  function shade(x,y,z,w,...colors){
    const g=c.createLinearGradient(x,y,z,w)
    colors.forEach((color,i)=>g.addColorStop(i/(colors.length-1),color))
    return g
  }
  function spark(x,y,r,color) {
    c.save();c.translate(x,y);c.scale(r,r)
    path('M0 -1 Q0 0 .7 0 Q0 0 0 1 Q0 0 -.7 0 Q0 0 0 -1',color)
    c.restore()
  }
  c.fillStyle=wash(300,205,325,'#973433','#130e19')
  c.fillRect(0,0,600,420)
  for(let i=0;i<100;i++)oval(i*53%599,i*i*11%307,i%5===0?1.4:.7,.8,'#ffc88086')
  for(const r of [147,163,169])oval(300,208,r,r,null,'#ffb77168')
  for(let i=0;i<60;i++){
    c.save();c.translate(300,208);c.rotate(i*Math.PI/30)
    path('M0 -160V'+(i%5?'-156':'-148'),null,gold,1)
    if(i%5===0)spark(0,-169,10,'#ffcd8a')
    c.restore()
  }
  for(const [x,y,r] of [[83,126,11],[206,72,7],[143,85,4],[488,157,9],[406,96,11],[472,72,6],[125,186,8]])spark(x,y,r,'#ffd9a7')
  path('M0 306H600V420H0Z',shade(0,306,0,420,'#3c2021','#663128','#1b1116'))
  for(let i=0;i<33;i++){
    const y=312+(i*17%106)
    c.fillStyle=i%6===0?'#0d050954':'#f58a5333'
    c.fillRect(i%6===0?0:i*43%560,y,i%6===0?600:i*23%250,1)
  }
  oval(298,353,240,32,'#12050ade')
  oval(300,350,134,27,'#211118','#b56837')
  oval(300,346,133,25,'#462028','#eb9d4f')
  oval(300,346,117,22,'#1b1116','#ab603a')
  // A twig and hand-cut amber resting on the worktop.
  path('M195 357Q119 332 82 282',null,'#aac495',3)
  const leaves=[[92,291,-.84,.86],[111,309,.12,.78],[122,320,-1.76,.83],
    [138,331,.34,.75],[151,338,-1.82,.76],[164,346,.45,.64]]
  for(const [i,[x,y,a,s]] of leaves.entries()){
    c.save();c.translate(x,y);c.rotate(a);c.scale(s,s)
    c.globalAlpha=i<(p?.leaves??6)?1:.35
    path('M0 0 Q-38 -32 0 -85 Q30 -32 0 0',shade(0,0,0,-85,'#113431',i%2?'#84d6a5':'#5cb599'),'#98d6a8')
    path('M0 -80L0 0M0 -22L-12 -46M0 -38L9 -53',null,'#153c35')
    c.restore()
  }
  for(const [i,[x,y,a,h]] of [[450,348,-.17,73],[469,343,.12,105],[488,351,.67,69]].entries()){
    c.save();c.translate(x,y);c.rotate(a);c.scale(1,h/100)
    c.globalAlpha=i<(p?.amber??3)?1:.33
    path('M-17 -73L0 -100L18 -72L12 0L-12 0Z',shade(0,0,0,-100,'#8a2618','#ffa91d','#ffe7a0'),'#ffc85d')
    path('M-17 -73L0 -62L0 -100Z','#ffefbd')
    path('M18 -72L0 -62L-2 -8L12 0Z','#a32e1280')
    path('M-17 -73L0 -62L18 -72M0 -62L-2 -8',null,'#ffe7aa')
    c.restore()
  }
  // Cut glass, hot liquid and a brass collar.
  oval(300,265,158,158,wash(300,265,158,'#ff4300da','#ff430000'))
  const bottle='M265 128V164C265 186 199 197 199 258C199 326 242 349 300 349C358 349 401 326 401 258C401 197 335 186 335 164V128Z'
  path(bottle,shade(199,0,401,0,'#f9996955','#ffa78299','#451723ac','#ffb4906e','#ffe5a469'),glass,3)
  path('M211 240C220 222 256 246 300 239S381 224 389 240C400 300 369 339 300 339S200 300 211 240',wash(275,270,96,'#ffb22f','#aa0920'),'#ff6746',2)
  oval(300,239,89,10,'#ff5b34','#ffc681')
  for(let i=0;i<18;i++)oval(245+i*27%111,219+i*13%98,1+i%4,1+i%4,'#ffd28555','#ffcf99')
  path('M224 237Q235 207 270 195M219 250Q215 274 226 290M280 146V170',null,'#fff6c8b0',7)
  path('M245 319Q288 345 340 326M380 288Q394 243 365 217',null,'#fff2c0b3',3)
  path('M268 92H332L326 123H274Z',shade(266,0,330,0,'#87432e','#d98c4e','#87432e'),'#f1a565')
  oval(300,92,32,5,'#f2b371','#ffd794')
  path('M255 117Q300 111 345 117V136Q300 144 255 136Z',shade(255,0,345,0,'#9d4b28','#ffe698','#b96522','#ffc477'),'#f6ce92',2)
  path('M265 150Q300 160 335 150L300 185Z',null,'#fdd98b',2)
  path('M300 164L318 187L300 210L282 187Z','#491925','#ffc17c',2)
  spark(300,187,15,'#ffe0a5')
  spark(247,204,16,'#fff1be')
  spark(387,263,11,'#fff1be')
  if(p){
    c.textAlign='center'; c.fillStyle='#ffe2b2';c.font='bold 14px monospace'
    c.fillText(p.leaves+' MOONLEAF     /     '+p.amber+' AMBER     /     '+p.potions+' BREWED',300,401)
  }
}

function message(title,detail,receipt='') {
  $('status').textContent=title
  $('detail').textContent=detail
  $('receipt').textContent=receipt
}
function connection(label,live=false) {
  online=live
  $('network').textContent=label
  $('network').dataset.online=String(live)
}
function controls() {
  const p=inventory(frame)
  const busy=!!pending || !online || !p
  const empty=p && p.amber===0
  // Keep keyboard focus on the initiating button across a reconnect.
  $('brew').setAttribute('aria-disabled',String(busy))
  $('drop').setAttribute('aria-disabled',String(busy || !game?.tools || empty))
  $('brew').textContent=empty?'Restock ingredients':'Brew normally'
}
function show(f) {
  const p=inventory(f)
  if(!p)return
  const old=inventory(frame)
  frame=f
  const fields=['leaves','amber','potions']
  if(!old || fields.some(k=>old[k]!==p[k])){
    for(const k of fields)$(k).textContent=p[k]
    draw(p)
    if(old){
      const bench=document.querySelector('.bench')
      bench.classList.remove('changed')
      void bench.offsetWidth
      bench.classList.add('changed')
    }
    controls()
  }
  if(!online && game?.status==='online'){
    connection('Online',true)
    $('room').textContent='Room '+game.room+' · '+game.id
    if(!old)message('Ready to brew','Each potion costs two leaves and one amber. The server owns your inventory.')
    controls()
  }
  verify()
}
function verify() {
  if(!online || !pending?.receipt || frame.tick<=pending.receipt.tick)return
  const {receipt,before,rejoined,name}=pending
  pending=null
  const p=inventory(frame)
  const proof='Receipt #'+receipt.seq+' · '+receipt.status+' · Tick '+receipt.tick
  if(receipt.status==='rejected'){
    message('Order rejected','The server rejected this request.',proof)
  }else if(name==='restock' && p.leaves===6 && p.amber===3 && p.potions===before.potions){
    message('Ingredients restocked','Three more potions are available to craft.',proof)
  }else if(name==='brew' && p.potions===before.potions+1 && p.leaves===before.leaves-2 && p.amber===before.amber-1){
    message(rejoined?'Rejoined. One potion brewed.':'One potion brewed.',
      'Moonleaf '+before.leaves+' → '+p.leaves+' · Amber '+before.amber+' → '+p.amber+
      ' · Potions '+before.potions+' → '+p.potions,proof)
  }else{
    message('Check the inventory','The server processed the order, but the inventory did not change as expected.',proof)
  }
  controls()
}
async function order(drop) {
  if(!online || pending || !frame)return
  const before=inventory(frame)
  const name=before.amber?'brew':'restock'
  if(drop && (name!=='brew' || !game.tools || !game.interruptReceipt()))return
  pending={before,name,rejoined:false}
  controls()
  message('Awaiting receipt',drop?'The next receipt will be interrupted.':'Waiting for the server to process this order.')
  try{
    pending.receipt=await game.submit(name,{})
    message('Receipt received','Checking the latest inventory from the server.')
    verify()
  }catch{
    pending=null
    message('Order unconfirmed','Check the server inventory before trying again. The order may have gone through.')
    controls()
  }
}
$('drop').onclick=()=>order(true)
$('brew').onclick=()=>order(false)
function pins() {
  installPins({canvas,
    getFrame:()=>frame && {...frame,ledger:['status','detail','receipt'].map(k=>$(k).textContent)},
    restore:f=>{
      connection('Saved view')
      $('room').textContent='Saved tick '+f.tick
      show(f)
      message(...f.ledger)
    },
    notify:text=>{$('note').textContent=text}
  })
}
async function start() {
  draw()
  if(/^[1-9]\d{0,8}$/.test(fixed) && ['localhost','127.0.0.1','[::1]'].includes(location.hostname)){
    connection('Saved view')
    pins()
    return
  }
  game=await connectGame({name:'Alchemist'})
  if(game.tools){
    pins()
    $('hint').hidden=!['localhost','127.0.0.1','[::1]'].includes(location.hostname)
  }else{
    $('drop').hidden=true
    $('explain').textContent='Brew three potions, then restock. Run the development server to try losing a receipt.'
  }
  game.on('status',status=>{
    if(status==='online'){
      connection('Synchronizing')
      if(pending)message('Rejoined','Checking the receipt for the same order.')
    }else{
      connection(status==='reconnecting'?'Rejoining':'Offline')
      if(pending && status==='reconnecting'){
        pending.rejoined=true
        message('Receipt missing','Rejoining with the same order. Waiting for the server inventory.')
      }
    }
    controls()
  })
  const receive=f=>show({tick:f.tick,players:f.players,pickups:[],myId:game.id})
  game.on('frame',receive)
  if(game.latest)receive(game.latest)
}
start().catch(()=>{
  connection('Offline')
  message('Could not connect','Check the server, then reload this page.')
})

import {makeRenderer} from './draw.js'
import {compare,target} from './rules.js'

const $=id=>document.getElementById(id)
const canvas=$('arena')
const hosted=canvas.dataset.mode==='server'
const motion=matchMedia('(prefers-reduced-motion:reduce)')
const image=new Image()
if(!hosted)image.fetchPriority='low'
image.src=new URL('ridge.png',import.meta.url).href
const text=(id,s)=>$(id).textContent=s
const message=s=>text('detail',s)
let trace=null,fireTime=0,seq=0,game,run,draw,aim,ready=false,paused=motion.matches,waiting=false
let tick=216,clock=performance.now(),shotTime=0,restore=null
let peers=[],painted
function verdict(id,s){
  text(id,s==='stale'?'Too old':s)
  $(id).dataset.verdict=s
}
function show(result){
  waiting=false
  if(result.error){message('Ignored shot · '+result.error);return}
  trace=result
  fireTime=performance.now()
  verdict('current',result.current)
  verdict('rewind',result.rewound)
  const n=result.tick-result.shotTick
  let delta='Tick '+result.shotTick+' → '+result.tick+' · '+n+' ticks'
  message(delta+' · '+(result.rewound==='stale'?'Outside 200 ms limit':result.rewound===result.current?
    (result.rewound==='hit'?'Both checks hit.':'Aim at the center of the drone.'):
    result.rewound==='hit'?'Rewind recovered the hit.':'The drone moved into the shot.'))
}
function fire(x,y,t=tick){
  restore=null
  const now=performance.now()
  if(!ready || waiting || now-shotTime<175)return
  shotTime=now
  const shot={x,y,seq:++seq,tick:t}
  const ticks=Number($('delay').value)
  if(game){
    waiting=true
    const ms=ticks*1000/60
    setTimeout(()=>{
      if(!waiting || !ready || seq!==shot.seq)return
      if(!game.action('fire',shot)){waiting=false;message('Offline. Wait for the room to reconnect.')}
    },ms)
    setTimeout(()=>{if(waiting&&seq===shot.seq){waiting=false;message('Shot response timed out. Try again.')}},1800)
  }else show(run(shot,ticks))
}
function coords(e){
  const box=canvas.getBoundingClientRect()
  return {x:960*(e.clientX-box.x)/box.width,y:540*(e.clientY-box.y)/box.height}
}
function test(){
  if(game){const p=target(tick);fire(p.x,p.y)}
  else {
    const t=Math.max(216,Math.ceil(tick/216)*216)
    tick=t;clock=performance.now()
    const p=target(t)
    fire(p.x,p.y,t)
  }
}
function updateDelay(){
  const value=Math.round(1000*Number($('delay').value)/60)+' ms'
  text('lag',value)
  $('delay').setAttribute('aria-valuetext',value+' · '+$('delay').value+' ticks')
  if(!hosted && trace && !restore)show(run({seq:1,tick:trace.shotTick,x:trace.x,y:trace.y},Number($('delay').value)))
}
function labelPause(){
  if(!$('pause'))return
  text('pause',paused?'Play':'Pause')
}
let animation
function paint(time){
  const step=Math.min(100,time-clock)
  if(game && game.latest)tick=game.latest.tick
  else if(!game && !paused&&step>=1000/60){
    const count=Math.floor(step*.06)
    tick+=count
    clock=time-(step-count*1000/60)
  }
  const age=(time-fireTime)/1000
  const active=trace && age<1.85
  const pointer=active?{x:trace.x,y:trace.y}:aim
  peers=peers.filter(p=>time-p.time<300)
  const state={tick:active?trace.shotTick:tick,aim:pointer,elapsed:age,report:active?trace:null,
    trace:!!active,peers:peers.map(p=>({...p,age:(time-p.time)/1000}))}
  painted=restore||state
  draw(painted)
  animation=requestAnimationFrame(paint)
}
async function start(){
  await image.decode()
  draw=makeRenderer(canvas,image)
  if(hosted){
    const {connectGame}=await import('/bloodwire/client.js')
    const {installPins}=await import('/bloodwire/pins.js')
    const params=new URLSearchParams(location.search)
    const pin=params.get('pin')
    // A note is an offline view. Do not allocate a seat or let a live
    // snapshot overwrite the saved frame, scores or note after reload.
    if(/^[1-9]\d{0,8}$/.test(pin) && ['localhost','127.0.0.1','[::1]'].includes(location.hostname)){
      text('room','PIN '+pin)
      text('invite','Back to live range')
      $('invite').href='./'
      $('invite').target='_self'
      canvas.tabIndex=-1
      canvas.setAttribute('aria-label','Saved shot from the firing range')
      $('delay').disabled=true
      text('scores','Saved frame')
      message('Opening saved shot…')
      let saved
      installPins({canvas,getFrame:()=>saved,notify:message,restore:frame=>{
        saved=frame
        draw(frame.state)
        const report=frame.state.report
        if(report){
          verdict('current',report.current)
          verdict('rewind',report.rewound)
          const ticks=report.tick-report.shotTick
          $('delay').value=Math.max(0,Math.min(18,ticks))
          text('lag',Math.round(ticks*1000/60)+' ms measured')
        }else text('lag','—')
        text('scores','Saved tick '+frame.tick)
      }})
      return
    }
    const room=params.get('room')||''
    game=await connectGame({room,name:'Pilot'})
    text('room',game.room)
    $('invite').href=game.inviteURL
    game.on('event',({name,data})=>{
      if(name==='rejected'&&data.seq===seq)show({error:data.reason})
      if(name!=='shot')return
      if(data.id===game.id&&data.seq===seq)show(data)
      else if(data.id!==game.id)peers.push({...data,time:performance.now()})
    })
    game.on('status',s=>{
      ready=false
      waiting=false
      $('fire').disabled=true
      if(s!=='online'){
        peers=[]
        trace=null
        text('scores',s==='offline'?'Offline':'Reconnecting…')
      }
      message(s==='online'?'Connected. Waiting for players…':s)
    })
    game.on('frame',f=>{
      const scores=f.players.map(p=>p.name+' '+p.score+'/'+p.shots+(p.connected?'':' (offline)')).join('   •   ')
      if($('scores').textContent!==scores)text('scores',scores)
      if(!ready){
        $('fire').disabled=false
        message('Fire a test shot or aim at the drone.')
      }
      seq=Math.max(seq,f.players.find(p=>p.id===game.id)?.lastSeq||0)
      ready=true
    })
    installPins({canvas,getFrame:()=>!ready||!painted?null:({tick:painted.tick,players:game.latest?.players||[],pickups:[],myId:game.id,
      state:painted}),
      restore:f=>{restore=f.state},notify:message})
    addEventListener('pagehide',()=>game.close())
  }else{
    const {createRewind}=await import('./rewind.js')
    const {makeCore}=await import('./core.js')
    const core=makeCore(await (await fetch(new URL('wirecore.wasm',import.meta.url))).arrayBuffer())
    run=(s,d)=>compare(createRewind,core,s,d)
    ready=true
    labelPause()
    $('pause').onclick=()=>{paused=!paused;clock=performance.now();labelPause()}
    motion.addEventListener('change',event=>{
      if(event.matches){paused=true;clock=performance.now();labelPause()}
    })
  }
  canvas.addEventListener('pointermove',e=>{aim=coords(e)})
  canvas.addEventListener('pointerleave',()=>{aim=null})
  canvas.addEventListener('click',e=>{const p=coords(e);fire(p.x,p.y)})
  canvas.addEventListener('keydown',e=>{
    if(['Space','Enter'].includes(e.code)){e.preventDefault();if(!e.repeat)test()}
  })
  $('fire').onclick=test
  $('fire').disabled=!ready
  $('delay').oninput=updateDelay
  updateDelay()
  paint(performance.now())
  if(!hosted)new IntersectionObserver(([entry])=>{
    cancelAnimationFrame(animation)
    if(entry.isIntersecting){
      clock=performance.now()
      animation=requestAnimationFrame(paint)
    }
  },{rootMargin:'96px'}).observe(canvas)
}
start().catch(()=>{message('Range unavailable. Reload to try again.')})

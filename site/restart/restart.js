import {restartTrace,drawBoard,captions} from './trace.js'

const $=id=>document.getElementById(id)
const video=document.querySelector('video')
const motion=matchMedia('(prefers-reduced-motion: reduce)')
const fmt=n=>Number(n.toFixed(1))
const duration=n=>fmt(n)+' ms'
const labels={before:'Before stop',restored:'Restored',after:'After restart'}

function transcript(report){
  for(const [start,,line] of captions(report)){
    const item=document.createElement('li')
    const jump=document.createElement('button')
    const time='0:'+String(Math.floor(start)).padStart(2,'0')
    jump.textContent=time
    jump.setAttribute('aria-label',time+' in the film')
    jump.onclick=()=>{
      video.currentTime=start
      video.focus()
      if(!motion.matches)video.play().catch(()=>{})
    }
    item.append(jump,line.replaceAll('\n',' '))
    $('words').append(item)
  }
}

async function load(){
  const response=await fetch('run.json')
  if(!response.ok)throw Error('Capture unavailable')
  const r=restartTrace(await response.json())
  const frames=r.frames, last=frames.length-1
  const context=$('arena').getContext('2d')
  const play=$('play'),seek=$('seek')
  const buttons=[...document.querySelectorAll('[data-state]')]
  $('link').textContent=r.transport
  $('lead').textContent=r.transport.startsWith('WSS')?
    'Two clients on one machine played Spark Rush over public WSS. We sent '+r.mode+
    ' to the Node process in a temporary Vercel Sandbox and restarted it on the same persistent disk.':
    'Two clients played Spark Rush locally. We sent '+r.mode+' to the Node process and restarted it.'
  $('resume').textContent=duration(r.recoveryMs)
  $('offline').textContent=duration(r.offlineMs)
  $('scope').textContent='Both timers start at the first disconnect. The first ends when both clients receive a welcome message. The second ends when both verify new movement and includes a deliberate pause before input.'
  $('proof').textContent='Both players kept their seats, scores and positions from tick '+r.before.tick+
    ' to the first restored state at tick '+r.restored.tick+'.'
  $('ack').textContent='After the restart, '+r.after.players.map((p,i)=>
    p.id.toUpperCase()+' advanced from ACK '+r.restored.players[i].ack+' to '+p.ack).join(' and ')+'.'
  transcript(r)
  seek.max=last
  let raf=0,index=0
  const describe=p=>p.id.toUpperCase()+' at '+fmt(p.x)+', '+fmt(p.y)+', score '+p.score+', ACK '+p.ack
  function show(i,landmark=null){
    const sample=frames[i]
    const f=landmark?r[landmark]:sample
    const phase=landmark||sample.phase
    const title=labels[phase]
    const sameTick=sample.tick===f.tick
    index=i
    seek.value=i
    const position='Tick '+f.tick
    $('tick').textContent=position
    $('phase').textContent=title.toUpperCase()
    $('moment').textContent=title+' · '+position.toLowerCase()
    $('clock').textContent=sameTick?(sample.ms/1000).toFixed(3)+' s':'CHECKPOINT'
    const status=title+'. '+position+'. '+f.players.map(describe).join('. ')+'.'
    $('description').textContent=status
    seek.setAttribute('aria-valuetext',status)
    for(const b of buttons)b.setAttribute('aria-pressed',String(b.dataset.state===landmark))
    $('players').replaceChildren(...f.players.map(p=>{
      const row=document.createElement('tr')
      const cells=[p.id.toUpperCase(),fmt(p.x)+', '+fmt(p.y),p.score,p.ack]
      cells.forEach((value,k)=>{
        const cell=document.createElement(k===0?'th':'td')
        if(k===0)cell.scope='row'
        cell.textContent=value
        row.append(cell)
      })
      return row
    }))
    context.setTransform(1.5,0,0,1.5,0,0)
    const trail=frames.slice(Math.max(0,i-14),i).filter(t=>(phase==='before')===(t.phase==='before'))
    drawBoard(context,f,trail,f.tick/60)
  }
  function pause(announce=false){
    cancelAnimationFrame(raf)
    raf=0
    play.textContent=index===last?'Replay':'Play'
    if(announce)$('announcement').textContent=$('description').textContent
  }
  function jump(phase,announce=true){
    const tick=r[phase].tick
    const exact=frames.findIndex(f=>f.phase===phase && f.tick===tick)
    const nearest=frames.findLastIndex(f=>f.tick<=tick)
    show(exact<0?Math.max(0,nearest):exact,phase)
    pause(announce)
  }
  for(const b of buttons)b.onclick=()=>jump(b.dataset.state)
  play.onclick=()=>{
    if(raf){pause(true);return}
    video.pause()
    if(index===last)show(0)
    const offset=frames[index].ms
    const start=performance.now()
    play.textContent='Pause'
    function step(t){
      const ms=offset+Math.max(0,t-start)
      let i=index
      while(i<last && frames[i+1].ms<=ms)i++
      if(index!==i)show(i)
      if(ms>=r.cutMs && frames[index].phase==='before')$('phase').textContent='DISCONNECTED'
      if(index===last)pause(true)
      else raf=requestAnimationFrame(step)
    }
    raf=requestAnimationFrame(step)
  }
  seek.onfocus=()=>pause()
  seek.oninput=()=>{show(seek.valueAsNumber);pause()}
  video.addEventListener('play',()=>pause())
  function stopMotion(){pause();video.pause()}
  motion.addEventListener('change',e=>{if(e.matches)stopMotion()})
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stopMotion()})
  await document.fonts.ready
  jump('before',false)
  $('inspection').hidden=false
  $('load').hidden=true
}
load().catch(()=>{
  $('load').textContent='The trace could not be verified. Open the raw recording to check the data.'
})

let reset
$('copy').onclick=async()=>{
  clearTimeout(reset)
  try{
    await navigator.clipboard.writeText($('cmd').textContent)
    $('copy').textContent='Copied'
    $('copied').textContent='Command copied to the clipboard.'
  }catch{
    const selection=window.getSelection()
    selection.selectAllChildren($('cmd'))
    $('copy').textContent='Selected'
    $('copied').textContent='Command selected. Press Control C or Command C to copy.'
  }
  reset=setTimeout(()=>{$('copy').textContent='Copy command'},1800)
}

import {verifyText} from './engine/browser.js'
import {makeRules} from './engine/game.js'
import {createRenderer} from './engine/public/art.js'
import {makeCore} from './engine/core.js'

const $=id=>document.getElementById(id)
const all=s=>[...document.querySelectorAll(s)]
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
// Use the change event as the single source for running animations. Polling
// matches on every paint can consume a preference change before it dispatches.
let reduceMotion=reduced.matches
reduced.addEventListener('change',event=>{reduceMotion=event.matches})

// Buttons keep native Tab, Space and Enter behavior. Navigation stays local
// to a group, including when assistive technology sends modified key events.
for(const group of all('[aria-describedby="choiceKeys"]'))group.onkeydown=event=>{
  if(event.altKey||event.metaKey||event.ctrlKey||event.shiftKey)return
  const buttons=[...group.querySelectorAll('button:enabled')]
  const current=buttons.indexOf(event.target)
  if(current<0)return
  let next
  if(event.key==='Home')next=0
  else if(event.key==='End')next=buttons.length-1
  else if(event.key==='ArrowRight')next=(current+1)%buttons.length
  else if(event.key==='ArrowLeft')next=(current+buttons.length-1)%buttons.length
  else return
  event.preventDefault()
  buttons[next].focus()
  buttons[next].click()
}
async function get(file,type='text'){
  const source = await fetch('engine/'+file)
  if(!source.ok)throw Error('Capture unavailable')
  return source[type]()
}
async function lab(){
  const text=await get('spark-rush.bwr')
  const output=$('report').parentElement
  let points=2
  function run(){
    const r=verifyText(text,makeRules(points))
    output.className='result '+(r.ok?'pass':'error')
    $('report').textContent=r.ok?'PASS   /   '+r.ticks+' ticks matched':'DIVERGED   /   tick '+r.divergence.tick
    $('detail').textContent=r.ok
      ? r.peakPlayers+' players  ·  '+r.actions+' actions  ·  '+r.events+' events\nAll scores and positions match.'
      : r.divergence.path+'\nexpected  '+r.divergence.expected+'     received  '+r.divergence.actual
    if (!reduceMotion)
      output.animate([{opacity:.3},{opacity:1}],{duration:260})
  }
  for(const btn of all('[data-points]'))btn.onclick=()=>{
    points=Number(btn.dataset.points)
    for(const b of all('[data-points]'))b.setAttribute('aria-pressed',String(b===btn))
    $('amount').textContent=String(points)
    output.className='result'
    $('report').textContent='Ready to compare'
    $('detail').textContent='Run the recorded inputs with this rule.'
  }
  $('check').onclick=run
  run()
  for(const button of all('[data-points],#check'))button.disabled=false
  reduced.addEventListener('change',()=>{
    if(reduceMotion)for(const animation of output.getAnimations())animation.cancel()
  })
}
lab().catch(()=>{$('report').textContent='Could not load the replay. Reload to retry.'})

async function tape(){
  const {frames,events}=await get('match.json','json')
  const canvas=document.querySelector('canvas')
  let renderer=createRenderer(canvas)
  const range=$('tick')
  const ticks=all('[data-tick]')
  const playback=$('play')
  let tick=+range.value,playing=false,stamp=0,last=0,raf,scores=''
  const frameAt=x=>frames.find(f=>f.tick>=x) || frames.at(-1)
  function paint(){
    const f=frameAt(tick)
    const frame={...f,pickups:f.world.pickups}
    if(playing && !reduceMotion && last && f.tick>last)
      for(const e of events)if(e.tick>last && e.tick<=f.tick && e.name==='spark')renderer.burst(e.data)
    renderer.draw(frame)
    if(last===f.tick)return
    last=f.tick
    canvas.closest('.player').classList.toggle('offline',f.players.some(p=>!p.connected))
    $('readout').textContent='TICK '+String(f.tick).padStart(4,'0')
    range.value=f.tick
    $('positions').textContent='Tick '+f.tick+'. '+f.players.map(p=>
      p.name+' at x '+Math.round(p.x)+', y '+Math.round(p.y)).join('. ')+'.'
    const status=f.players.map(p=>
      p.name+' '+p.score+(p.score===1?' point':' points')+(p.connected?'':', offline')).join('. ')
    range.setAttribute('aria-valuetext','Tick '+f.tick+' of '+range.max+'. '+status+'.')
    for(const btn of ticks)btn.setAttribute('aria-pressed',String(+btn.dataset.tick===f.tick))
    // Preserve the score list, and the reader's cursor, between score changes.
    if(status===scores)return
    scores=status
    $('score').replaceChildren(...f.players.map(p=>{
      const li=document.createElement('li')
      li.style.color=p.color
      li.textContent=p.name+' '+p.score+(p.connected?'':' • offline')
      return li
    }))
  }
  function step(now){
    if(!playing)return
    if(stamp)tick+=Math.min(100,now-stamp)*.027
    stamp=now
    if(tick>+range.max){
      if(reduceMotion){seek(+range.max);return}
      tick=+range.min
    }
    paint()
    raf=requestAnimationFrame(step)
  }
  function play(active){
    if(active===playing)return
    playing=active
    playback.textContent=active?'Pause':'Play'
    playback.setAttribute('aria-label',playback.textContent+' recorded match')
    stamp=0
    cancelAnimationFrame(raf)
    if(active){
      if(tick>=+range.max)tick=+range.min
      raf=requestAnimationFrame(step)
    }
    else {
      // Remove particles from a later event when jumping to an earlier tick.
      renderer=createRenderer(canvas)
      tick=+range.value
      paint()
    }
  }
  let automatic=true,onScreen=false
  function sync(){
    if(!onScreen||document.hidden)play(false)
    else if(automatic)play(!reduceMotion)
  }
  function seek(n,announce=true){
    automatic=false
    play(false)
    tick=n
    paint()
    if(announce)$('matchStatus').textContent=range.getAttribute('aria-valuetext')
  }
  for(const btn of ticks)btn.onclick=()=>seek(+btn.dataset.tick)
  range.onfocus=()=>seek(+range.value,false)
  range.oninput=()=>seek(+range.value,false)
  playback.onclick=()=>{
    automatic=false
    play(!playing)
    $('matchStatus').textContent=playing?'':range.getAttribute('aria-valuetext')
  }
  window.addEventListener('resize',paint)
  new IntersectionObserver(([entry])=>{onScreen=entry.isIntersecting;sync()}).observe(canvas)
  reduced.addEventListener('change',()=>{
    if(reduceMotion)play(false)
    else sync()
  })
  document.addEventListener('visibilitychange',sync)
  paint()
  for(const control of [...ticks,range,playback])control.disabled=false
}
tape().catch(()=>{
  $('readout').textContent='Please reload'
  $('matchStatus').textContent='Could not load the match. Reload to retry.'
})
let copyTimer
function copyLabel(label){
  $('copy').textContent=label
  $('copy').setAttribute('aria-label',label+' startup command')
}
copyLabel('Copy')
$('copy').onclick=async()=>{
  const code=$('copy').previousElementSibling
  clearTimeout(copyTimer)
  $('copyStatus').textContent=''
  try {
    await navigator.clipboard.writeText(code.textContent)
    copyLabel('Copied')
    $('copyStatus').textContent='Startup command copied to the clipboard.'
  } catch {
    const range=document.createRange()
    range.selectNodeContents(code)
    const selection=window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    copyLabel('Selected')
    $('copyStatus').textContent='Command selected. Press Control C or Command C to copy.'
  }
  copyTimer=setTimeout(()=>copyLabel('Copy'),1800)
}

function switches(selector, key, choose) {
  const buttons = all(selector)
  for (const b of buttons) b.onclick = () => {
    for (const option of buttons) option.setAttribute('aria-pressed',String(option===b))
    choose(b.dataset[key])
  }
  choose(buttons[0].dataset[key])
  for(const button of buttons)button.disabled=false
}
async function coins(){
  const [bug,fixed]=await Promise.all(['bug','fixed'].map(k=>get(k+'.json','json')))
  switches('[data-run]','run',name=>{
    const result=name==='bug'?bug:fixed
    $('reset').classList.toggle('removed',result.ok)
    $('codeState').textContent=result.ok?'Removed line of code':'Buggy line of code'
    $('outcome').parentElement.className='result '+(result.ok?'pass':'error')
    $('outcome').textContent=result.ok?'PASS   /   coin retained':'FAIL   /   coin lost at tick '+result.failures[0].tick
    $('states').replaceChildren(...Object.entries(result.phases).map(([name,phase],index)=>{
      const row=document.createElement('div')
      const count=document.createElement('strong')
      count.textContent=phase.values.coins
      const label=['Pickup','Offline','Return','Retry'][index]
      row.setAttribute('role','listitem')
      row.setAttribute('aria-label',label+', '+count.textContent+(phase.values.coins===1?' coin':' coins')+' at tick '+phase.tick)
      row.append(label,count,'t'+phase.tick)
      return row
    }))
    $('playcmd').textContent='node cli.mjs playtest examples/coins'+(result.ok?'':'/buggy')
    $('log').href='engine/'+name+'.json'
  })
}
coins().catch(()=>{$('outcome').textContent='Could not load the reports.'})

async function inspect(){
  const core=makeCore(await get('wirecore.wasm','arrayBuffer'))
  switches('[data-test]','test',mode=>{
    const order=mode==='skip'?[1,3,4]:[1,2,3,4]
    const bytes=new Uint8Array(order.length*12)
    order.forEach((seq,i)=>bytes.set(core.pack(seq,1,0,seq===3?1:0),i*12))
    const tape=mode==='bad'?bytes.slice(0,-1):bytes
    const r=core.inspectTape(tape)
    const bad=r.malformedIndex>=0
    $('hex').textContent=order.map((seq,i)=>'#'+seq+'  '+[...tape.slice(i*12,i*12+12)].map(n=>n.toString(16).padStart(2,'0')).join(' ')).join('\n')
    $('inspect').parentElement.className='result '+(bad||r.missed?'error':'pass')
    $('inspect').textContent=bad?'Malformed packet #'+(r.malformedIndex+1):r.missed?'Missing sequence #2':'All packets valid'
    $('summary').textContent=tape.length+' bytes   /   '+r.count+' decoded\n'+r.missed+' skipped   /   button presses '+r.presses
  })
}
inspect().catch(()=>{
  $('hex').textContent=''
  $('inspect').textContent='Could not load the Blood core. Reload to retry.'
})

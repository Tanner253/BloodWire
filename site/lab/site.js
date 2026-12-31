import {verifyText} from './engine/browser.js'
import {makeRules} from './engine/game.js'
import {createRenderer} from './engine/public/art.js'
import {makeCore} from './engine/core.js'

const $=id=>document.getElementById(id)
const all=s=>[...document.querySelectorAll(s)]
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
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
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
  $('check').disabled=false
  run()
}
lab().catch(()=>{$('report').textContent='Could not load the replay. Reload to retry.'})

async function tape(){
  const {frames,events}=await get('match.json','json')
  const canvas=document.querySelector('canvas')
  const {draw,burst}=createRenderer(canvas)
  const range=$('tick')
  const ticks=all('[data-tick]')
  let tick=51,playing=false,stamp=0,last=0,raf
  const frameAt=x=>frames.find(f=>f.tick>=x) || frames.at(-1)
  function paint(){
    const f=frameAt(tick)
    const frame={...f,pickups:f.world.pickups}
    if(playing && last && f.tick>last)for(const e of events)if(e.tick>last && e.tick<=f.tick && e.name==='spark')burst(e.data)
    draw(frame)
    if(last===f.tick)return
    last=f.tick
    canvas.closest('.player').classList.toggle('offline',f.players.some(p=>!p.connected))
    $('readout').textContent='TICK '+String(f.tick).padStart(4,'0')
    range.value=f.tick
    for(const btn of ticks)btn.setAttribute('aria-pressed',String(+btn.dataset.tick===f.tick))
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
    if(tick>+range.max)tick=+range.min
    paint()
    raf=requestAnimationFrame(step)
  }
  function play(active){
    playing=active
    $('play').textContent=active?'Pause':'Play'
    stamp=0
    cancelAnimationFrame(raf)
    if(active)raf=requestAnimationFrame(step)
  }
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  let automatic=true,onScreen=false
  function sync(){
    if(!onScreen||document.hidden)play(false)
    else if(automatic)play(!reduced.matches)
  }
  function seek(n){automatic=false;play(false); tick=n; paint()}
  for(const btn of ticks)btn.onclick=()=>seek(+btn.dataset.tick)
  range.oninput=()=>seek(+range.value)
  $('play').onclick=()=>{automatic=false;play(!playing)}
  window.addEventListener('resize',paint)
  new IntersectionObserver(([entry])=>{onScreen=entry.isIntersecting;sync()}).observe(canvas)
  reduced.addEventListener('change',sync)
  document.addEventListener('visibilitychange',sync)
  paint()
}
tape().catch(()=>{$('readout').textContent='Please reload'})
$('copy').onclick=async()=>{
  const code=$('copy').previousElementSibling
  try {
    await navigator.clipboard.writeText(code.textContent)
    $('copy').textContent='Copied'
  } catch {
    const range=document.createRange()
    range.selectNodeContents(code)
    const selection=window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    $('copy').textContent='Selected'
  }
  setTimeout(()=>{$('copy').textContent='Copy'},1800)
}

function switches(selector, key, choose) {
  const buttons = all(selector)
  for (const b of buttons) b.onclick = () => {
    for (const option of buttons) option.setAttribute('aria-pressed',String(option===b))
    choose(b.dataset[key])
  }
  buttons[0].click()
}
async function coins(){
  const [bug,fixed]=await Promise.all(['bug','fixed'].map(k=>get(k+'.json','json')))
  switches('[data-run]','run',name=>{
    const result=name==='bug'?bug:fixed
    $('reset').classList.toggle('removed',result.ok)
    $('outcome').parentElement.className='result '+(result.ok?'pass':'error')
    $('outcome').textContent=result.ok?'PASS   /   coin retained':'FAIL   /   coin lost at tick '+result.failures[0].tick
    $('states').replaceChildren(...Object.entries(result.phases).map(([name,phase],index)=>{
      const row=document.createElement('div')
      const count=document.createElement('strong')
      count.textContent=phase.values.coins
      row.append(['Pickup','Offline','Return','Retry'][index],count,'t'+phase.tick)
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
inspect().catch(()=>{$('hex').textContent='Could not load the Blood core.'})

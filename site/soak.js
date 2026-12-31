import {drawTrace} from './trace.js'
const id=name=>document.getElementById(name)
const seek=id('seekTrace'),play=id('playTrace'),worst=id('worstTrace'),info=id('traceInfo')
async function load(){
  const res=await fetch('soak.json')
  if(!res.ok)throw Error()
  const report=await res.json()
  const cuts=report.cuts
  if(!report.ok || report.cutsTruncated || cuts.length!==report.plannedCuts ||
     cuts.some(e=>e.confirmedBy!==report.players || e.offlineWitnesses!==report.players-1))throw Error()
  const last=e=>e.atMs+e.recoveryMs
  const slow=cuts.reduce((a,b)=>a.recoveryMs>b.recoveryMs?a:b)
  const total=Math.ceil(report.durationMs)
  seek.max=total
  await document.fonts.ready
  let raf=0,pos=total
  function show(time,focus){
    pos=Math.max(0,Math.min(total,time))
    seek.value=Math.round(pos)
    drawTrace(id('trace'),report,pos)
    const checked=cuts.filter(e=>last(e)<=pos).length
    const label=checked+' of '+cuts.length+' verified'
    const selected=focus ?? cuts.findLast(e=>e.atMs<=pos)
    const incident=selected?'Room '+selected.room+' · player '+selected.player+' · ':''
    const detail=!selected?'':incident+(pos>=last(selected)
      ?selected.confirmedBy+'/'+report.players+' confirmed in '+selected.recoveryMs.toFixed(1)+' ms'
      :'awaiting recovery')
    info.textContent=pos>=total?label+' · p95 '+report.recoveryMs.p95.toFixed(1)+' ms · slowest '+slow.recoveryMs.toFixed(1)+' ms':
      detail||label
    seek.setAttribute('aria-valuetext',(pos/1000).toFixed(2)+' seconds, '+label)
  }
  function pause(){
    cancelAnimationFrame(raf)
    raf=0
    play.textContent=pos>=total?'Replay 6×':'Play 6×'
    id('traceSummary').textContent=info.textContent
  }
  function run(from,end,rate,focus){
    pause()
    const start=performance.now()
    play.textContent='Pause'
    function step(now){
      show(Math.min(end,from+Math.max(0,now-start)*rate),focus)
      if(pos>=end)pause()
      else raf=requestAnimationFrame(step)
    }
    step(start)
  }
  seek.oninput=()=>{show(seek.valueAsNumber);pause()}
  play.onclick=()=>raf?pause():run(pos>=total?0:pos,total,6)
  worst.onclick=()=>{
    if(matchMedia('(prefers-reduced-motion: reduce)').matches){
      show(last(slow),slow)
      pause()
    }else run(slow.atMs,last(slow),.2,slow)
  }
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change',e=>{if(e.matches)pause()})
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pause()})
  show(total)
  seek.disabled=play.disabled=worst.disabled=false
}
load().catch(()=>{info.textContent='Playback unavailable. Download the raw data to inspect each cut.'})

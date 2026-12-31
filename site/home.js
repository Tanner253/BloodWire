const $=id=>document.getElementById(id)
const dialog=$('cinema')
let copyReset
$('copyCA').onclick=async()=>{
  const label=$('copyCA').querySelector('span')
  try{
    await navigator.clipboard.writeText($('ca').textContent)
    label.textContent='Copied'
  }catch{
    const range=document.createRange()
    range.selectNodeContents($('ca'))
    const selection=getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    label.textContent='Selected'
  }
  clearTimeout(copyReset)
  copyReset=setTimeout(()=>label.textContent='Copy',2000)
}
const movie=dialog.querySelector('video')
const trailerLabel=movie.getAttribute('aria-label')
function screenTest(soak){
  const file=soak?'soak.mp4':'trailer.mp4'
  if(movie.getAttribute('src')!==file)movie.src=file
  movie.setAttribute('aria-label',soak?'Recorded recovery test with 128 local clients and 192 socket cuts.':trailerLabel)
  $('movieTitle').textContent=soak?'RECOVERY TEST / 00:20':'FIRING RANGE / 00:40'
  dialog.showModal()
  movie.play().catch(()=>{})
}
$('watch').onclick=()=>screenTest(false)
$('watchSoak').onclick=()=>screenTest(true)
$('close').onclick=()=>dialog.close()
dialog.addEventListener('close',()=>dialog.querySelector('video').pause())
dialog.onclick=e=>{if(e.target===dialog && !dialog.contains(document.elementFromPoint(e.clientX,e.clientY)?.parentElement))dialog.close()}
$('copy').onclick=async()=>{
  try{await navigator.clipboard.writeText($('commands').textContent);$('copy').textContent='Copied'}
  catch{
    const r=document.createRange();r.selectNodeContents($('commands'))
    const s=getSelection();s.removeAllRanges();s.addRange(r)
    $('copy').textContent='Selected'
  }
  setTimeout(()=>$('copy').textContent='Copy commands',1700)
}
const show=new IntersectionObserver(items=>{
  for(const item of items)if(item.isIntersecting){
    item.target.classList.add('here')
    show.unobserve(item.target)
  }
},{threshold:.06})
for(const el of document.querySelectorAll('.chapter'))show.observe(el)
const rail=document.querySelector('.ticker')
rail.textContent=('   ✦   UNITY   /   GODOT   /   WEB   /   NATIVE BLOOD   /   12-BYTE INPUTS   /   60 HZ   /   MIT LICENSE   ').repeat(6)
async function matrix(){
  const data=await (await fetch('sweep.json')).json()
  const matrix=$('matrix')
  const buttons=[]
  function select(b,row){
    for(const el of buttons)el.setAttribute('aria-pressed',String(b===el))
    const p=row.profile
    $('case').textContent=row.players+' players · Seed '+row.seed+' · '+p.latency+' ms RTT · ±'+p.jitter+' ms jitter · '+p.loss+'% loss\n'+(row.ok?'PASS':'FAIL')+' / '+row.metrics.recoveryMs+' ms until all clients confirmed recovery'
  }
  let highlighted
  for(const name of ['clean','wifi','mobile','350,80,20']){
    const label=document.createElement('span')
    label.textContent=({'clean':'Clean',wifi:'Wi-Fi',mobile:'Mobile','350,80,20':'Stress'})[name]
    matrix.append(label)
    for(const item of data.cases.filter(row=>row.profile.name===name)){
      const b=document.createElement('button')
      b.style.setProperty('--strength',Math.max(.34,1-item.metrics.recoveryMs/1080))
      b.setAttribute('aria-label',label.textContent+' · '+item.players+' players · seed '+item.seed)
      b.onclick=b.onfocus=b.onpointerenter=()=>select(b,item)
      if(!highlighted||item.metrics.recoveryMs>highlighted.item.metrics.recoveryMs)highlighted={b,item}
      buttons.push(b);matrix.append(b)
    }
  }
  select(highlighted.b,highlighted.item)
}
matrix().catch(()=>{$('case').textContent='Could not load the network report.'})

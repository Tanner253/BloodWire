const $=id=>document.getElementById(id)
const dialog=$('cinema')
const compact=matchMedia('(max-width:900px)')
const menu=$('menu'),nav=$('navigation')
function menuState(open){
  menu.hidden=!compact.matches
  menu.setAttribute('aria-expanded',String(open))
  menu.querySelector('span').textContent=open?'−':'+'
  nav.hidden=compact.matches && !open
}
menu.onclick=()=>menuState(nav.hidden)
compact.addEventListener('change',()=>menuState(false))
document.addEventListener('keydown',event=>{
  if(event.key==='Escape' && compact.matches && !nav.hidden){
    menuState(false)
    menu.focus()
  }
})
nav.addEventListener('click',event=>{
  if(!compact.matches || !event.target.closest('a'))return
  menuState(false)
})
menuState(false)
const installCommand=$('commands').textContent.split('\n')[0]
const tasks={
  forge:[['forge'],'Open the printed URL. Select “Brew & drop receipt”. Your inventory should gain one potion across the disconnect and retry.'],
  project:[['restart-test my-game'],'Use a trusted existing project with game.mjs and a playtest.mjs keep list. Two real clients compare your chosen fields before and after a hard restart.'],
  restart:[['restart-test'],'Look for PASS and 2/2 seats. Two local clients score, the server process dies, and a new one must restore both players and accept new movement.'],
  doctor:[[], 'Look for “Ready for local multiplayer.” Two local clients must agree on a point and a reconnect. A failure includes a suggested fix.'],
  game:[['init my-game','dev my-game'],'The new my-game folder contains your editable starter. Open the local URL and choose “Open player 2”. Press Space in the first window. Both players should see one point.'],
  range:[['range'],$('expected').textContent],
  soak:[['soak --rooms 32 --players 4 --seconds 60 --cuts 6 --seed 17'],'After about one minute, look for 192/192 confirmed cuts. Recovery times vary by machine. The test uses loopback.']
}
function quickstart(){
  const kit=$('install').querySelector('input:checked').value==='kit'
  const [commands,expected]=tasks[$('task').value]
  const prefix=kit?'node cli.mjs ':'npx bloodwire '
  $('setupTitle').textContent=kit?'TERMINAL / ZIP':'TERMINAL / NPM'
  $('setupWhere').textContent=kit?'Extract the ZIP. In its BloodWire folder, run each line in order.':'In a new project folder, run each line in order.'
  $('commands').textContent=[...(kit?[]:[installCommand]),...['doctor',...commands].map(cmd=>prefix+cmd)].join('\n')
  $('expected').textContent=expected
  $('kitInfo').hidden=kit
  $('copy').textContent='Copy commands'
}
$('task').onchange=$('install').onchange=quickstart
$('repeatTest').onclick=()=>{$('task').value='soak';quickstart()}
quickstart()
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
  if(movie.getAttribute('src')!==file){
    const captions=$('movieCaptions')
    const mode=captions.track.mode
    captions.src=soak?'soak.vtt':'trailer.vtt'
    movie.src=file
    if(mode==='showing')captions.track.mode=mode
  }
  $('transcript').open=false
  $('rangeText').hidden=soak
  $('soakText').hidden=!soak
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
    for(const el of buttons){
      el.setAttribute('aria-pressed',String(b===el))
      el.tabIndex=b===el?0:-1
    }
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
      b.onclick=b.onfocus=()=>select(b,item)
      b.onkeydown=event=>{
        const i=buttons.indexOf(b)
        const columns=getComputedStyle(matrix).gridTemplateColumns.split(' ').length-1
        const target={ArrowRight:i+1,ArrowLeft:i-1,ArrowDown:i+columns,ArrowUp:i-columns,
          Home:0,End:buttons.length-1}[event.key]
        if(target===undefined || event.ctrlKey || event.metaKey || event.altKey)return
        event.preventDefault()
        buttons[Math.max(0,Math.min(buttons.length-1,target))].focus()
      }
      if(!highlighted||item.metrics.recoveryMs>highlighted.item.metrics.recoveryMs)highlighted={b,item}
      buttons.push(b);matrix.append(b)
    }
  }
  select(highlighted.b,highlighted.item)
}
matrix().catch(()=>{$('case').textContent='Could not load the network report.'})

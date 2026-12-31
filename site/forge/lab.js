import {makeCore} from '../lab/engine/core.js'
import rules from './rules.js'
const $=id=>document.getElementById(id)
const bottle=`<svg aria-hidden="true" viewBox="0 0 104 124"><defs><linearGradient id="tint" x2="0.5" y2="1"><stop stop-color="#ffd46f"/><stop offset="1" stop-color="#d42c19"/></linearGradient></defs>
<path d="M41 23v21C-8 66 8 117 52 117s60-51 11-73V23Z" fill="#301712" stroke="#ffe0b2" stroke-width="3"/>
<path d="M20 72q13-8 32 0t32 0C98 124 6 124 20 72" fill="url(#tint)"/>
<path d="M35 22h34M31 65q2-5 12-10" stroke="#ffdaad" stroke-linecap="round" stroke-width="5"/>
<path d="M40 6h24l-2 13H42Z" fill="#df8646"/><circle cx="45" cy="83" r="5" fill="#fff1bd"/><circle cx="62" cy="96" r="3" fill="#fff1bd"/></svg>`
function render(id,player){
  const parent=$(id)
  parent.dataset.extra=String(player.potions>1)
  parent.innerHTML=bottle.replaceAll('tint',id+'Tint')+'<div><strong></strong><small></small></div>'
  parent.querySelector('strong').textContent=player.potions===1?'1 potion':player.potions+' potions'
  parent.querySelector('small').textContent=player.leaves+' moonleaf · '+player.amber+' amber left'
}
async function experiment(){
  const bytes=await fetch('../lab/engine/wirecore.wasm')
  if(!bytes.ok)throw Error()
  const core=makeCore(await bytes.arrayBuffer())
  const buttons=[...document.querySelectorAll('[data-cut]')]
  function compare(cut){
    const a=rules.spawn(),b=rules.spawn()
    let committed=0
    function apply(){
      if(core.submission(committed,1,committed===1)===1){
        rules.action({player:b},'brew')
        committed=1
      }
      rules.action({player:a},'brew')
    }
    if(cut==='late')apply()
    apply()
    render('plain',a)
    render('confirmed',b)
    for(const button of buttons)button.setAttribute('aria-pressed',String(button.dataset.cut===cut))
    $('outcome').textContent=cut==='late'?
      'The first order already ran. A new order spends twice. The same order returns its original receipt.':
      'The first order never arrived. Both retries brew exactly one potion.'
  }
  compare('late')
  for(const button of buttons){button.disabled=false;button.onclick=()=>compare(button.dataset.cut)}
}
async function evidence(){
  const response=await fetch('runs.json')
  if(!response.ok)throw Error()
  const {trials}=await response.json()
  const menu=$('run')
  for(const trial of trials)menu.add(new Option('Run '+String(trial.trial).padStart(2,'0')+' / SIGKILL',String(trial.trial)))
  function select(){
    const {client,hostLog}=trials[menu.selectedIndex]
    const [before,receipt,after]=client.events
    const verified=JSON.parse(hostLog.at(-1).slice(5))
    const ms=(after.ms-before.ms).toFixed(1)
    $('log').textContent=`Receipt #${receipt.seq} from tick ${receipt.tick}. The replacement ran the recipe ${verified.runs} times. Both clients verified the inventory ${ms} ms after the initial inventory check.`
    const rows=[]
    for(const [name,field] of [['Moonleaf','leaves'],['Amber','amber'],['Potions','potions']]){
      const row=document.createElement('tr')
      const title=document.createElement('th')
      title.scope='row';title.textContent=name;row.append(title)
      for(const frame of [before,after])row.insertCell().textContent=frame[field]
      rows.push(row)
    }
    $('items').replaceChildren(...rows)
  }
  menu.disabled=false
  menu.onchange=select
  select()
}
$('copy').onclick=async()=>{
  try{await navigator.clipboard.writeText($('cmd').textContent);$('copy').textContent='Copied'}
  catch{const range=document.createRange();range.selectNodeContents($('cmd'));getSelection().removeAllRanges();getSelection().addRange(range);$('copy').textContent='Select and copy'}
}
experiment().catch(()=>{$('outcome').textContent='The Blood core could not load. Try the local SDK below.'})
evidence().catch(()=>{$('log').textContent='Run data unavailable. Download the results above.'})

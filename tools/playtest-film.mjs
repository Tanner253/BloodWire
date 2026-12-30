// Source: verification/{bug,fixed}.json from the two local CLI runs:
// node cli.mjs playtest examples/coins/buggy --json
// node cli.mjs playtest examples/coins --json
// Recreate this spot with node tools/playtest-film.mjs [--preview].
// The lanes illustrate the test. The balance changes are the reported values.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { renderFilm } from './film.mjs'

const root=resolve(import.meta.dirname,'..')
const read=name=>readFile(resolve(root,name),'utf8')
const source=await read('examples/coins/buggy/game.mjs')
const reset=source.split('\n').map(s=>s.trim()).find(s=>s.startsWith('if (!p.connected)'))
assert.equal(reset,'if (!p.connected) p.coins = 0')
assert.ok(!(await read('examples/coins/game.mjs')).includes(reset))
const sampleMarks=[.84,2.04,3.83,5.09,6.17,7.55,10.08,12.39,13.21,14.17,15.68,18.14]

async function report(name) {
  const raw=JSON.parse(await read('verification/'+name+'.json'))
  const phases=['before','offline','returned','after'].map(p=>raw.phases[p])
  assert.equal(raw.id,'p2')
  assert.equal(raw.ok,name==='fixed')
  assert.deepEqual(phases.map(p=>p.connected),[true,false,true,true])
  const values=phases.map(p=>p.values.coins)
  assert.deepEqual(values,raw.ok?[1,1,1,1]:[1,0,0,0])
  if(!raw.ok)assert.equal(raw.failures[0].tick,raw.phases.offline.tick)
  return {before:values[0],returned:values[2],tick:raw.phases.offline.tick}
}
const bug=await report('bug'),fixed=await report('fixed')
await renderFilm({name:'Playtest',duration:19.5,story,data:{bug,fixed,reset},samples:sampleMarks})

function story({bug,fixed,reset}) {
  const {c,W,paper,grey,hot,red,black,sin,cos,PI,TAU,ease,clamp,smooth,mix,rnd,
    type,title,number,halo,glow,circle,line,box,star,cross,heading,wires}=window.art
  const gold='#ffbb4a',yellow='#fff6b7'
  const command='bloodwire playtest my-game'
  // Turn a minted disc around its vertical axis. Each edge ridge is drawn in perspective.
  function coin(x,y,r,angle) {
    c.save();c.translate(x,y)
    const a=Math.max(.055,Math.abs(cos(angle))),b=sin(angle)*.20*r
    halo(0,0,2.26*r,2.26*r,'#ff6214',.66)
    c.save();c.scale(a,1)
    circle(-b/a*.5,0,r,'#b43b15')
    c.restore()
    box(-Math.abs(b)/2,-r,Math.abs(b),2*r,'#cd5b25')
    for(let i=0;i<60;i++){
      const v=PI*i/60,x=r*a*sin(v)*-Math.sign(b),y=r*cos(v)
      line(x-b*.5,y,x+b*.5,y,i%2?'#fea230':'#8a1e15',.013*r)
    }
    c.translate(b*.5,0);c.scale(a,1)
    const g=c.createLinearGradient(-.74*r,-r,.62*r,r)
    g.addColorStop(0,'#ff750a')
    g.addColorStop(.31,gold)
    g.addColorStop(.42,yellow)
    g.addColorStop(.53,gold)
    g.addColorStop(.91,'#f36912')
    g.addColorStop(1,'#ffe496')
    circle(0,0,r,g)
    circle(0,0,r*.978,yellow,.034*r)
    circle(0,0,r*.82,'#942812',r*.045)
    circle(0,0,r*.777,'#fff49b',r*.035)
    star(0,r*.044,.66*r,'#942509')
    star(0,0,.66*r,'#fff1aa')
    c.restore()
  }
  function dust(x,y,r,t,n=87,col=gold){
    const p=ease(t)
    c.save();c.globalAlpha*=1-smooth(t)
    for(let i=0;i<n;i++){
      const a=TAU*rnd(i+6)
      const len=r*mix(.15+rnd(i)*.83,.73+rnd(i)*1.31,p)
      const vx=cos(a)*len,vy=sin(a)*len
      line(x+vx,y+vy,x+vx*(1.17-p*.16),y+vy*(1.17-p*.16),i%2?col:paper,1+7*rnd(i+26))
    }
    c.restore()
  }
  function hook(t) {
    const hit=1.42
    wires(t+.52,92,93,-1)
    wires(t+1,907,114)
    const x=1280,y=485
    halo(x,y,510,500,red,.31)
    title('CAN A DISCONNECT',75,373,167,paper,'left',955)
    title('WIPE MY LOOT?',75,591+73*(1-ease((t-.14)/.4)),193,red,'left',936)
    if(t<hit)coin(x,y,203+12*sin(t*3),t*3.58+.4)
    else{
      const p=ease((t-hit)/.3)
      c.save();c.globalAlpha=p
      circle(x,y,203,'#ff523d6b',3)
      number('0',x,y,340+71*(1-p),red)
      c.restore()
      dust(x,y,229,(t-hit)/.85)
    }
  }
  function terminal(y,t){
    const p=ease(t/.54)
    type('>',95,y,89,red,'700 Mono','left')
    const width=type(command.slice(0,Math.max(1,Math.ceil(p*command.length))),187,y,79,paper,'700 Mono','left',-2.7,1294)
    if(t<.45||Math.floor(t*3)%2===0)box(187+width+8,y-41,6,82,red)
  }
  function setup(t) {
    wires(t+.5,915,91)
    halo(600,320,970,625,red,.22)
    title('TEST IT SOLO.',800,262,258,paper)
    terminal(555,t-.045)
    c.globalAlpha=ease((t-.33)/.3)
    type('Two automated players.',800,728,60,grey,'500 Mono')
    c.globalAlpha=1
  }
  function pilot(x,y,size,col,t,online=true){
    c.save();c.translate(x,y)
    if(online){
      halo(-size*.7,0,size*5,size*2.5,col,.29)
      for(let j=0;j<27;j++){
        const b=(rnd(j)-.5)*1.4*size,tx=-size*(.43+(rnd(j+10)+t*1.1)%1*3.1)
        line(tx,b,tx-size*(.8+3*rnd(j+11)),b,col+'70',.8+2*rnd(j))
      }
    }else c.setLineDash([8,8])
    c.beginPath();c.moveTo(size*1.15,0);c.lineTo(-size,-size*.77);c.lineTo(-size*.5,0)
    c.lineTo(-size,size*.77);c.closePath()
    if(online){glow(20,col);c.fillStyle=col;c.fill();glow()}
    c.lineWidth=3;c.strokeStyle=online?paper:grey;c.stroke()
    c.restore()
  }
  function lane(t,cut){
    const hit=1.05,dropped=t>=cut
    heading(dropped?'DISCONNECT P2.':'P2 GRABS A COIN.',dropped?t-cut:t,'BLOODWIRE')
    const x=823
    for(let i=0;i<2;i++){
      const y=395+346*i,col=i?red:paper
      const alive=!i||!dropped
      const at=i?mix(323,x+76,smooth(t/1.58)):322+t*173
      const coins=i&&t>=hit?bug.before:0
      c.save();c.beginPath();c.rect(0,y-159,W,319);c.clip()
      if(i)halo(799,y,950,159,red,alive ? .2 : .055)
      for(let j=0;j<21;j++){
        const dx=214+j*48
        cross(dx,y-97,3,'#f1dbce42');cross(dx,y+97,3,'#f1dbce42')
      }
      line(226,y,1180,y,alive?col+'63':'#a4939070',2)
      c.save();c.beginPath();c.rect(207,y-140,961,280);c.clip()
      if(i){
        if(t<hit)coin(x,y,74,3*t-.14)
        else if(t<hit+1.11){
          dust(x,y,87,t-hit)
          c.globalAlpha=1-smooth((t-hit-.64)/.42)
          type('+1',x+115,y-58-48*ease((t-hit)/.62),86,gold)
          c.globalAlpha=1
        }
      }
      pilot(at,y,59,col,t,alive)
      const fade=c.createLinearGradient(207,y,298,y)
      fade.addColorStop(0,black);fade.addColorStop(1,black+'00')
      box(207,y-139,92,278,fade)
      c.restore()
      title(i?'P2':'P1',86,y,93,alive?col:grey,'left')
      if(alive){
        type('COINS',1365,y-70,33,grey,'700 Mono','center',2)
        number(coins,1365,y+26,131,coins?gold:paper)
      } else {
        type('OFFLINE',1365,y,54,hot)
        line(at-53,y+65,at+53,y-65,red,8)
      }
      c.restore()
    }
    line(78,570,dropped?485:1522,570,'#ffc9bd45',1.5)
    line(78,910,1522,910,'#ffc9bd45',1.5)
    if(dropped){
      line(1115,570,1522,570,'#ffc9bd45',1.5)
      type('P1 stays online.',799,567,51,paper)
    }
  }
  function verdict(t,ok){
    const proof=ok?fixed:bug
    const k=ease((t-(ok ? .51 : .04))/.45)
    heading(ok?'RUN IT AGAIN.':'P2 REJOINS.',t,'BLOODWIRE')
    if(ok) terminal(336,t)
    else type('Coin lost while offline at tick '+bug.tick+'.',80,345,57,paper,'500 Mono','left',-1.5,1418)
    const x=1005,y=666
    c.save();c.globalAlpha=k
    halo(400,649,683,510,ok?'#ff7210':red,.21+.05*sin(t*4))
    title(ok?'PASS':'FAIL',79,y+62*(1-k),410,ok?paper:red,'left',655)
    line(803,462,803,866,'#cf9e9b6b',2)
    for(let i=0;i<2;i++){
      const xx=x+i*381
      type(i?'REJOINED':'BEFORE',xx,y-147,40,grey)
      number(i?proof.returned:proof.before,xx,y+63,307,i&&!ok?hot:gold)
    }
    const v=ease((t-(ok ? .81 : .25))/.28)
    const tip=1120+145*v
    line(1120,y+62,tip,y+62,paper,6)
    line(tip,y+62,tip-33*v,y+62-26*v,paper,6)
    line(tip,y+62,tip-33*v,y+62+26*v,paper,6)
    type('P2 COINS',1194,916,35,grey,'700 Mono','center',3)
    c.restore()
  }
  function fix(t) {
    heading('REMOVE THE RESET.',t,'game.mjs')
    const p=ease((t-1.13)/.53)
    halo(1032,522,725,426,red,.25)
    type(reset,800,513,84,p>.93?grey:paper,'700 Mono','center',-2.4,1390)
    if(p>0){
      glow(18)
      line(71,533,71+1458*p,533-44*p,red,10)
      star(71+1458*p,533-44*p,31,hot)
      glow()
    }
    wires(t,896,119,-1)
  }
  function closing(t) {
    wires(t,112,96);wires(t+1,927,87,-1)
    glow(24,'#f508216a')
    title('BLOODWIRE',800,408+133*(1-ease(t/.41)),348+6*t)
    glow()
    c.globalAlpha=ease((t-.07)/.29)
    type('Multiplayer SDK built with Blood.',800,646,57,paper,'500 Mono','center',-2)
    c.globalAlpha=ease((t-.16)/.42)
    type('github.com/Tanner253/BloodWire',800,767,48,paper)
    c.globalAlpha=1
  }
  window.cues=[[0,hook],[2.47,setup],[4.87,t=>lane(t,2.08)],
    [8.97,t=>verdict(t,false)],[11.64,fix],[13.8,t=>verdict(t,true)],[16.65,closing]]
}

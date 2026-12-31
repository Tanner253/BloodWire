// node tools/restart-film.mjs [--preview|--render] [--fixture .cache/restart-film/example.json]
// A fixture can only produce a marked layout preview in .cache. Release video,
// poster and captions require the same validated run.json as the public page.
import {chromium} from 'playwright-core'
import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {join,resolve,relative,isAbsolute} from 'node:path'
import {parseArgs} from 'node:util'
import assert from 'node:assert/strict'
import {captions,drawBoard,restartTrace} from '../site/restart/trace.js'

function makeFilm(r,stage,dummy) {
  const c=stage.getContext('2d')
  const paper='#fff1de',red='#ff493e',muted='#d6bfb5',mint='#82efc2',cyan='#63dfef'
  const clamp=n=>Math.min(1,Math.max(0,n))
  const lift=n=>1-(1-clamp(n))**4
  const pad=n=>String(n).padStart(4,'0')
  const decimal=n=>Number(n.toFixed(1))
  const pill=(x,y,w,h,color)=>{c.fillStyle=color;c.fillRect(x,y,w,h)}
  function text(value,x,y,size,color=paper,align='left',poster=false,max=1088){
    c.font=(poster?'400 ':'700 ')+size+'px '+(poster?'Poster':'OpenMono')+',monospace'
    c.textAlign=align
    c.fillStyle=color
    c.fillText(String(value),x,y,max)
  }
  const title=(value,x,y,size,color=paper,align='left',max)=>text(value,x,y,size,color,align,true,max)
  function glow(x,y,r,ink) {
    const g=c.createRadialGradient(x,y,0,x,y,r)
    g.addColorStop(0,ink+'73')
    g.addColorStop(.48,ink+'29')
    g.addColorStop(1,ink+'00')
    pill(x-r,y-r,2*r,2*r,g)
  }
  function heart(t,mid,strength,color) {
    const cursor=45+1110*t
    glow(cursor,mid,160,color)
    for(let layer=-3;layer<=3;layer++){
      c.beginPath()
      for(let x=0;x<1200;x+=2){
        const delta=x-cursor+layer*2
        const spike=(v,w)=>Math.exp(-(((delta-v)/w)**2))
        const y=mid+layer*3+strength*(26*spike(-26,10)-104*spike(-4,9)+57*spike(12,12)-12*spike(44,17)+
          5*Math.sin(.019*x+8*t+layer*.39))
        c.lineTo(x,y)
      }
      c.lineWidth=layer===0?4:1.3
      c.strokeStyle=layer===0?paper:color+'9f'
      c.stroke()
    }
  }
  function header(n,label) {
    text('BLOODWIRE',52,57,31,red)
    text(label,1148,55,26,muted,'right')
    for(let i=0;i<6;i++)pill(52+i*184,80,176,3,i<n?red:'#482724')
  }
  function footer(label) {
    pill(52,813,1096,2,'#492b29')
    text('BLOODWIRE.DEV',52,863,27,paper)
    text(label,1148,863,25,muted,'right')
  }
  const before=r.frames.filter(f=>f.phase==='before' && f.tick<=r.before.tick)
  const returned=r.frames.filter(f=>f.phase!=='before' && f.tick>=r.restored.tick && f.tick<=r.after.tick)
  function match(t,restored){
    const frames=restored?returned:before
    const first=restored?r.restored:(frames[0]||r.before)
    const end=restored?r.after:r.before
    const progress=clamp((t-(restored?14.5:2.8))/(restored?3.55:2.6))
    const startMs=frames[0]?.ms??0, span=(frames.at(-1)?.ms??0)-startMs
    const seen=frames.filter(f=>f.ms<=startMs+progress*span)
    const f=progress<=0?first:progress>=1?end:seen.at(-1)??first
    header(restored?5:2,restored?'INCLUDES A DELIBERATE INPUT DELAY':'SPARK RUSH   /   RECORDED POSITIONS')
    if(restored){
      title(decimal(r.recoveryMs)+' ms',47,201,112,mint,'left',605)
      text('FIRST DISCONNECT TO',1147,143,32,muted,'right')
      text('MOVEMENT VERIFIED',1147,192,40,paper,'right',526)
    }else{
      title('IN PLAY.',49,202,116)
      text('TICK '+pad(f.tick),1148,180,50,red,'right')
    }
    c.save()
    c.translate(94,230)
    c.scale(1012/960,1012/960)
    drawBoard(c,f,seen,t)
    c.restore()
    for(let i=0;i<2;i++){
      const x=i?625:53,p=f.players[i]
      const color=i?cyan:red
      text(p.id.toUpperCase(),x,789,39,color)
      const baseline=r.restored.players[i].ack
      const line=restored?'ACK '+baseline+(baseline===p.ack?'':' TO '+p.ack):p.score+(p.score===1?' PT':' PTS')
      text(line,x+79,789,38,paper,'left',435)
    }
    footer(restored?'BOTH CLIENTS   /   TICK '+pad(f.tick):'BOTH PLAYERS   /   BEFORE STOP')
  }
  function snapshot(f,x,visible,caption) {
    const y=291
    pill(x,y,530,363,visible?'#413530':'#291f1c')
    pill(x+2,y+2,526,359,'#110f10')
    text(caption,x+22,y+47,28,visible?paper:muted)
    text('TICK '+pad(f.tick),x+506,y+47,27,muted,'right')
    for(let i=0;i<2;i++){
      const p=f.players[i], row=y+70+139*i
      pill(x+21,row,487,1,'#482b26')
      text(p.id.toUpperCase(),x+23,row+65,41,i?cyan:red)
      title(visible?p.score+(p.score===1?' PT':' PTS'):'—',x+508,row+70,66,paper,'right',288)
      if(visible)text('X '+decimal(p.x)+'    Y '+decimal(p.y),x+24,row+114,29,muted,'left',478)
    }
  }
  return t=>{
    c.setTransform(stage.width/1200,0,0,stage.height/900,0,0)
    pill(0,0,1200,900,'#090708')
    glow(1040+Math.sin(t)*75,11,670,'#641018')
    glow(90,910,640,'#521314')
    for(let x=13;x<1200;x+=26)for(let y=9;y<900;y+=26)pill(x,y,2,2,'#fbb3a225')
    if(t<2.65){
      header(1,r.transport)
      const a=lift(t/.45)
      title(r.mode==='SIGKILL'?'KILL THE HOST.':'STOP THE HOST.',600,337+68*(1-a),202,paper,'center')
      heart(t/2.65,445,t>1?1:.64,red)
      c.save()
      c.globalAlpha=lift((t-.62)/.28)
      title('KEEP THE MATCH?',600,698-45*(1-c.globalAlpha),186,red,'center')
      c.restore()
      footer('RESTART TEST   /   TWO PLAYERS')
    }else if(t<6.2)match(t,false)
    else if(t<9.8){
      const u=t-6.2
      header(3,'HOST PROCESS   /   STOP REQUEST')
      title(r.mode,600,368+44*(1-lift(u/.3)),292,red,'center')
      heart(.11+u/4.7,471,1-lift((u-.05)/1.35),red)
      title(decimal(r.offlineMs)+' ms',52,726,170,paper,'left',617)
      text('FIRST DISCONNECT',1148,661,34,muted,'right',450)
      text('TO BOTH WELCOMES',1148,721,37,red,'right',450)
      footer('TWO CLIENTS   /   '+r.transport)
    }else if(t<14.3){
      const u=t-9.8
      header(4,'FIRST STATE WITH BOTH SEATS BACK')
      title('SAME SCORE.',49,246,154,paper)
      snapshot(r.before,52,true,'BEFORE')
      snapshot(r.restored,618,u>.5,'RESTORED')
      const scale=lift((u-.5)/.6)
      pill(53,684,1095*scale,4,mint)
      c.save()
      c.globalAlpha=scale
      text('2 / 2 SEATS   +   SCORES   +   POSITIONS',600,763,37,mint,'center')
      c.restore()
      footer('SERVER SNAPSHOTS   /   VERIFIED')
    }else if(t<19.9)match(t,true)
    else {
      header(6,'HOST CONFIGURATION')
      title('RUN YOUR OWN.',48,276+45*(1-lift((t-19.9)/.32)),177,paper)
      heart((t-19.9)/4.1,362,.5,red)
      text('SET A SEPARATE SECRET',55,459,32,red)
      text('BLOODWIRE_RECOVERY_KEY_FILE',55,521,51)
      text('KEEP THE SAME STORAGE AND VERSION',55,613,32,red)
      text('--recovery-dir /data/wire',55,684,49)
      text('--game-version spark-v1',55,753,49)
      footer('FULL RUN   /   BLOODWIRE.DEV/RESTART')
    }
    for(const cut of [2.65,6.2,9.8,14.3,19.9]){
      const d=(t-cut)/.24
      if(d>=0&&d<1) {
        const start=lift(d)*1240
        pill(start-120*(1-d),0,75*(1-d),900,'#ff493ec4')
        pill(start-32,0,6,900,paper)
      }
    }
    for(let y=0;y<900;y+=4)pill(0,y,1200,1,'#1606040d')
    if(dummy){
      pill(0,812,1200,88,'#101114')
      text('LAYOUT STUDY   /   SYNTHETIC FIXTURE',600,866,33,paper,'center')
    }
  }
}

const root=resolve(import.meta.dirname,'..'),cache=join(root,'.cache'),site=join(root,'site/restart')
const out=join(cache,'restart-film')
await mkdir(out,{recursive:true})
const {values:{fixture,preview,render,sample}}=parseArgs({options:{
  fixture:{type:'string'},preview:{type:'boolean'},render:{type:'boolean'},sample:{type:'boolean'},
}})
if(fixture){
  const rel=relative(cache,resolve(fixture))
  assert.ok(!rel.startsWith('..') && !isAbsolute(rel) && !render,'Fixture input is limited to .cache preview mode')
}
assert.ok([preview,render,sample].filter(Boolean).length<=1,'Choose --preview, --sample or --render')
const r=restartTrace(JSON.parse(await readFile(fixture?resolve(fixture):join(site,'run.json'),'utf8')))
const font=async name=>(await readFile(join(root,'site/lab/fonts',name+'.woff2'))).toString('base64')
const [poster,mono]=await Promise.all([font('anton'),font('openmono-brand-700')])
const browser=await chromium.launch({channel:'chrome',headless:true})
const width=sample?640:1440, fps=sample?12:30
let encoder
try{
  const page=await browser.newPage()
  await page.setContent('<style>@font-face{font-family:Poster;src:url(data:font/woff2;base64,'+poster+')}@font-face{font-family:OpenMono;font-weight:700;src:url(data:font/woff2;base64,'+mono+')}</style><canvas width="'+width+'" height="'+(width*.75)+'"></canvas>')
  await page.addScriptTag({content:drawBoard.toString()+'\n'+makeFilm.toString()})
  await page.evaluate(async ({r,dummy})=>{
    await Promise.all([document.fonts.load('400 42px Poster'),document.fonts.load('700 42px OpenMono')])
    const stage=document.querySelector('canvas'),draw=makeFilm(r,stage,dummy)
    const jpeg=canvas=>canvas.toDataURL('image/jpeg',.945).split(',')[1]
    window.shot=t=>{draw(t);return jpeg(stage)}
    const strip=document.createElement('canvas')
    strip.width=1440
    strip.height=1080
    const ctx=strip.getContext('2d')
    ;[1.68,3.35,5.93,6.82,9.25,12.01,15.75,19.13,22.24].forEach((t,i)=>{
      draw(t)
      ctx.drawImage(stage,i%3*480,Math.floor(i/3)*360,480,360)
    })
    window.sheet=jpeg(strip)
  },{r,dummy:!!fixture})
  const frame=async t=>Buffer.from(await page.evaluate(time=>window.shot(time),t),'base64')
  const contact=join(out,fixture?'layout.jpg':'preview.jpg')
  await writeFile(contact,Buffer.from(await page.evaluate(()=>window.sheet),'base64'))
  console.log('Contact sheet',contact)
  if(render||sample){
    const track=join(cache,'trailer/music-40s-50ada1678e16.wav')
    const effect=join(cache,'trailer/music-2s-6af485bfb0c6.wav')
    const dest=join(out,render?'demo.mp4':'sample.mp4')
    const mix=[
      '[1:a]atrim=start=8:end=32,asetpts=PTS-STARTPTS,afade=t=in:d=0.12,afade=t=out:st=22.8:d=1.2,volume=0.8[m]',
      '[2:a]asplit=4[a][b][c][d]','[a]adelay=630:all=1,volume=0.58[v]',
      '[b]adelay=6200:all=1,volume=0.86[w]','[c]adelay=10300:all=1,volume=0.6[x]',
      '[d]adelay=19900:all=1,volume=0.64[y]',
      '[m][v][w][x][y]amix=inputs=5:duration=first:normalize=0,alimiter=limit=.93:latency=true[audio]',
    ].join(';')
    encoder=spawn('ffmpeg',['-v','error','-y','-f','image2pipe','-framerate',String(fps),
      '-vcodec','mjpeg','-i','pipe:0','-i',track,'-i',effect,'-filter_complex',mix,
      '-map','0:v','-map','[audio]','-c:a','aac','-b:a','192k',
      '-vf','scale=in_range=full:out_range=limited:out_color_matrix=bt709,format=yuv420p',
      '-c:v','libx264','-threads','4','-crf','17','-preset','fast','-colorspace','bt709',
      '-color_primaries','bt709','-color_trc','bt709','-movflags','+faststart',dest],
      {windowsHide:true,stdio:['pipe','inherit','inherit']})
    const done=once(encoder,'exit')
    for(let n=0;n<24*fps;n++){
      if(!encoder.stdin.write(await frame(n/fps)))await once(encoder.stdin,'drain')
    }
    encoder.stdin.end()
    assert.equal((await done)[0],0)
    execFileSync('ffmpeg',['-v','error','-i',dest,'-f','null','-'],{windowsHide:true})
    const stamp=t=>new Date(Math.round(t*1000)).toISOString().slice(11,23)
    const vtt='WEBVTT\n\n'+captions(r).map(([a,b,text])=>stamp(a)+' --> '+stamp(b)+'\n'+text+'\n').join('\n')
    await writeFile(join(render?site:out,'demo.vtt'),vtt)
    await writeFile(join(render?site:out,'poster.jpg'),await frame(1.68))
    console.log('Encoded and decoded '+24*fps+' frames',dest)
  }
}finally{
  if(encoder?.exitCode===null)encoder.kill()
  await browser.close()
}

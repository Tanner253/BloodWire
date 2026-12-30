// Re-render with the local original soundtrack and shot effect.
// node tools/trailer.mjs [--preview] or node tools/trailer.mjs score.wav shot.wav
import {createServer} from 'node:http'
import {once} from 'node:events'
import {spawn,execFileSync} from 'node:child_process'
import {resolve,join,extname} from 'node:path'
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'
import {compare,target} from '../examples/range/public/rules.js'
import {createRewind} from '../web/rewind.js'
import {makeCore} from '../web/core.js'
const root=resolve(import.meta.dirname,'..'),out=resolve(root,'.cache/trailer')
await mkdir(out,{recursive:true})
const core=makeCore(await readFile(join(root,'web/wirecore.wasm')))
const shot={seq:1,tick:216,...target(216)}
const report=compare(createRewind,core,shot,9),stale=compare(createRewind,core,shot,15)
assert.deepEqual([report.current,report.rewound,stale.rewound],['miss','hit','stale'])
const load=name=>readFile(join(root,'verification',name+'.json'),'utf8').then(JSON.parse)
const run=await load('sweep'),match=await load('match')
assert.equal(run.passed,48)
assert.ok(run.cases.every(r=>r.ok&&r.checks.confirmed===r.players&&r.checks.keep.includes('score')))
assert.equal(match.away,231)
assert.equal(match.back,249)
const fps=30, duration=40
const server=createServer(async(req,res)=>{
  const file=req.url.split('?')[0].slice(1)||'index.html'
  if(!/^[a-zA-Z0-9_/-]+\.[a-zA-Z0-9]+$/.test(file))return res.writeHead(404).end()
  try{
    const data=await readFile(join(root,'site',file))
    res.setHeader('Content-Type',({'.js':'text/javascript','.html':'text/html','.css':'text/css','.png':'image/png','.woff2':'font/woff2','.wasm':'application/wasm'})[extname(file)]||'text/plain')
    res.end(data)
  }catch{res.writeHead(404).end()}
})
server.listen(0,'127.0.0.1');await once(server,'listening')
async function setup({report,stale,run,match}){
  const {makeRenderer}=await import('./range/draw.js')
  const {target}=await import('./range/rules.js')
  const {renderHeart}=await import('./heart.js')
  const img=new Image();img.src='range/ridge.png'
  const heart=document.querySelector('#engraving')
  await Promise.all([img.decode(),heart.decode(),document.fonts.load('120px Poster'),document.fonts.load('700 46px OpenMono')])
  const W=1920,H=1080
  const canvas=(w=W,h=H)=>{const el=document.createElement('canvas');el.width=w;el.height=h;return el}
  const stage=canvas(),scene=canvas(),ctx=stage.getContext('2d',{alpha:false})
  const draw=makeRenderer(scene,img)
  const red='#ff4337',bleach='#fff0d9',dim='#c5b9ae',pitch='#070707',mint='#9dffe0'
  const pulse=document.querySelector('#pulse'),ecg=document.querySelector('#ecg')
  const {sin,cos,PI,floor,round,max,min,abs}=Math
  const clip=x=>min(1,max(0,x)),ease=x=>1-(1-clip(x))**3,mix=(a,b,u)=>a+(b-a)*u
  const alpha=n=>{ctx.globalAlpha=clip(n)}
  const rect=(x,y,w,h,col)=>{ctx.fillStyle=col;ctx.fillRect(x,y,w,h)}
  const line=(x,y,u,v,col,w=2)=>{ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(u,v);ctx.lineWidth=w;ctx.strokeStyle=col;ctx.stroke()}
  const circle=(x,y,r,col)=>{ctx.fillStyle=col;ctx.beginPath();ctx.arc(x,y,r,0,PI*2);ctx.fill()}
  function text(s,x,y,size,color=bleach,align='left',maxwidth=1750,face='700 OpenMono'){
    ctx.fillStyle=color;ctx.font=face.replace(' ',' '+size+'px ');ctx.textAlign=align;ctx.textBaseline='alphabetic'
    ctx.fillText(s,x,y,maxwidth)
  }
  const title=(s,x,y,size,col=bleach,a='left',mw=1750)=>text(s,x,y,size,col,a,mw,'400 Poster')
  function aura(x,y,r,col='#ff342122'){
    const g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,col);g.addColorStop(1,'transparent')
    rect(x-r,y-r,r*2,r*2,g)
  }
  const noise=canvas(480,270),nctx=noise.getContext('2d')
  let seed=7361
  for(let i=0;i<9000;i++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0
    nctx.fillStyle='rgba(255,210,162,.15)';nctx.fillRect(seed%480,(seed>>>9)%270,1,1)
  }
  function backing(t){
    rect(0,0,W,H,pitch)
    aura(460+200*sin(t),530,970,'#70101249')
    for(let i=-2;i<22;i++){
      line(i*96+t*13%96,0,i*96+t*13%96,H,'#ffffff09',1)
      line(0,i*96,W,i*96,'#ffffff09',1)
    }
  }
  function header(s,tag){
    text(s,96,101,31,red)
    text(tag,1824,101,31,dim,'right')
    line(96,138,1824,138,'#654341')
  }
  function stamp(s,x,y,sz,color=red){
    const w=s.length*sz*.64+48
    rect(x,y-sz-10,w,sz+32,color);text(s,x+24,y,sz,pitch)
  }
  function ticker(t,k,lo=216,hi=225){
    const x=140,y=908,w=1640
    line(x,y,W-x,y,'#997977',3)
    for(let i=0;i<=hi-lo;i++){
      const p=x+i*w/(hi-lo)
      const visible=i+lo<=k
      rect(p-3,y-14,6,28,visible?red:dim)
      text(String(i+lo),p,y+69,30,visible?bleach:dim,'center')
    }
    const p=x+(k-lo)*w/(hi-lo)
    line(x,y,p,y,red,8);circle(p,y,14,bleach);aura(p,y,86,'#ff3b2ca8')
  }
  const focus=target(216)
  function lane(k,t,scale=1,anchorY=510,opts={}){
    draw({tick:k,aim:{x:focus.x,y:focus.y},showHud:false,...opts})
    ctx.imageSmoothingEnabled=false
    ctx.drawImage(scene,960-960*scale,anchorY-2*focus.y*scale,W*scale,H*scale)
    const fade=ctx.createLinearGradient(0,0,0,H)
    fade.addColorStop(0,'#000000b0');fade.addColorStop(.27,'#00000000');fade.addColorStop(.68,'#00000000');fade.addColorStop(1,'#000000ea')
    rect(0,0,W,H,fade)
  }
  function targetSight(x,y,w,col){
    for(const a of [1,-1])for(const b of [1,-1]){
      line(x+w*a,y+w*b,x+(w-30)*a,y+w*b,col,5)
      line(x+w*a,y+w*b,x+w*a,y+(w-30)*b,col,5)
    }
  }
  function intro(t){
    const k=round(216+min(0,t-2.1)*39)
    const aim=target(k)
    const fired=t>2.08
    lane(k,t,1+.08*t,542,{aim:{x:mix(477,aim.x,ease(t/.6)),y:mix(230,aim.y,ease(t/.6))},report:fired?report:null,elapsed:t-2.1})
    text('01 / FIRING RANGE',92,101,33)
    text('60 HZ',1824,101,33,bleach,'right')
    stamp('150 MS DELAY',96,183,31)
    title('I HIT THAT.',90,958+80*(1-ease(t*5)),210,bleach)
    text('FIRE  /  '+k,1824,965,39,bleach,'right')
  }
  function miss(t){
    const k=216+9*ease(t/.55)
    lane(k,t,1.87+.06*t,430)
    const shot=target(k)
    targetSight(960,430,97,bleach)
    stamp('SERVER  /  TICK '+round(k),88,120,33)
    text('+150 MS',1820,120,38,bleach,'right')
    rect(0,724,1920,356,'#060505ee')
    title('SERVER SAYS',88,984,174)
    title(report.current.toUpperCase()+'.',1825,984,239,red,'right')
    if(t<.11){alpha(.55*(1-t/.11));rect(0,0,W,H,bleach);alpha(1)}
  }
  function rewind(t){
    const u=ease((t-.4)/1.2),k=round(225-u*9)
    lane(k,t,1.55-.23*u,488,{report:u===1?report:null,elapsed:t-1.6})
    rect(0,0,W,164,'#080606e8')
    title('REWIND 9 TICKS',85,125,99)
    if(u===1)title('HIT.',1826,125,114,mint,'right')
    else text('150 MS / '+k,1824,108,42,bleach,'right')
    rect(0,825,1920,255,'#080606e8')
    ticker(t,k)
  }
  function organ(t,x,y,size){
    renderHeart(t*1.8%1,max(0,1-t*1.8),108)
    ctx.save();ctx.globalCompositeOperation='screen'
    ctx.drawImage(heart,x,y,size,size)
    ctx.drawImage(pulse,x,y,size,size)
    ctx.restore()
  }
  function brand(t,final=false){
    backing(t)
    const u=ease(t/.35)
    const x=78-110*(1-u)
    organ(t,881+138*(1-u),26,1020)
    title('BLOOD',x,427,340,bleach,'left',857)
    title('WIRE',x,765,360,red,'left',820)
    if(!final){
      text('MULTIPLAYER SDK',x+8,905,50)
      text('CORE WRITTEN IN BLOOD',x+8,970,32,dim)
    }else{
      stamp('PLAY AT BLOODWIRE.DEV',x+12,904,48)
      text('OPEN SOURCE  /  v0.4 ALPHA',x+14,1003,32,dim)
    }
  }
  function setupGame(t){
    backing(t)
    header('01   /   EXTRACT THE DEVKIT','NODE.JS 22.14+')
    title('START THE SERVER.',86,371,181)
    rect(95,467,1730,178,'#1c1718')
    const cmd='node cli.mjs range',k=round(clip((t-.14)/1.08)*cmd.length)
    text('>',138,583,77,red)
    text(cmd.slice(0,k),223,583,76)
    rect(223+45.6*k,509,31,84,red)
    alpha(ease((t-1.18)/.28))
    text('http://127.0.0.1:8791/',100,762,49,mint)
    text('Open a second player. Fire at the drone.',100,880,53,bleach)
    alpha(1)
  }
  function code(t){
    backing(t)
    header('02   /   VALIDATE THE SHOT','SERVER  /  JAVASCRIPT')
    const rows=[
      ['history.record(tick, bodies)',0,bleach],
      ['const shot = history.shoot({',.65,bleach],
      ['  shooter: player.id, seq,',1.03,dim],
      ['  tick: viewTick, dx, dy, dz,',1.45,red],
      ['  allowedAgeTicks: 12',2.1,mint],
      ['})',2.25,bleach]
    ]
    for(const [i,[s,at,col]] of rows.entries()){
      const u=ease((t-at)/.24)
      alpha(u)
      text('0'+(i+1),100,290+i*125,37,'#987574')
      text(s,220+65*(1-u),290+i*125,79,col,'left',1590)
    }
    alpha(1)
  }
  function guard(t){
    const q=ease((t-.6)/1),n=round(9+6*q),ok=n<=12
    lane(216,t,1.36,460,{trace:true,report:{...report,tick:216+n}})
    rect(0,0,W,196,'#0c0808ec')
    title('SET A HARD LIMIT.',85,144,118)
    text('MAX 200 MS',1828,123,43,bleach,'right')
    rect(0,769,W,311,'#080606ed')
    title(Math.round(n*1000/60)+' MS',80,1000,201)
    title(ok?'HIT':'TOO OLD',1824,1000,188,ok?mint:red,'right')
  }
  function interop(t){
    backing(t);header('03   /   FOUR CLIENTS IN ONE ROOM','LOCAL MATCH  /  RECORDED')
    const tick=round(t<1.5?190+27*t:t<3?231+(t-1.5)*11:249+30*(t-3))
    const frames=match.frames
    const f=frames.find(f=>f.tick>=tick)
    const offline=!f.players[1].connected
    title(offline?'UNITY OFFLINE.':tick>246?'SAME SEAT. SAME SCORE.':'CUT THE CONNECTION.',90,333,145,offline?red:bleach)
    const colors=[mint,red,'#f1c3ff',bleach]
    const map=(p)=>[117+p.x*1.1,362+p.y*1.22]
    for(const p of f.world.pickups) {
      const [x,y]=map(p);aura(x,y,34,'#ff422287');circle(x,y,7,bleach)
    }
    for(const [i,p] of f.players.entries()){
      const color=colors[i]
      for(const old of frames.filter(o=>o.tick>=f.tick-24&&o.tick<f.tick)){
        const [x,y]=map(old.players[i])
        alpha(1-(f.tick-old.tick)/26);circle(x,y,8,color)
      }
      alpha(p.connected?1:.35)
      const [x,y]=map(p)
      ctx.save();ctx.translate(x,y);ctx.rotate(Math.atan2(p.dy,p.dx))
      ctx.fillStyle=color;ctx.beginPath();ctx.moveTo(34,0);ctx.lineTo(-22,20);ctx.lineTo(-13,0);ctx.lineTo(-22,-20);ctx.closePath();ctx.fill();ctx.restore()
      text('P'+(i+1),x,y-32,30,color,'center')
      alpha(1)
      const Z=474+i*103
      text('P'+(i+1)+' '+p.name,1285,Z,43,color)
      text(String(p.score),1810,Z,53,color,'right')
      if(!p.connected)line(1280,Z-16,1669,Z-16,red,5)
    }
    text('TICK '+String(f.tick),1285,974,32,dim)
  }
  function sweep(t){
    backing(t)
    header('04   /   AUTOMATE FAILURE','LOCAL RUN  /  INJECTED FAULTS')
    text('node cli.mjs sweep template --players 2,3,4',94,245,55)
    text('  --profile clean --profile wifi --profile mobile',94,312,46,dim)
    text('  --profile 350,80,20 --seeds 17,41,97,321',94,376,46,dim)
    const k=round(48*clip((t-.1)/2.75))
    for(let i=0;i<48;i++){
      const x=95+i%12*146,y=445+floor(i/12)*126
      rect(x,y,125,105,i<k?red:'#281717')
      if(i<k)text('OK',x+62,y+68,45,pitch,'center')
    }
    text('Cuts verified',95,1020,37,dim)
    text(k+' / 48',1825,1020,46,bleach,'right')
  }
  function proof(t){
    backing(t);organ(t,930,38,996)
    title('48 / 48',66,514,399,red,'left',875)
    title('SCORES KEPT.',77,722,144,bleach,'left',906)
    text('Every client checked the result.',83,838,40,dim)
    text('Local tests • 2 to 4 players each',82,928,32,dim)
  }
  const edit=[[0,intro],[2.4,miss],[4.9,rewind],[8,brand],[11,setupGame],[14.6,code],[19,guard],[22.5,interop],[27.2,sweep],[32,proof],[36,t=>brand(t,true)]]
  function render(t){
    const [at,drawShot]=edit.filter(([at])=>at<=t).at(-1)
    ctx.save();rect(0,0,W,H,pitch)
    drawShot(t-at)
    ctx.globalCompositeOperation='screen'
    ctx.globalAlpha=.32;ctx.drawImage(noise,0,0,W,H)
    ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over'
    if(at>2.4&&t-at<.14){
      const r=(t-at)/.14
      rect(W*(r-.25),0,W*.16,H,red)
      rect(W*(r-.06),0,W*.06,H,bleach)
    }
    if(t>=39.65){alpha((t-39.65)/.35);rect(0,0,W,H,'black')}
    ctx.restore()
    return stage
  }
  window.take=t=>render(t).toDataURL('image/jpeg',.944).split(',')[1]
  window.stills=()=>{
    const sheet=canvas(1600,1125),s=sheet.getContext('2d')
    ;[.8,2.2,3.6,5.3,7,9.5,12.9,17.9,19.5,21.8,23.4,24.4,26.3,28,30.9,34.2,37.9].forEach((t,i)=>s.drawImage(render(t),i%4*400,floor(i/4)*225,400,225))
    return sheet.toDataURL('image/jpeg',.94).split(',')[1]
  }
  window.cover=()=>{
    const p=canvas(1200,630),s=p.getContext('2d')
    s.drawImage(render(9.45),0,-22,1200,675)
    return p.toDataURL().split(',')[1]
  }
}
const browser=await chromium.launch({channel:'chrome'})
let encoder
try{
  const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'})
  await page.goto('http://127.0.0.1:'+server.address().port+'/')
  await page.evaluate(setup,{report,stale,match,run})
  await writeFile(join(out,'sheet.jpg'),Buffer.from(await page.evaluate(()=>window.stills()),'base64'))
  await writeFile(join(root,'site/poster.png'),Buffer.from(await page.evaluate(()=>window.cover()),'base64'))
  if(!process.argv.includes('--preview')){
    const [music,fx]=process.argv.slice(2)
    if(!music||!fx)throw Error('Pass the soundtrack and sound effect paths')
    const visual=join(out,'video.mp4')
    encoder=spawn('ffmpeg',['-hide_banner','-loglevel','error','-y','-f','image2pipe','-framerate',String(fps),'-vcodec','mjpeg','-i','pipe:0','-an','-pix_fmt','yuv420p','-vf','scale=in_range=full:out_range=limited:out_color_matrix=bt709,format=yuv420p','-c:v','libx264','-threads','6','-crf','17','-preset','fast','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709',visual],{windowsHide:true,stdio:['pipe','inherit','inherit']})
    const done=once(encoder,'exit')
    for(let frame=0;frame<duration*fps;frame++){
      const jpg=await page.evaluate(t=>window.take(t),frame/fps)
      if(!encoder.stdin.write(Buffer.from(jpg,'base64')))await once(encoder.stdin,'drain')
      if(frame%180===0)console.log('Frame',frame)
    }
    encoder.stdin.end()
    if((await done)[0])throw Error('Visual encode failed')
    const mix='[1:a]volume=0.80,afade=t=out:st=38.6:d=1.35[score];[2:a]asplit=3[a][b][c];[a]adelay=2100:all=1,volume=0.70[x];[b]adelay=6500:all=1,volume=0.78[y];[c]areverse,adelay=3000:all=1,volume=0.30[z];[score][x][y][z]amix=inputs=4:normalize=0:duration=first,alimiter=limit=0.94:latency=true[final]'
    execFileSync('ffmpeg',['-loglevel','error','-y','-i',visual,'-i',music,'-i',fx,'-filter_complex',mix,'-map','0:v','-map','[final]','-c:v','copy','-c:a','aac','-b:a','192k','-movflags','+faststart',join(out,'BloodWire.mp4')],{windowsHide:true})
  }
}finally{
  if(encoder?.exitCode===null)encoder.kill()
  await browser.close()
  server.close()
}

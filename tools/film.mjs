// Render offline with node tools/film.mjs [--preview]. Chrome handles the type and vectors.
// Every frame is a pure function of time. All score and match data come from the verifier.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { verifyReplay } from '../replay/index.mjs'
import { makeRules } from '../template/game.mjs'

const root = resolve(import.meta.dirname, '..')
const out = join(root, '.cache', 'film')

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  const file = join(root, 'replay', 'spark-rush.bwr')
  const changed = verifyReplay(file, makeRules(2))
  const fixed = verifyReplay(file, makeRules(1))
  const d = changed.divergence
  assert.deepEqual([changed.ok,d.tick,d.path,d.expected,d.actual], [false,7,'players[1].score',1,2])
  assert.deepEqual([fixed.ok,fixed.ticks,fixed.inputs], [true,9,18])
  const rows = (await readFile(file,'utf8')).trim().split('\n').map(JSON.parse)
  const tape = [rows.filter(r=>r.hook==='action').at(-1).expected, ...rows.filter(r=>r.hook==='tick').map(r=>r.expected)]
  assert.equal(tape.length, fixed.ticks + 1)
  assert.equal(tape[d.tick].events[0].name,'spark')
  assert.equal(tape[d.tick].players[1].score, d.expected)
  console.log('Verified',d,'Restored',fixed.ticks,'ticks,',fixed.inputs,'inputs.')
  await renderFilm({
    name:'BloodWire',duration:19.5,story:replayStory,data:{d,tape,fixed},
    samples:[1.4,2.95,3.7,5.12,6.16,7.42,8.44,10.03,11.93,14.52,15.66,18.4]
  })
}

async function studio(fonts) {
  for (const [i,data] of fonts.entries()) {
    const face = new FontFace(i?'Mono':'Poster','url(data:font/woff2;base64,'+data+')',
      {weight:['400','500','700'][i]})
    document.fonts.add(await face.load())
  }
  const W=1600,H=1000, canvas=document.querySelector('canvas')
  const c=canvas.getContext('2d',{alpha:false,willReadFrequently:true})
  const paper='#fff6e9', red='#ff293e', hot='#ff6054', black='#080607', grey='#baaca7'
  const {sin,cos,PI}=Math, TAU=PI*2
  const clamp=x=>Math.max(0,Math.min(1,x))
  const mix=(a,b,t)=>a+(b-a)*t
  const ease=t=>1-(1-clamp(t))**4
  const smooth=t=>clamp(t)**2*(3-2*clamp(t))
  const rnd=i=>{const a=sin(i*47.77+953.01)*39433;return a-Math.floor(a)}
  const pad=n=>('0'+n).slice(-2)
  function box(x,y,w,h,col){c.fillStyle=col;c.fillRect(x,y,w,h)}
  function line(x,y,xx,yy,col,w=1){
    c.beginPath();c.moveTo(x,y);c.lineTo(xx,yy)
    c.lineWidth=w;c.strokeStyle=col;c.stroke()
  }
  function circle(x,y,r,col,w=0){
    c.beginPath();c.arc(x,y,r,0,TAU)
    if(w){c.lineWidth=w;c.strokeStyle=col;c.stroke()}
    else {c.fillStyle=col;c.fill()}
  }
  function halo(x,y,w,h,col='#ff092b',a=.35){
    c.save()
    c.translate(x,y);c.scale(w,h)
    const g=c.createRadialGradient(0,0,0,0,0,1)
    g.addColorStop(0,col);g.addColorStop(.33,col+'8a');g.addColorStop(1,col+'00')
    c.globalAlpha*=a;box(-1,-1,2,2,g);c.restore()
  }
  function glow(blur=0,color=red){c.shadowBlur=blur;c.shadowColor=blur?color:'transparent'}
  // Center using actual ink bounds. Anton and the old style numerals have very different metrics.
  function type(s,x,y,px,col=paper,face='700 Mono',align='center',spacing=0,fit=1500) {
    const [w,font]=face.split(' ')
    c.font=w+' '+px+'px '+font;c.letterSpacing=spacing+'px'
    s=String(s)
    c.textBaseline='alphabetic';c.textAlign='left'
    let m=c.measureText(s)
    const width=m.actualBoundingBoxLeft+m.actualBoundingBoxRight
    if(width>fit) return type(s,x,y,px*fit/width-.5,col,face,align,spacing,fit)
    c.fillStyle=col
    c.fillText(s,x+m.actualBoundingBoxLeft-(align==='left'?0:align==='right'?width:width/2), y+(m.actualBoundingBoxAscent-m.actualBoundingBoxDescent)/2)
    return m.width
  }
  const title=(s,x,y,px,col=paper,align='center',fit=1420)=>type(s,x,y,px,col,'400 Poster',align,-px*.018,fit)
  const number=(s,x,y,px,col=paper)=>type(s,x,y,px,col,'400 Georgia','center',-px*.063)
  function star(x,y,r,col=paper,a=0) {
    c.save();c.translate(x,y);c.rotate(a);c.beginPath()
    c.moveTo(r,0)
    for(let j=0;j<4;j++){
      c.quadraticCurveTo(.115*r,.115*r,0,r)
      c.rotate(PI/2)
    }
    c.fillStyle=col;c.fill();c.restore()
  }
  function cross(x,y,r=10,col='#fff2db80'){
    line(x-r,y,x+r,y,col,1.6);line(x,y-r,x,y+r,col,1.6)
  }
  // Hand-drawn bundles of signal traces, with glints that travel along the same curves.
  function wires(t,y,amp,dir=1) {
    c.save()
    halo(W*.48,y,1200,amp*1.8+50,'#ec0315',.24)
    function trace(x,q){
      const u=x/1600,b=t*dir
      const v=sin(u*6+b*1.1+q*.85)*sin(u*3.4-b*.72-q*.55)
      return y+amp*(v+sin(u*12-b*.6+q*.35)*.3+q*.14)
    }
    for(let j=-19;j<=19;j++){
      const q=j/19
      c.beginPath()
      for(let x=-8;x<=W+8;x+=8)c.lineTo(x,trace(x,q))
      c.lineWidth=j%9===0?2.5:.7+rnd(j)*.8
      c.strokeStyle=j===0?hot:j%9===0?red:'#ff152c80'
      if(j%9===0)glow(16)
      c.stroke();glow()
      if(j%4===0){
        const u=((100+t*dir*(.17+rnd(j)*.12)+rnd(j+78))%1)*W
        const h=trace(u,q), r=2+rnd(j)*3.8
        halo(u,h,40,40,red,.7);circle(u,h,r,paper)
      }
    }
    c.restore()
  }
  function wordmark(t,end){
    const stage=ease(t/.63),u=t+(end?2:0)
    halo(800,480,1020,740,'#de071d',.14)
    wires(u,(end?85:128)-(1-stage)*43,end?87:116,-1)
    wires(u+.4,(end?933:898)+(1-stage)*46,end?89:108)
    const y=end?363:451
    const label=end?'BloodWire':'BLOODWIRE'
    const size=(end?330:356)+12*(1-stage)+Math.min(t,3)*3
    c.save()
    c.beginPath();c.rect(0,159,1600,end?352:465);c.clip()
    glow(30,'#fb172169')
    title(label,800,y+(end?176:15)*(1-stage),size,paper)
    glow();c.restore()
    if(end){
      c.globalAlpha=ease((t-.1)/.32)
      type('Multiplayer SDK',800,585,53,paper)
      type('Web / Unity / Godot / Blood',800,665,46,grey,'500 Mono')
      c.globalAlpha=ease((t-.24)/.3)
      glow(22,'#dc0a1b80')
      type('github.com/Tanner253/BloodWire',800,783,50,paper)
      glow()
    } else {
      c.globalAlpha=.77+.23*ease((t-.14)/.42)
      type('Multiplayer you can replay.',800,708+35*(1-stage),61,paper,'500 Mono')
    }
    c.globalAlpha=1
  }
  function heading(s,t,detail) {
    const a=ease(t/.34)
    title(s,78,120-45*(1-a),113,paper,'left',1030)
    if(detail)type(detail,1522,121,35,hot,'700 Mono','right',0,430)
    line(78,215,1522,215,'#ffc9bd45',1.5)
    line(78,215,mix(78,1522,a),215,'#ff394969',2)
  }
  window.art={c,W,H,paper,grey,hot,red,black,sin,cos,PI,TAU,ease,clamp,smooth,mix,pad,rnd,
    type,title,number,halo,glow,circle,line,box,star,cross,heading,wires,wordmark}
  const texture=document.createElement('canvas')
  texture.width=texture.height=192
  const grain=texture.getContext('2d')
  const field=grain.createImageData(192,192)
  for(let i=0;i<192*192;i++){
    const u=rnd(i)
    const val=u<.5?0:255
    field.data.set([val,val,val,Math.floor(Math.abs(u-.5)*20)],i*4)
  }
  grain.putImageData(field,0,0)
  grain.fillStyle='#00000014'
  for(let y=0;y<192;y+=4)grain.fillRect(0,y,192,1)
  const finish=c.createPattern(texture,'repeat')
  function paint(t){
    const cues=window.cues
    c.save();box(0,0,W,H,black)
    const [start,draw]=cues.findLast(([start])=>t>=start)
    draw(t-start)
    for(const [cut] of cues.slice(1)){
      const sh=(t-cut)/.16
      if(Math.abs(sh)>1)continue
      const y=500+sh*840
      halo(800,y,1700,336,'#ec0425',.76)
      for(let j=0;j<60;j++){
        const v=y+(rnd(j)-.5)*220
        line(rnd(j+1)*W-600,v,rnd(j+2)*W+600,v,red+'62',1+rnd(j+3)*5)
      }
      glow(24);line(0,y,W,y,hot,7);glow()
    }
    box(0,0,W,H,finish)
    c.restore()
  }
  const jpeg=stage=>stage.toDataURL('image/jpeg',.965).split(',')[1]
  window.frame=t=>{paint(t);return jpeg(canvas)}
  window.sheet=times=>{
    const sheet=document.createElement('canvas')
    sheet.width=3*520;sheet.height=Math.ceil(times.length/3)*325
    const g=sheet.getContext('2d')
    g.imageSmoothingQuality='high'
    times.forEach((t,i)=>{
      paint(t);g.drawImage(canvas,i%3*520,Math.floor(i/3)*325,520,325)
    })
    return jpeg(sheet)
  }
}

function replayStory({tape,d,fixed}) {
  const {c,W,H,paper,grey,hot,red,black,sin,cos,PI,TAU,ease,clamp,smooth,mix,pad,rnd,
    type,title,number,halo,glow,circle,line,box,star,cross,heading,wires,wordmark}=window.art
  function ruler(tick) {
    const gap=1440/fixed.ticks,at=80+gap*tick,y=851
    line(80,y,1520,y,'#ffdad278',2)
    glow(14);line(80,y,at,y,red,4);glow()
    for(let j=0;j<=fixed.ticks*5;j++){
      const x=80+j*gap/5
      const active=Math.floor(tick)===j/5
      const col=x<=at?red:'#bdaaa388'
      if(j%5)line(x,y-6,x,y+6,col,1.5)
      else {
        line(x,y-14,x,y+14,col,3)
        type(pad(j/5),x,915,active?40:31,active?paper:grey,'500 Mono')
      }
    }
    halo(at,y,55,55,red,.75);circle(at,y,10,paper)
  }
  // A vector close-up of the real dash. Interpolate only between recorded positions.
  function match(t,replay) {
    const hit=replay?1.53:2.05,dt=Math.max(0,t-hit)
    const tick=d.tick*clamp(t/hit)
    const rec=tape[Math.floor(tick)],next=tape[Math.ceil(tick)]
    const spark=tape[d.tick].events[0].data
    const f=tick%1
    const zoom=smooth((t-.56)/(hit-.72))
    const startZoom=replay?3.32:1.52
    const z=mix(startZoom,5.6,zoom)+dt*.36
    const focus=mix(800+(spark.x-(replay?803:480))*startZoom,800-z*8,zoom)
    const X=x=>focus+(x-spark.x)*z,Y=y=>532+(y-240)*z
    const sx=X(spark.x),sy=Y(spark.y)
    c.save();c.beginPath();c.rect(0,217,1600,580);c.clip()
    halo(sx,sy,920,440,'#db001d',.21)
    for(let i=0;i<=960;i+=40) {
      for(let j=0;j<=480;j+=40)cross(X(i),Y(j),2+z*.45,'#fda6a539')
    }
    line(0,sy,1600,sy,'#ff423f63',1.5)
    for(const [i,s] of rec.world.pickups.entries()){
      const x=X(s.x),y=Y(s.y),r=z*(13+sin(i+4*t))
      if(x<0||x>W||y<155||y>855)continue
      halo(x,y,4*r,4*r,'#ff3d2d',.52);circle(x,y,r*1.52,'#ff63445a',1.5)
      glow(14);star(x,y,1.17*r,paper);glow()
    }
    for(const [i,p] of rec.players.entries()){
      const x=X(mix(p.x,next.players[i].x,f)),y=Y(p.y)
      if(x<0||x>W)continue
      const r=z*17,col=i?red:paper
      c.save();c.translate(x,y);c.scale(p.dx,1)
      halo(-r*.7,0,r*5,2*r,col,.41)
      for(let j=0;j<26;j++){
        const b=(rnd(j)-.5)*1.4*r,tx=-r*(.43+(rnd(j+10)+t*2.3)%1*2.9)
        line(tx,b,tx-r*(.8+3*rnd(j+11)),b,col+'68',.8+2*rnd(j))
      }
      glow(27,col)
      c.beginPath();c.moveTo(1.15*r,0);c.lineTo(-r,-.77*r);c.lineTo(-r*.5,0)
      c.lineTo(-r,.77*r);c.closePath();c.fillStyle=col;c.fill();glow()
      c.strokeStyle=paper;c.lineWidth=2.3;c.stroke()
      c.restore()
      type(p.id.toUpperCase(),x,y-r-49,34,paper)
    }
    if(tick===d.tick){
      const rise=ease(dt/.43)
      c.save();c.translate(sx,sy)
      for(let i=0;i<54;i++){
        const a=i*2.4,q=rnd(i+17),r=(50+260*q)*rise
        const b=r+(.12+1-rise)*q*160
        line(cos(a)*r,sin(a)*r,cos(a)*b,sin(a)*b,i%3?red:paper,1+q*3)
      }
      c.globalAlpha=(1-smooth(dt/.84))*.75
      circle(0,0,260*rise+2,red,3)
      glow(32);star(0,0,142*(1-rise),paper)
      c.restore()
      const val=replay?d.actual:d.expected
      halo(sx-215,sy-25,263,230,red,.28)
      number('+'+val,sx-234,sy+29-68*rise,241+31*rise,replay?hot:paper)
    }
    c.restore()
    heading(replay?'REPLAY THE INPUTS.':'RECORD A MATCH.',t,'spark-rush.bwr')
    ruler(tick)
  }
  // Rotate a single literal in and out of the real verification call.
  function code(t,restore){
    const a=ease((t-(restore ? .08 : .64))/.38)
    const x=restore?80:214,y=restore?348:544
    const size=restore?89:126
    const w=type('makeRules(',x,y,size,paper,'700 Mono','left',-size*.049)
    const slot=x+w+size*.34
    type(')',slot+size*.45,y,size,paper,'700 Mono','left')
    c.save()
    c.beginPath();c.rect(slot-size*.33,y-.61*size,size*.66,1.22*size);c.clip()
    box(slot-size*.33,y-.61*size,size*.66,1.22*size,red)
    type(restore?d.actual:d.expected,slot,y-size*1.35*a,size,black)
    type(restore?d.expected:d.actual,slot,y+size*1.35*(1-a),size,paper)
    c.restore()
    if(!restore){
      const blink=(Math.floor(t*4)%2===0)
      if(blink)box(slot+size*.32,y-.59*size,4,1.18*size,hot)
      type('verifyReplay(file,',84,y-163,85,grey,'500 Mono','left',-2)
      type(')',84,y+158,85,grey,'500 Mono','left')
    }
  }
  function change(t){
    halo(1210,536,620,680,red,.21)
    wires(t+1,943,77)
    heading('CHANGE ONE RULE.',t,'POINTS PER SPARK')
    code(t,false)
    c.save()
    c.translate(1298,522);c.rotate(t*.26)
    halo(0,0,216,216,red,.43)
    const r=142+Math.exp(-Math.abs(t-.78)*9)*65
    glow(25);star(0,0,r,red);glow();star(0,0,r*.55,paper);c.restore()
  }
  function fail(t){
    heading('FIRST DIVERGENCE.',t,'spark-rush.bwr')
    halo(398,594,648,580,'#fa0017',.29+.055*sin(4*t))
    type('TICK',367,354,43,paper,'700 Mono','center',5)
    glow(22,'#ff0c294a')
    number(pad(d.tick),357,606+53*(1-ease(t/.32)),527+7*t,red)
    glow()
    line(712,304,712,888,'#cf9e9b6b',2)
    type(d.path,818,417,64,paper,'700 Mono','left',-1,688)
    line(817,513,1516,513,'#cf9e9b6b',2)
    const sweep=817+699*ease(t/1.7)
    halo(sweep,513,76,22,red,.66)
    line(817,513,sweep,513,red,2)
    star(sweep,513,9)
    for(let i=0;i<2;i++){
      const rise=ease((t-.055-i*.18)/.31)
      const x=953+i*407
      c.globalAlpha=rise
      type(i?'GOT':'EXPECTED',x,602,37,i?hot:grey)
      number(i?d.actual:d.expected,x,782+54*(1-rise),246,i?hot:paper)
    }
    c.globalAlpha=1
    const v=ease((t-.12)/.21)
    line(1103,784,1103+112*v,784,grey,5)
    line(1103+112*v,784,1103+81*v,784-24*v,grey,5)
    line(1103+112*v,784,1103+81*v,784+24*v,grey,5)
  }
  function pass(t){
    heading('RESTORE THE RULE.',t,'spark-rush.bwr')
    code(t,true)
    const p=ease((t-.35)/.65),enter=ease((t-.68)/.35)
    const n=fixed.ticks*p
    for(let i=0;i<fixed.ticks;i++){
      box(80+i*76,463,66,11,'#381014')
      glow(15);box(80+i*76,463,66*clamp(n-i),11,red);glow()
    }
    halo(1004,585,908,462,red,.22)
    c.globalAlpha=enter
    title('PASS',1508,515+81*(1-enter),421,paper,'right',706)
    type(fixed.ticks+' ticks / '+fixed.inputs+' inputs',79,594,47,paper,'700 Mono','left')
    c.globalAlpha=1
    wires(t,899,106)
  }
  window.cues=[[0,t=>wordmark(t,false)],[2.53,t=>match(t,false)],[5.65,change],
    [8.08,t=>match(t,true)],[10.62,fail],[13.97,pass],[16.55,t=>wordmark(t,true)]]
}

export async function renderFilm({name, story, data, duration, samples}) {
  const fonts = await Promise.all(['anton','openmono-brand-500','openmono-brand-700'].map(
    face => readFile(join(root,'site/lab/fonts/'+face+'.woff2'), 'base64')
  ))
  const fps = 30
  await mkdir(out,{recursive:true})

  let encoder
  const browser=await chromium.launch({channel:'chrome',headless:true})
  try {
    const page=await browser.newPage({viewport:{width:1600,height:1000}})
    await page.setContent('<canvas width="1600" height="1000"></canvas>')
    await page.evaluate(studio,fonts)
    await page.evaluate(story,data)
    const sheet=await page.evaluate(ts=>window.sheet(ts),samples)
    await writeFile(join(out,name==='BloodWire'?'sheet.jpg':name+'-sheet.jpg'),Buffer.from(sheet,'base64'))
    if(!process.argv.includes('--preview')){
      const path=join(out,name+'.mp4')
      encoder=spawn('ffmpeg',['-v','error','-y','-f','image2pipe','-framerate',String(fps),
        '-vcodec','mjpeg','-i','pipe:0','-an','-c:v','libx264','-threads','4','-preset','fast',
        '-vf','scale=in_range=full:out_range=limited:out_color_matrix=bt709,format=yuv420p',
        '-color_range','tv','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709',
        '-crf','18','-pix_fmt','yuv420p','-movflags','+faststart',path],
        {windowsHide:true,stdio:['pipe','inherit','inherit']})
      const finished=once(encoder,'exit')
      for(let i=0;i<fps*duration;i++){
        const image=await page.evaluate(t=>window.frame(t),i/fps)
        if(!encoder.stdin.write(Buffer.from(image,'base64')))await once(encoder.stdin,'drain')
        if(i%90===0)console.log('Rendered',i,'/',fps*duration)
      }
      encoder.stdin.end()
      if((await finished)[0]!==0)throw Error('ffmpeg failed')
      console.log(path)
    }
  } finally {
    if(encoder?.exitCode===null)encoder.kill()
    await browser.close()
  }
}

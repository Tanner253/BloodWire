// node tools/forge-film.mjs [--render] · every run records a fresh local match.
// Input art, inventory, transitions and receipt come from the actual browser.
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {chromium} from 'playwright-core'
import {startGame} from '../dev.mjs'

const root=resolve(import.meta.dirname,'..')
const cache=join(root,'.cache')
const out=join(cache,'forge-film')
const site=join(root,'site/forge')
const render=process.argv.includes('--render')
await mkdir(out,{recursive:true})
const browser=await chromium.launch({channel:'chrome',headless:true})

async function capture() {
  const app=await startGame({folder:join(root,'examples/forge'),port:0})
  const page=await browser.newPage({viewport:{width:1320,height:850}})
  try {
    let sockets=0
    const requests=[]
    page.on('websocket',socket=>{
      sockets++
      socket.on('framesent',({payload})=>{
        if(typeof payload==='string'){
          const msg=JSON.parse(payload)
          if(msg.type==='submit')requests.push(msg)
        }
      })
    })
    await page.goto(app.url)
    await page.getByRole('heading',{name:'Ready to brew'}).waitFor({timeout:5000})
    const bounds=await page.evaluate(()=>{
      const box=id=>{
        const {x,y,width:w,height:h}=document.querySelector(id).getBoundingClientRect()
        return {x,y,w,h}
      }
      return {art:box('#art'),order:box('.order'),bench:box('.bench'),button:box('#drop'),ledger:box('.ledger')}
    })
    const read=()=>page.evaluate(()=>({
      ms:performance.now(),
      title:document.getElementById('status').textContent,
      receipt:document.getElementById('receipt').textContent,
      room:document.getElementById('room').textContent,
      inventory:[...document.querySelectorAll('td')].map(cell=>Number(cell.textContent))
    }))
    const frames=[]
    const begin=await read()
    let focus=false,pressed=false,finished
    // Sample in sequence from the same page and seat. Never edit the DOM,
    // network or browser clock. Keep transitional frames even during reconnect.
    while(true){
      const sample=await read()
      if(sample.ms-begin.ms>5000)throw Error('Could not film the live receipt')
      if(!focus && sample.ms-begin.ms>190){
        await page.keyboard.press('Tab')
        focus=true
      }
      const image=(await page.screenshot({type:'jpeg',quality:96})).toString('base64')
      frames.push({...sample,image})
      if(!pressed && sample.ms-begin.ms>430){
        await page.keyboard.press('Enter')
        pressed=true
      }
      if(sample.title==='Rejoined. One potion brewed.')finished??=sample.ms
      if(finished && sample.ms-finished>=830)break
    }
    const first=frames[0],last=frames.at(-1)
    const lost=frames.find(f=>f.title==='Receipt missing')
    const back=frames.find(f=>f.ms===finished)
    assert.ok(lost && back && lost.ms<back.ms)
    assert.equal(sockets,2)
    assert.ok(requests.length>1 && requests.every(m=>m.key===requests[0].key && m.seq===requests[0].seq))
    assert.equal(first.room,last.room)
    assert.deepEqual(last.inventory.map((n,i)=>n-first.inventory[i]),[-2,-1,1])
    const {submitsProcessed,receiptReplays}=app.hub.stats()
    assert.equal(submitsProcessed,1)
    assert.ok(receiptReplays>=1)
    assert.match(last.receipt,/processed/)
    console.log(frames.length+' captured frames, '+requests.length+' sends, '+last.receipt)
    return {frames,bounds,loss:lost.ms,returnAt:back.ms,sends:requests.length,processed:submitsProcessed}
  } finally {await page.close();await app.close()}
}

async function compose({frames,bounds,loss,returnAt,sends,processed}) {
  await Promise.all([document.fonts.load('400 42px Poster'),document.fonts.load('700 42px OpenMono')])
  await Promise.all(frames.map(async f=>{
    const img=new Image()
    img.src='data:image/jpeg;base64,'+f.image
    await img.decode()
    f.image=img
  }))
  const stage=document.querySelector('canvas'),c=stage.getContext('2d')
  const red='#ff5141',cream='#ffefda',mint='#94edc0',soft='#dabdac'
  const first=frames[0],last=frames.at(-1)
  const clamp=t=>Math.min(1,Math.max(0,t))
  const smooth=t=>clamp(t)**2*(3-2*clamp(t))
  const mix=(a,b,t)=>a+(b-a)*clamp(t)
  function rect(x,y,w,h,color){c.fillStyle=color;c.fillRect(x,y,w,h)}
  function label(value,x,y,size,color=cream,align='left',max=1310,poster=false){
    c.fillStyle=color
    c.font=(poster?'400 ':'700 ')+size+'px '+(poster?'Poster':'OpenMono')
    c.textAlign=align
    c.fillText(value,x,y,max)
  }
  const title=(s,x,y,size,color=cream,align='left',max)=>label(s,x,y,size,color,align,max,true)
  function light(x,y,r){
    const g=c.createRadialGradient(x,y,0,x,y,r)
    g.addColorStop(0,'#a9231e77');g.addColorStop(1,'#8a181600')
    rect(x-r,y-r,2*r,2*r,g)
  }
  function draw(t){
    rect(0,0,1440,1080,'#0e0a0b')
    light(1180+Math.sin(t)*60,100,700)
    light(0,1080,710)
    for(let x=12;x<1440;x+=26)for(let y=12;y<1080;y+=26)rect(x,y,2,2,'#ffc29821')
    label('BLOODWIRE',58,65,35,red)
    label(t<2.6?'EMBER FORGE   /   LOCAL TEST':t<15.8?'LOCAL WEBSOCKET   /   SLOW REPLAY':'ACTION RECEIPTS   /   SDK',1382,64,31,soft,'right')
    rect(60,94,1320,3,'#4d2826')
    rect(60,94,1320*t/20,3,red)
    if(t<2.6){
      const {art}=bounds
      const scale=1+.08*smooth(t/2.6),w=685*scale
      c.save()
      c.beginPath();c.arc(1050,534,300+12*smooth(t/2.6),0,Math.PI*2);c.clip()
      c.drawImage(first.image,art.x+art.w/2-art.h/2,art.y,art.h,art.h,1050-w/2,534-w/2,w,w)
      c.restore()
      title('ONE CLICK.',55,452+55*(1-smooth(t/.36)),209,cream,'left',673)
      c.save();c.globalAlpha=smooth((t-.4)/.24)
      title('TWO BREWS?',55,692+55*(1-c.globalAlpha),209,red,'left',673)
      c.restore()
      label('DROP THE RECEIPT. CHECK THE INVENTORY.',60,1003,43,cream)
    }else if(t<15.8){
      const ms=t<5.6?mix(first.ms,loss,(t-2.6)/3):
        t<8.8?mix(loss,returnAt,(t-5.6)/3.2):mix(returnAt,last.ms,(t-8.8)/7)
      const sample=frames.findLast(f=>f.ms<=ms)??first
      const recovered=ms>=returnAt
      const heading=t<5.6?'BREW & DROP RECEIPT.':!recovered?'CONNECTION LOST.':t<12.2?'SAME ORDER. RETRIED.':'ONE POTION BREWED.'
      title(heading,54,245,151,recovered?mint:t<5.6?cream:red)
      const {bench,order,button,ledger}=bounds
      const area={x:60,y:290,w:1320,h:578}
      const zoom=smooth((t-3.35)/1.93)-smooth((t-11)/1.52)
      const baseX=(bench.x+order.x+order.w)/2
      const baseY=bench.y+bench.h/2
      const detail=smooth((t-5.78)/1.1)-smooth((t-10.9)/1.15)
      const factor=mix((area.h-15)/bench.h,(area.h-60)/(ledger.y+ledger.h-button.y),zoom)+.82*detail
      const cx=mix(baseX,button.x+button.w/2,zoom)
      const cy=mix(mix(baseY,(button.y+ledger.y+ledger.h)/2,zoom),ledger.y+ledger.h*.68,detail)
      c.save()
      c.beginPath();c.rect(area.x,area.y,area.w,area.h);c.clip()
      rect(area.x,area.y,area.w,area.h,'#100e10')
      c.drawImage(sample.image,720-cx*factor,area.y+area.h/2-cy*factor,sample.image.width*factor,sample.image.height*factor)
      c.restore()
      rect(60,288,1320,2,'#714038')
      rect(60,868,1320,2,'#714038')
      const fields=['MOONLEAF','AMBER','POTIONS']
      fields.forEach((name,i)=>{
        const x=260+460*i
        label(name,x,931,33,soft,'center')
        const value=(recovered?first.inventory[i]+'  →  ':'')+sample.inventory[i]
        title(value,x,1030,95,i===2?mint:cream,'center')
      })
    }else{
      const rise=smooth((t-15.8)/.45)
      title(sends+' SENDS.',55,392+50*(1-rise),257,cream)
      title(processed+' BREW.',55,686+25*(1-rise),295,red)
      label('AFTER INSTALLING THE SDK',61,821,38,soft)
      rect(60,857,1320,151,red)
      label('npx bloodwire forge',720,962,84,'#1a0a0b','center',1250)
    }
  }
  const jpeg=canvas=>canvas.toDataURL('image/jpeg',.947).split(',')[1]
  window.shot=t=>{draw(t);return jpeg(stage)}
  const strip=document.createElement('canvas')
  strip.width=1440;strip.height=1080
  const ctx=strip.getContext('2d')
  ;[1.2,3.12,5.37,6.4,8.37,10.5,11.7,13.9,18.3].forEach((t,i)=>{
    draw(t)
    ctx.drawImage(stage,i%3*480,Math.floor(i/3)*360,480,360)
  })
  return jpeg(strip)
}

let encoder
try {
  const run=await capture()
  const page=await browser.newPage()
  const font=async name=>(await readFile(join(root,'site/lab/fonts',name+'.woff2'))).toString('base64')
  const [poster,mono]=await Promise.all([font('anton'),font('openmono-brand-700')])
  await page.setContent('<style>@font-face{font-family:Poster;src:url(data:font/woff2;base64,'+poster+')}@font-face{font-family:OpenMono;font-weight:700;src:url(data:font/woff2;base64,'+mono+')}</style><canvas width="1440" height="1080"></canvas>')
  const contact=await page.evaluate(compose,run)
  const frame=async t=>Buffer.from(await page.evaluate(time=>window.shot(time),t),'base64')
  await writeFile(join(out,'preview.jpg'),Buffer.from(contact,'base64'))
  console.log('Contact sheet',join(out,'preview.jpg'))
  if(render){
    const fps=30
    const track=join(cache,'trailer/music-40s-50ada1678e16.wav')
    const effect=join(cache,'trailer/music-2s-6af485bfb0c6.wav')
    const dest=join(out,'forge.mp4')
    const mix=[
      '[1:a]atrim=start=10:end=30,asetpts=PTS-STARTPTS,afade=t=in:d=0.12,afade=t=out:st=18.8:d=1.2,volume=0.8[m]',
      '[2:a]asplit=4[a][b][c][d]','[a]adelay=420:all=1,volume=0.58[v]',
      '[b]adelay=5600:all=1,volume=0.86[w]','[c]adelay=8800:all=1,volume=0.6[x]',
      '[d]adelay=15800:all=1,volume=0.64[y]',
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
    for(let n=0;n<20*fps;n++){
      if(!encoder.stdin.write(await frame(n/fps)))await once(encoder.stdin,'drain')
    }
    encoder.stdin.end()
    assert.equal((await done)[0],0)
    execFileSync('ffmpeg',['-v','error','-i',dest,'-f','null','-'],{windowsHide:true})
    const a=run.frames[0].inventory,b=run.frames.at(-1).inventory
    const cues=[
      [0,2.6,'[Music] One click. Two brews?'],
      [2.6,5.6,'Local replay, slowed down.\nBrew a potion and drop the receipt.'],
      [5.6,8.8,'[Impact] The server brewed it. The connection\nclosed before the receipt arrived.'],
      [8.8,12.2,'Rejoined. The same order was retried.\nThe server returned its saved receipt.'],
      [12.2,15.8,'Moonleaf '+a[0]+' to '+b[0]+'. Amber '+a[1]+' to '+b[1]+'.\nPotions '+a[2]+' to '+b[2]+'.'],
      [15.8,20,run.sends+' sends. '+run.processed+' brew. After installing the SDK,\nrun npx bloodwire forge.'],
    ]
    const stamp=t=>new Date(Math.round(t*1000)).toISOString().slice(11,23)
    const vtt='WEBVTT\n\n'+cues.map(([a,b,text])=>stamp(a)+' --> '+stamp(b)+'\n'+text+'\n').join('\n')
    await mkdir(site,{recursive:true})
    await writeFile(join(site,'forge.vtt'),vtt)
    await writeFile(join(site,'poster.jpg'),await frame(1.8))
    await writeFile(join(site,'forge.mp4'),await readFile(dest))
    console.log('Encoded and decoded '+20*fps+' frames',dest)
  }
}finally{
  if(encoder?.exitCode===null)encoder.kill()
  await browser.close()
}

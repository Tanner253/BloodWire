// Render the local report as a 20-second video. Pass your own soundtrack,
// impact effect and destination, or run with --preview for a contact sheet.
import {chromium} from 'playwright-core'
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {resolve,join} from 'node:path'
import {drawTrace} from '../site/trace.js'
import assert from 'node:assert/strict'

const root=resolve(import.meta.dirname,'..'),out=join(root,'.cache')
await mkdir(out,{recursive:true})
const report=JSON.parse(await readFile(join(root,'verification/soak.json'),'utf8'))
assert.ok(report.ok && !report.cutsTruncated && report.rooms===32 && report.players===4)
const font=async name=>(await readFile(join(root,'site/lab/fonts',name+'.woff2'))).toString('base64')
const [poster,mono]=await Promise.all([font('anton'),font('openmono-brand-700')])
const [music,effect,dest]=process.argv.slice(2)
const fps=30
const browser=await chromium.launch({channel:'chrome',headless:true})
let encoder
try{
  const page=await browser.newPage()
  await page.setContent('<style>@font-face{font-family:Poster;src:url(data:font/woff2;base64,'+poster+')}@font-face{font-family:OpenMono;font-weight:700;src:url(data:font/woff2;base64,'+mono+')}</style><canvas width="1440" height="1080"></canvas>')
  await page.addScriptTag({content:drawTrace.toString()})
  await page.evaluate(async report=>{
    await Promise.all([document.fonts.load('400 40px Poster'),document.fonts.load('700 40px OpenMono')])
    const stage=document.querySelector('canvas')
    const stop=report.cuts.find(e=>e.recoveryMs===report.recoveryMs.max).atMs
    const resume=stop+report.recoveryMs.max
    window.shot=t=>{
      const time=t<5.6?stop*Math.max(0,(t-2.3)/3.3):
        resume+(report.durationMs-resume)*Math.max(0,Math.min(1,(t-10.1)/2.35))
      drawTrace(stage,report,time,t)
      return stage.toDataURL('image/jpeg',.95).split(',')[1]
    }
    window.preview=()=>{
      const p=document.createElement('canvas')
      p.width=1200
      p.height=900
      const ctx=p.getContext('2d')
      ;[0.8,1.6,4.17,6.5,8.45,11.47,12.49,14,18].forEach((time,i)=>{
        window.shot(time)
        ctx.drawImage(stage,i%3*400,Math.floor(i/3)*300,400,300)
      })
      return p.toDataURL('image/jpeg',.94).split(',')[1]
    }
  },report)
  await writeFile(join(out,'soak-preview.jpg'),Buffer.from(await page.evaluate(()=>window.preview()),'base64'))
  if(music!=='--preview'){
    assert.ok(music && effect && dest)
    const mix='[1:a]atrim=start=8:end=28,asetpts=PTS-STARTPTS,afade=t=in:d=0.15,afade=t=out:st=19:d=1,volume=0.82[track];[2:a]asplit=3[a][b][c];[a]adelay=1020:all=1,volume=.63[x];[b]adelay=5580:all=1,volume=.8[y];[c]adelay=12480:all=1,volume=.75[z];[track][x][y][z]amix=inputs=4:duration=first:normalize=0,alimiter=limit=.93:latency=true[mix]'
    encoder=spawn('ffmpeg',['-loglevel','error','-y','-f','image2pipe','-framerate',String(fps),'-vcodec','mjpeg','-i','pipe:0','-i',music,'-i',effect,
      '-filter_complex',mix,'-map','0:v','-map','[mix]','-c:a','aac','-b:a','192k',
      '-vf','scale=in_range=full:out_range=limited:out_color_matrix=bt709,format=yuv420p',
      '-c:v','libx264','-threads','4','-crf','17','-preset','fast','-colorspace','bt709',
      '-color_primaries','bt709','-color_trc','bt709','-movflags','+faststart',dest],
      {windowsHide:true,stdio:['pipe','inherit','inherit']})
    const done=once(encoder,'exit')
    for(let n=0;n<fps*20;n++){
      const jpg=await page.evaluate(t=>window.shot(t),n/fps)
      if(!encoder.stdin.write(Buffer.from(jpg,'base64')))await once(encoder.stdin,'drain')
    }
    encoder.stdin.end()
    assert.equal((await done)[0],0)
    execFileSync('ffmpeg',['-v','error','-i',dest,'-f','null','-'],{windowsHide:true})
    console.log('Encoded and decoded 600 frames')
  }
}finally{
  if(encoder?.exitCode===null)encoder.kill()
  await browser.close()
}

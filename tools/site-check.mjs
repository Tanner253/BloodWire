import {audit} from './accessibility.mjs'
import {chromium} from 'playwright-core'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {readFile,mkdir} from 'node:fs/promises'
import {extname,resolve} from 'node:path'
import assert from 'node:assert/strict'
import {startPresence} from './presence.mjs'

const root=resolve(import.meta.dirname,'..')
const types={'.vtt':'text/vtt','.js':'text/javascript','.css':'text/css','.html':'text/html','.wasm':'application/wasm',
  '.jpg':'image/jpeg','.mp4':'video/mp4','.png':'image/png','.svg':'image/svg+xml','.woff2':'font/woff2','.json':'application/json'}
const server=createServer(async(req,res)=>{
  let path=req.url.slice('/BloodWire/'.length).split('?')[0]; if(!path||path.endsWith('/'))path+='index.html'
  try{
    if(!req.url.startsWith('/BloodWire/') || !/^[\w/-]+\.[\w]+$/.test(path))throw Error()
    const body=await readFile(resolve(root,'site',path))
    res.writeHead(200,{'content-type':types[extname(path)]||'application/octet-stream'})
    res.end(body)
  }catch{res.writeHead(404);res.end()}
})
const folder=resolve(root,'.cache')
await mkdir(folder,{recursive:true})
server.listen(0,'127.0.0.1')
await once(server,'listening')
const url='http://127.0.0.1:'+server.address().port+'/BloodWire/'
let browser,relay
try {
  browser=await chromium.launch({channel:'chrome',headless:true})
  const errors=[]
  const page=await browser.newPage({reducedMotion:'reduce'})
  page.setDefaultTimeout(5500)
  page.on('pageerror',e=>errors.push(String(e)))
  page.on('response',r=>{if(r.status()>=400)errors.push([r.url(),r.status()])})
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{
    value:{writeText:async text=>{window.copiedText=text}}
  }))
  await page.goto(url)
  assert.equal(await page.getAttribute('.restartLink','href'),'socket/')
  assert.equal(await page.getAttribute('#contract a','href'),'https://x.com/wagmidevsol/status/2138427479081791567')
  await page.click('#copyCA')
  assert.equal(await page.evaluate(()=>window.copiedText),'A8p8VELPqzyfezs5UF51UMJepE4vxQbq1YTCWVX5pump')
  assert.equal(await page.innerText('#copyCA span'),'Copied')
  await page.waitForSelector('#fire:enabled')
  await page.waitForSelector('#matrix button')
  await page.waitForSelector('#playTrace:enabled')
  await page.evaluate(()=>document.fonts.ready)
  for(const width of [1440,1280,1024,861,768,390,320]){
    await page.setViewportSize({width,height:900})
    if([1440,390].includes(width))await page.screenshot({path:resolve(folder,'home'+width+'.png')})
    if([1440,390,320].includes(width))await audit(page,'home '+width)
    const overflow=await page.evaluate(()=>[...document.querySelectorAll('html,body,.hero,.pitch,.bench,.play,.range,.start,.actions')].filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>[e.className,e.scrollWidth,e.clientWidth]))
    assert.deepEqual(overflow,[],width+'px layout '+JSON.stringify(overflow))
  }
  await page.locator('#menu').press('Enter')
  assert.equal(await page.locator('#navigation a:visible').count(),5)
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('href')),'#range')
  await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(()=>document.activeElement.id),'menu')
  assert.equal(await page.isVisible('#navigation'),false)
  await page.locator('#menu').press('Enter')
  await page.click('#navigation [href="#start"]')
  assert.equal(await page.isVisible('#navigation'),false)
  assert.ok(page.url().endsWith('#start'))
  await page.locator('#start').screenshot({path:resolve(folder,'setup320.png')})
  await page.click('#copy')
  assert.match(await page.evaluate(()=>window.copiedText),/^npm install .*\.tgz\nnpx bloodwire doctor\nnpx bloodwire range$/)
  await page.check('input[value=kit]')
  await page.selectOption('#task','doctor')
  await page.click('#copy')
  assert.equal(await page.evaluate(()=>window.copiedText),'node cli.mjs doctor')
  await page.selectOption('#task','forge')
  assert.equal(await page.innerText('#commands'),'node cli.mjs doctor\nnode cli.mjs forge')
  await page.selectOption('#task','project')
  assert.match(await page.innerText('#commands'),/restart-test my-game$/)
  await page.selectOption('#task','restart')
  assert.equal(await page.innerText('#commands'),'node cli.mjs doctor\nnode cli.mjs restart-test')
  await page.selectOption('#task','game')
  assert.match(await page.innerText('#commands'),/init my-game\nnode cli.mjs dev my-game/)
  await page.click('#repeatTest')
  assert.match(await page.innerText('#commands'),/soak --rooms 32 --players 4 --seconds 60 --cuts 6 --seed 17/)
  await page.check('input[value=npm]')
  await page.selectOption('#task','range')
  await page.evaluate(()=>{history.replaceState(null,'',location.pathname);scrollTo(0,0)})
  for(const [width,height] of [[320,640],[390,844]]){
    await page.setViewportSize({width,height})
    await page.click('.actions a')
    await page.waitForFunction(()=>Math.abs(document.querySelector('#range').getBoundingClientRect().top)<2)
    const bottom=await page.locator('.pair').evaluate(el=>el.getBoundingClientRect().bottom)
    assert.ok(bottom<=height,'Both shot verdicts must be visible at '+width+'px, actual bottom '+bottom)
    await page.evaluate(()=>{history.replaceState(null,'',location.pathname);scrollTo(0,0)})
  }
  await page.setViewportSize({width:1400,height:900})
  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.locator('#pulseToggle').press('Space')
  assert.equal(await page.getAttribute('#pulseToggle','aria-pressed'),'true')
  assert.equal(await page.locator('.ticker').evaluate(e=>getComputedStyle(e).animationPlayState),'paused')
  await page.locator('#pulseToggle').press('Space')
  await page.click('#beat')
  await page.waitForFunction(()=>parseInt(document.querySelector('#bpm').textContent)>100)
  await page.waitForSelector('#bits span')
  assert.equal(await page.locator('#bits span').count(),12)
  assert.equal((await page.locator('#bits span').allTextContents()).join('').slice(0,16),'4257010101000000')
  const recoil=await page.locator('.anatomy').evaluate(el=>el.style.transform)
  await page.waitForFunction(prev=>document.querySelector('.anatomy').style.transform!==prev,recoil)
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.waitForFunction(()=>matchMedia('(prefers-reduced-motion: reduce)').matches && getComputedStyle(document.querySelector('.anatomy')).transform==='none')
  await page.locator('#beat').press('ArrowRight')
  await page.waitForFunction(()=>document.querySelector('#tutorial').textContent.includes('#2'))
  assert.equal((await page.locator('#bits span').allTextContents()).join(''),'42570101020000007F000000')
  await page.screenshot({path:resolve(folder,'packet.png')})
  await page.click('.packet')
  assert.match(await page.innerText('#decoded'),/Decoded #2/)
  await audit(page,'packet')
  await page.locator('#moveX').press('Home')
  assert.equal(await page.innerText('#axesBytes'),'81 00')
  await page.check('#keyBit')
  assert.equal(await page.innerText('#keyBytes'),'01 00')
  await page.check('#truncate')
  assert.match(await page.innerText('#decoded'),/Rejected.*11 of 12/)
  await page.uncheck('#truncate')
  assert.match(await page.innerText('#decoded'),/Decoded #2/)
  for(const width of [390,320,1400]){
    await page.setViewportSize({width,height:800})
    assert.ok(await page.locator('#inputLab').evaluate(d=>d.scrollWidth<=d.clientWidth+1))
    if(width!==390)await page.screenshot({path:resolve(folder,'bytes'+width+'.png')})
  }
  await page.keyboard.press('Escape')
  await page.click('#tutorial')
  assert.equal(await page.locator('#inputLab').isVisible(),true)
  await page.keyboard.press('Escape')
  await page.click('#watch')
  await page.waitForFunction(()=>document.querySelector('video').currentTime>.1)
  await page.evaluate(()=>{document.querySelector('video').textTracks[0].mode='showing'})
  await page.waitForFunction(()=>document.querySelector('video').textTracks[0].cues?.length===11)
  await page.click('#transcript summary')
  assert.match(await page.innerText('#transcript'),/150 ms/)
  await audit(page,'trailer')
  await page.keyboard.press('Escape')
  await page.waitForFunction(()=>document.querySelector('video').paused)
  await page.click('.port.unity')
  assert.equal(await page.innerText('#peers'),'03 / 04 LINKS')
  await page.click('.port.unity')
  assert.equal(await page.innerText('#peers'),'04 / 04 LINKS')
  assert.equal(await page.locator('#matrix button').count(),48)
  assert.match(await page.innerText('#traceInfo'),/192.*192/)
  assert.equal(await page.locator('#matrix button[tabindex="0"]').count(),1)
  const selected=page.locator('#matrix button[tabindex="0"]')
  await selected.press('Home')
  await selected.press('ArrowRight')
  assert.equal(await page.locator('#matrix button').nth(1).getAttribute('aria-pressed'),'true')
  await selected.press('End')
  assert.ok((await selected.getAttribute('aria-label')).includes('Stress'))
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(()=>document.activeElement.closest('#matrix')===null),true)
  await page.click('#watchSoak')
  await page.waitForFunction(()=>document.querySelector('video').src.endsWith('/soak.mp4') &&
    document.querySelector('video').currentTime>.1)
  await page.waitForFunction(()=>document.querySelector('video').textTracks[0].cues?.length===7)
  await page.click('#transcript summary')
  assert.match(await page.innerText('#transcript'),/380.4 ms/)
  await page.keyboard.press('Escape')
  await page.click('#worstTrace')
  await page.waitForFunction(()=>document.querySelector('#traceInfo').textContent.includes('380.4 ms'))
  assert.match(await page.innerText('#traceInfo'),/Room 29.*player 4.*4\/4/)
  await page.locator('#soak').screenshot({path:resolve(folder,'soak.png')})
  await page.locator('#seekTrace').press('Home')
  assert.match(await page.innerText('#traceInfo'),/0 of 192/)
  await page.click('#playTrace')
  await page.waitForFunction(()=>Number(document.querySelector('#seekTrace').value)>0)
  await page.click('#playTrace')
  await page.locator('#seekTrace').press('End')
  assert.match(await page.innerText('#traceInfo'),/192 of 192/)
  await page.click('#fire')
  assert.equal(await page.locator('#current').textContent(),'miss')
  assert.equal(await page.locator('#rewind').textContent(),'hit')
  await page.locator('#range').scrollIntoViewIfNeeded()
  await page.screenshot({path:resolve(folder,'range.png')})
  await page.locator('#delay').focus()
  await page.keyboard.press('End')
  assert.equal(await page.locator('#rewind').textContent(),'Too old')
  await page.keyboard.press('Home')
  assert.equal(await page.locator('#current').textContent(),'hit')
  await page.setViewportSize({width:1440,height:900})
  await page.locator('#start').screenshot({path:resolve(folder,'setup1440.png')})
  await page.goto(url+'lab/')
  await page.evaluate(()=>document.fonts.ready)
  await page.waitForSelector('#score li')
  await page.waitForFunction(()=>document.querySelector('#inspect').textContent==='All packets valid')
  // The packet inspector, coin report and replay make independent requests.
  await page.waitForFunction(()=>document.querySelector('#report').textContent.includes('tick 7') &&
    document.querySelector('#outcome').textContent.includes('FAIL'))
  assert.match(await page.innerText('#outcome'),/FAIL.*tick 9/)
  assert.match(await page.innerText('#report'),/tick 7/)
  assert.match(await page.innerText('#detail'),/players\[1\]\.score/)
  for(const width of [1440,1024,800,768,390,320]){
    await page.setViewportSize({width,height:900})
    if([1440,320].includes(width))await audit(page,'lab '+width)
    const bad=await page.evaluate(()=>[...document.querySelectorAll('html,body, .console,.run, .pitch, .ports')].filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>[e.className,e.scrollWidth,e.clientWidth]))
    assert.deepEqual(bad,[],String(width)+'px overflow '+JSON.stringify(bad))
    if([1440,390].includes(width))await page.screenshot({path:resolve(folder,'site'+width+'.png')})
  }
  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.waitForFunction(()=>document.querySelector('#play').textContent==='Pause' &&
    document.querySelector('#readout').textContent!=='TICK 0051')
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.waitForFunction(()=>document.querySelector('#play').textContent==='Play')
  await page.click('[data-run=fixed]')
  assert.match(await page.innerText('#outcome'),/PASS/)
  await page.click('[data-points="1"]')
  await page.click('#check')
  assert.match(await page.innerText('#report'),/PASS.*9 ticks/)
  assert.doesNotMatch(await page.innerText('#detail'),/undefined/)
  await page.click('[data-tick="231"]')
  assert.match(await page.innerText('#score'),/Unity.*offline/)
  await page.click('[data-tick="249"]')
  assert.doesNotMatch(await page.innerText('#score'),/offline/)
  await page.click('#play')
  await page.waitForFunction(()=>document.querySelector('#readout').textContent!=='TICK 0249')
  await page.click('#play')
  for(const [mode,pattern] of [['skip',/Missing sequence #2/],['bad',/Malformed packet #4/]]){
    await page.click('[data-test='+mode+']')
    assert.match(await page.innerText('#inspect'),pattern)
  }
  await page.setViewportSize({width:1200,height:630})
  await page.evaluate(()=>scrollTo(0,0))
  if(process.argv.includes('--card')){
    await page.addStyleTag({content:`
    .wrap{width:1100px} header{border:0;position:absolute;left:50px;top:28px;z-index:2}
    .word{font-size:50px;gap:9px}.word img{width:54px;height:54px}
    .hero{height:630px;grid-template-columns:56fr 44fr;padding:0}
    .pitch{padding-top:70px}.ticks,.pitch .small{display:none}
    .hero{grid-template-columns:48fr 52fr;gap:2%}
    h1{font-size:84px;margin:0 0 30px}.pitch p{font-size:21px;max-width:44ch}
    .eyebrow,nav,.actions,.aux{display:none}
    `})
    await page.evaluate(()=>document.fonts.ready)
    await page.screenshot({path:resolve(root,'site/lab/art/social.png')})
  }
  assert.deepEqual(errors,[])
  await page.goto(url+'restart/')
  await page.waitForSelector('#inspection:visible')
  await page.evaluate(()=>document.fonts.ready)
  const run=JSON.parse(await readFile(resolve(root,'site/restart/run.json'),'utf8'))
  assert.equal(await page.innerText('#offline'),run.offlineMs+' ms')
  assert.equal(await page.innerText('#resume'),run.recoveryMs+' ms')
  for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:900})
    await audit(page,'restart '+width)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  }
  for(const phase of ['before','restored','after']){
    await page.locator('[data-state='+phase+']').press('Enter')
    assert.equal(await page.innerText('#tick'),'Tick '+run[phase].tick)
    const cells=await page.locator('#players tr').evaluateAll(rows=>rows.map(row=>[...row.cells].map(c=>c.textContent)))
    assert.deepEqual(cells,run[phase].players.map(p=>[p.id.toUpperCase(),
      [p.x,p.y].map(x=>Number(x.toFixed(1))).join(', '),String(p.score),String(p.ack)]))
  }
  await page.locator('#seek').press('Home')
  assert.equal(await page.innerText('#tick'),'Tick '+run.frames[0].tick)
  await page.evaluate(async()=>{
    const v=document.querySelector('video')
    v.muted=true
    v.textTracks[0].mode='showing'
    await v.play()
  })
  await page.waitForFunction(()=>document.querySelector('video').currentTime>0 &&
    document.querySelector('video').textTracks[0].cues?.length===document.querySelectorAll('#words li').length)
  assert.deepEqual(errors,[])
  await page.setViewportSize({width:1440,height:900})
  await page.goto(url+'socket/')
  await page.waitForSelector('#play:enabled')
  assert.equal(await page.inputValue('#cut'),'12')
  await page.click('#case summary')
  const cases=new Set()
  for(const mode of ['eof','pause']){
    await page.click('[data-mode="'+mode+'"]')
    await page.locator('#cut').press('Home')
    for(let cut=0;cut<=13;cut++){
      if(cut)await page.locator('#cut').press('ArrowRight')
      const receipt=mode==='pause'||cut===13
      const resume=mode==='pause'&&cut<13
      assert.equal(await page.textContent('#result'),receipt?'1 receipt.':'No receipt.')
      const source=await page.textContent('#case-code')
      assert.equal(source.includes('peer.resume()'),resume)
      assert.equal(source.includes('.Transport(.Timeout)'),resume)
      assert.ok(source.includes('peer.text("receipt ✓", .Some('+cut+'))'))
      cases.add(source)
    }
  }
  assert.equal(cases.size,28)
  await page.click('#copy-case')
  assert.equal(await page.evaluate(()=>window.copiedText),await page.textContent('#case-code'))
  for(const width of [1280,320]){
    await page.setViewportSize({width,height:850})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await audit(page,'WebSocket kit '+width)
    await page.screenshot({path:resolve(folder,'ws-kit'+width+'.png'),fullPage:true})
  }
  assert.deepEqual(errors,[])
  await page.goto(url+'forge/')
  await page.waitForSelector('#run:enabled')
  await page.waitForSelector('[data-cut=late]:enabled')
  await page.evaluate(()=>document.fonts.ready)
  for(const width of [1440,900,390,320]){
    await page.setViewportSize({width,height:950})
    if([1440,320].includes(width))await page.screenshot({path:resolve(folder,'forge'+width+'.png')})
    if(width!==900)await audit(page,'forge '+width)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),width+'px Forge page')
  }
  assert.equal(await page.innerText('#plain strong'),'2 POTIONS')
  assert.equal(await page.innerText('#confirmed strong'),'1 POTION')
  await page.locator('[data-cut=early]').press('Enter')
  assert.equal(await page.innerText('#plain strong'),'1 POTION')
  assert.equal(await page.innerText('#confirmed strong'),'1 POTION')
  assert.equal(await page.locator('#run option').count(),10)
  await page.selectOption('#run','10')
  assert.match(await page.innerText('#log'),/tick 35/)
  await page.click('#copy')
  assert.match(await page.evaluate(()=>window.copiedText),/npx bloodwire forge$/)
  await page.evaluate(async()=>{
    const v=document.querySelector('video')
    v.muted=true
    v.textTracks[0].mode='showing'
    await v.play()
  })
  await page.waitForFunction(()=>document.querySelector('video').currentTime>0 &&
    document.querySelector('video').textTracks[0].cues?.length===6)
  await page.setViewportSize({width:1440,height:900})
  assert.deepEqual(errors,[])
  relay=await startPresence({port:0})
  await page.goto(relay.url)
  await page.waitForFunction(()=>document.querySelector('#title').textContent.startsWith('Room '))
  const peer=await browser.newPage()
  peer.setDefaultTimeout(4500)
  await peer.goto(await page.locator('#join').evaluate(e=>e.href))
  await page.locator('input').first().focus()
  await page.keyboard.press('End')
  await peer.waitForFunction(()=>document.querySelector('#peers').textContent.includes('x 10.0'))
  assert.deepEqual(errors,[])
  console.log('PASS · 7 layouts, address copy, recovery timeline, heart, 12-byte input, trailer, range, coin loss, replay, match, Wasm inspector, two real browser clients exchanging poses')
}finally{
  await browser?.close()
  await relay?.close()
  server.close()
}

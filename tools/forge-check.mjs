// Actual loopback host + browser. Keep notes and pictures out of the example.
import assert from 'node:assert/strict'
import {cp, mkdir, mkdtemp, readFile, rm} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {chromium} from 'playwright-core'
import {startGame} from '../dev.mjs'
import {audit} from './accessibility.mjs'

const root=resolve(import.meta.dirname,'..')
const cache=join(root,'.cache')
await mkdir(cache,{recursive:true})
const folder=await mkdtemp(join(cache,'forge-check-'))
let app,browser
try {
  const sample=join(root,'examples/forge')
  for(const part of ['game.mjs','public'])await cp(join(sample,part),join(folder,part),{recursive:true})
  app=await startGame({folder,port:0})
  browser=await chromium.launch({channel:'chrome',headless:true})
  const page=await browser.newPage({reducedMotion:'reduce',viewport:{width:1320,height:850}})
  page.setDefaultTimeout(7500)
  const errors=[]
  const submissions=[]
  let sockets=0
  page.on('pageerror',e=>errors.push(e.message))
  page.on('response',r=>{if(r.status()>=400)errors.push(r.status()+' '+r.url())})
  page.on('websocket',socket=>{
    sockets++
    socket.on('framesent',({payload})=>{
      if(typeof payload!=='string')return
      const packet=JSON.parse(payload)
      if(packet.type==='submit')submissions.push(packet)
    })
  })
  const expectInventory=async values=>{
    await page.waitForFunction(expected=>[...document.querySelectorAll('td')].map(td=>td.textContent).join(',')===expected,values.join(','))
  }
  const status=title=>page.getByRole('heading',{name:title,exact:true}).waitFor()
  await page.goto(app.url)
  await status('Ready to brew')
  await expectInventory([6,3,0])
  await audit(page,'Forge bench')
  const room=await page.innerText('#room')
  assert.equal(sockets,1)
  const drop=page.getByRole('button',{name:'Brew & drop receipt'})
  await page.keyboard.press('Tab')
  assert.equal(await drop.evaluate(el=>el===document.activeElement),true)
  await page.keyboard.press('Enter')
  await status('Rejoined. One potion brewed.')
  await expectInventory([4,2,1])
  assert.equal(await page.innerText('#room'),room)
  assert.equal(sockets,2)
  assert.ok(submissions.length>=2)
  assert.ok(submissions.every(s=>s.seq===1 && s.key===submissions[0].key && s.name==='brew'))
  assert.equal(app.hub.stats().submitsProcessed,1)
  assert.ok(app.hub.stats().receiptReplays>=1)
  assert.match(await page.textContent('#receipt'),/Receipt #1 · processed · Tick \d+/)
  const note='Verify one potion after reconnect'
  await page.keyboard.press('F9')
  await page.fill('#pin-note',note)
  await page.keyboard.press('Enter')
  await page.locator('#note').filter({hasText:'Saved pin #1'}).waitFor()
  const pin=JSON.parse(await readFile(join(folder,'.pins/1.json'),'utf8'))
  assert.equal(pin.note,note)
  assert.equal(pin.frame.players[0].potions,1)
  assert.equal((await readFile(join(folder,'.pins/1.png'))).toString('hex',0,8),'89504e470d0a1a0a')
  const shot=()=>page.locator('#art').evaluate(canvas=>canvas.toDataURL())
  const reference=await shot()
  await page.setViewportSize({width:320,height:800})
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await audit(page,'Forge recovered on mobile')
  await page.click('#brew')
  await status('One potion brewed.')
  await expectInventory([2,1,2])
  await drop.click()
  await status('Rejoined. One potion brewed.')
  await expectInventory([0,0,3])
  assert.equal(await drop.getAttribute('aria-disabled'),'true')
  await page.getByRole('button',{name:'Restock ingredients'}).click()
  await status('Ingredients restocked')
  await expectInventory([6,3,3])
  assert.equal(app.hub.stats().submitsProcessed,4)
  assert.equal(sockets,3)
  await page.goto(app.url+'/?pin=1')
  await page.locator('#note').filter({hasText:note}).waitFor()
  await expectInventory([4,2,1])
  // Ignore small antialiasing differences across renderers.
  const changed=await page.evaluate(async src=>{
    const image=new Image()
    image.src=src
    await image.decode()
    const canvas=document.getElementById('art')
    const copy=canvas.cloneNode()
    copy.getContext('2d').drawImage(image,0,0)
    const pixels=c=>c.getContext('2d').getImageData(0,0,c.width,c.height).data
    const a=pixels(canvas), b=pixels(copy)
    let count=0
    for(let i=0;i<a.length;i+=4){
      if(Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]))>24)count++
    }
    return count/(canvas.width*canvas.height)
  },reference)
  assert.ok(changed<.002,'F9 redraw differs by '+(100*changed).toFixed(3)+'%')
  assert.equal(await drop.getAttribute('aria-disabled'),'true')
  assert.equal(sockets,3,'A saved view should not join a new room')
  assert.deepEqual(errors,[])
  console.log('PASS · two real socket cuts, same action IDs, one potion per order, restock and frozen F9 view')
} finally {
  try{ await browser?.close() }
  finally{
    try{ await app?.close() }
    finally{ await rm(folder,{recursive:true,force:true,maxRetries:3}) }
  }
}

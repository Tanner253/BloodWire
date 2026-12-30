import { chromium } from 'playwright-core'
import { mkdir, mkdtemp, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { init, startGame } from '../dev.mjs'

await mkdir('.cache',{recursive:true})
const folder = await mkdtemp(resolve('.cache/cli-check-'))
await init(folder)
await assert.rejects(init(folder), /empty project/)
const app = await startGame({folder,port:0})
const errors=[]
let browser
try {
  for (const path of ['/game.mjs','/.pins/1.json','/tools/pins.mjs','/bloodwire/../hub.mjs','/bloodwire/game.mjs']) {
    assert.equal((await fetch(app.url+path)).status,404)
  }
  browser = await chromium.launch({channel:'chrome',headless:true})
  const session=await browser.newContext({viewport:{width:1360,height:896}})
  session.on('page',p=>{
    p.setDefaultTimeout(5500)
    p.on('pageerror',e=>errors.push(e.message))
    p.on('response',r=>{if(r.status()>=400)errors.push([r.url(),r.status()])})
  })
  const a=await session.newPage()
  await a.goto(app.url)
  await a.waitForSelector('#scores .entry')
  const room=await a.innerText('#room')
  assert.match(room,/^[A-Z0-9]{7}$/)
  const popup=session.waitForEvent('page')
  await a.click('#second')
  const b=await popup
  await b.waitForSelector('#scores .entry:nth-child(2)')
  await a.bringToFront()
  await a.keyboard.press('Space')
  await b.waitForFunction(()=>document.querySelector('#scores b').textContent==='1')
  await a.click('#inspect')
  await a.selectOption('#latency','160')
  await b.waitForFunction(()=>document.querySelector('#latency').value==='160')
  await a.selectOption('#loss','3')
  await a.selectOption('#jitter','20')
  await b.waitForFunction(()=>document.querySelector('#loss').value==='3' && document.querySelector('#jitter').value==='20')
  await a.click('#drop')
  await a.getByText(/Original seat recovered/).waitFor()
  console.log(await a.innerText('#history'))
  assert.match(await a.innerText('#metrics'),/Player p1/)
  assert.equal(await a.innerText('#scores b'),'1')
  await a.uncheck('#prediction')
  await a.keyboard.press('F9')
  await a.locator('#pin-note').fill('Verify a recovered player')
  await a.keyboard.press('Enter')
  await a.getByText(/Saved pin #1/).waitFor()
  const pins=execFileSync(process.execPath,['tools/pins.mjs'],{cwd:folder,encoding:'utf8',windowsHide:true})
  assert.match(pins,/Verify a recovered player/)
  assert.ok((await stat(join(folder,'.pins/1.png'))).size>5000)
  const c=await session.newPage()
  await c.goto(app.url+'/?pin=1')
  await c.getByText(/Saved frame/).waitFor()
  await a.screenshot({path:'.cache/kit-desktop.png',fullPage:true})
  await c.setViewportSize({width:390,height:844})
  await c.goto(app.url)
  await c.click('#room')
  await c.fill('input[name=room]',room)
  await c.click('#join .primary')
  await c.waitForSelector('#scores .entry:nth-child(3)')
  assert.equal(await c.innerText('#room'),room)
  assert.ok(await c.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await c.screenshot({path:'.cache/kit-mobile.png',fullPage:true})
  assert.deepEqual(errors,[])
  console.log('OK · fresh starter, two tabs, scoring, latency, disconnect, recovery, F9 save/list/restore and mobile room joining')
} finally {
  await browser?.close()
  app.close()
}

import {audit} from './accessibility.mjs'
import { chromium } from 'playwright-core'
import { mkdir, mkdtemp, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { init, startGame } from '../dev.mjs'

await mkdir('.cache',{recursive:true})
const folder = await mkdtemp(resolve('.cache/cli-check-'))
await init(folder)
await assert.rejects(init(folder), /empty project/)
const app = await startGame({folder,port:0})
const errors=[]
async function until(test,reason) {
  const deadline=performance.now()+3500
  while (!test()) {
    assert.ok(performance.now()<deadline,reason)
    await new Promise(resolve=>setTimeout(resolve,10))
  }
}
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
  assert.ok(await a.locator('canvas').evaluate(canvas=>canvas===document.activeElement))
  await a.locator('#room').focus()
  await a.keyboard.press('Space')
  await a.getByRole('dialog',{name:'Join a room'}).waitFor()
  assert.ok(await a.locator('input[name=room]').evaluate(input=>input===document.activeElement))
  await a.keyboard.press('Escape')
  assert.equal(await a.innerText('#scores b'),'0')
  await a.locator('canvas').focus()
  await a.keyboard.press('Space')
  await b.waitForFunction(()=>document.querySelector('#scores b').textContent==='1')
  await a.click('#inspect')
  await a.evaluate(()=>{
    window.transitions=[]
    new MutationObserver(()=>{
      window.transitions.push({
        status:document.getElementById('status').textContent,
        blocked:['dash','drop','prediction','invite','latency','loss','jitter'].every(id=>document.getElementById(id).disabled),
        overlay:!document.getElementById('overlay').hidden
      })
    }).observe(document.getElementById('status'),{childList:true,subtree:true,characterData:true})
  })
  await audit(a,'Spark Rush')
  await a.selectOption('#latency','160')
  await b.waitForFunction(()=>document.querySelector('#latency').value==='160')
  await a.selectOption('#loss','3')
  await a.selectOption('#jitter','20')
  await b.waitForFunction(()=>document.querySelector('#loss').value==='3' && document.querySelector('#jitter').value==='20')
  assert.equal(await a.getAttribute('#metrics','aria-live'),'off')
  assert.deepEqual(await a.evaluate(()=>window.transitions),[])
  await a.click('#drop')
  await a.getByText(/Original seat recovered/).waitFor()
  const changes=await a.evaluate(()=>window.transitions)
  assert.deepEqual(changes.map(c=>c.status),['Reconnecting','Syncing','Online'])
  assert.ok(changes.slice(0,2).every(c=>c.blocked && c.overlay))
  assert.ok(!changes[2].overlay)
  console.log(await a.innerText('#history'))
  assert.match(await a.innerText('#metrics'),/Player p1/)
  assert.equal(await a.innerText('#scores b'),'1')

  // A held movement key must not move a resumed player until a fresh press.
  const owner=app.hub.rooms.get(room).members.get('p1')
  await a.locator('canvas').focus()
  await a.keyboard.down('KeyD')
  await until(()=>owner.x>0,'movement did not reach the server')
  owner.ws.terminate()
  await a.waitForFunction(()=>window.transitions.filter(t=>t.status==='Online').length===2)
  await a.keyboard.down('KeyD')
  const resumed=owner.seq
  await until(()=>owner.seq>=resumed+15,'post-recovery input did not arrive')
  assert.equal(owner.x,0)
  await a.keyboard.up('KeyD')

  await a.uncheck('#prediction')
  await a.keyboard.press('F9')
  await a.locator('#pin-note').fill('Verify a recovered player')
  await audit(a,'F9 note')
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
  await c.waitForSelector('#scores .entry')
  const solo=app.hub.rooms.get(await c.innerText('#room')).members.get('p1')
  const closed=once(solo.ws,'close')
  solo.ws.terminate()
  await closed
  solo.expires=0
  await c.waitForSelector('#status.offline')
  assert.match(await c.innerText('#message'),/room has closed/i)
  assert.ok(await c.isVisible('#retry') && await c.isVisible('#fresh'))
  assert.ok(await c.isDisabled('#dash'))
  await audit(c,'expired room')
  assert.ok(await c.locator('#retry').evaluate(button=>button===document.activeElement))
  const retry=c.waitForEvent('domcontentloaded')
  await c.keyboard.press('Enter')
  await retry
  await c.waitForSelector('#status.offline')
  await c.click('#fresh')
  await c.waitForSelector('#scores .entry')
  await c.click('#room')
  await audit(c,'room switcher')
  await c.fill('input[name=room]',room)
  await c.click('#join .primary')
  await c.waitForSelector('#scores .entry:nth-child(3)')
  assert.equal(await c.innerText('#room'),room)
  assert.ok(await c.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await audit(c,'Spark Rush mobile')
  await c.screenshot({path:'.cache/kit-mobile.png',fullPage:true})
  assert.deepEqual(errors,[])
  console.log('OK · keyboard controls, two clients, scoring, latency, repeated recovery, expired rooms, F9 save/list/restore and mobile room joining')
} finally {
  await browser?.close()
  app.close()
}

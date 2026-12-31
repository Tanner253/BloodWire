// Run with node tools/lab-a11y.mjs. Serve the lab entirely from disk in a
// headless browser context. No external requests or system clipboard writes.
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {chromium} from 'playwright-core'
import {audit} from './accessibility.mjs'

const site = resolve(import.meta.dirname,'../site')
const base = 'http://127.0.0.1/BloodWire/'
const browser = await chromium.launch({channel:'chrome',headless:true})
try {
  const errors = []
  const page = await browser.newPage({reducedMotion:'reduce'})
  page.setDefaultTimeout(5000)
  page.on('pageerror',e=>errors.push(e.message))
  let failCapture = false
  await page.route('**/*',async route=>{
    const url = route.request().url()
    const name = url.slice(base.length)
    if (!url.startsWith(base) || !/^(?:mark\.svg|lab\/[\w./-]*)$/.test(name) || name.includes('..'))
      return route.abort()
    if (failCapture && name==='lab/engine/match.json') return route.fulfill({status:503})
    const path = resolve(site,name.endsWith('/') ? name+'index.html' : name)
    return route.fulfill({path})
  })
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{
    writeText:async text=>{
      if (window.denyCopy) throw Error('Unavailable')
      window.command=text
    }
  }}))
  const key = name=>page.keyboard.press(name)
  const focused = selector=>page.locator(selector).evaluate(el=>document.activeElement===el)
  const tick = async()=>Number(await page.inputValue('#tick'))
  const ready = async()=>{
    await page.goto(base+'lab/')
    await page.waitForSelector('[data-test=clean]:enabled')
    await page.waitForSelector('[data-run=bug]:enabled')
    await page.waitForSelector('#check:enabled')
  }
  await ready()
  await page.waitForSelector('#play:enabled')
  assert.equal(await tick(),51)
  for (const width of [1440,768,390,320]) {
    await page.setViewportSize({width,height:900})
    assert.equal(await page.locator('.ports a:visible').count(),4)
    const overflow = await page.evaluate(()=>[...document.querySelectorAll('html,body,.console,.pitch,.ports,.run')]
      .filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>e.className || e.tagName))
    assert.deepEqual(overflow,[],width+'px layout')
    if (width===1440 || width===320) await audit(page,'lab '+width)
  }
  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.waitForFunction(()=>document.querySelector('#play').textContent==='Pause' &&
    document.querySelector('#readout').textContent!=='TICK 0051')
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.waitForFunction(()=>document.querySelector('#play').textContent==='Play')
  await page.setViewportSize({width:1280,height:900})
  await key('Tab')
  assert.ok(await focused('.skip'))
  await key('Enter')
  assert.ok(await focused('main'))
  await key('Tab')
  assert.ok(await focused('[data-tick="231"]'))
  await key('Enter')
  assert.equal(await tick(),231)
  assert.match(await page.textContent('#matchStatus'),/Unity 3 points, offline/)
  assert.equal(await page.getByRole('img',{name:'Recorded player positions'}).count(),1)
  assert.match(await page.textContent('#positions'),/Unity at x/)
  await key('ArrowRight')
  assert.equal(await tick(),243)
  await key('ArrowRight')
  assert.ok(await focused('[data-tick="249"]'))
  assert.doesNotMatch(await page.textContent('#matchStatus'),/offline/)
  await key('End')
  assert.equal(await tick(),312)
  await key('Tab')
  assert.ok(await focused('#play'))
  await key('Space')
  await page.waitForFunction(()=>Number(document.querySelector('#tick').value)>312)
  await key('Tab')
  assert.ok(await focused('#tick'))
  assert.equal(await page.getByRole('button',{name:'Play recorded match'}).count(),1)
  await key('Home')
  assert.equal(await tick(),51)
  await key('ArrowRight')
  assert.equal(await tick(),54)
  assert.match(await page.getAttribute('#tick','aria-valuetext'),/Tick 54 of 375/)
  await key('End')
  assert.equal(await tick(),375)
  await key('Shift+Tab')
  await key('Space')
  await page.waitForFunction(()=>Number(document.querySelector('#tick').value)<375)
  await page.emulateMedia({reducedMotion:'no-preference'})
  const playingAt = await tick()
  await page.waitForFunction(t=>Number(document.querySelector('#tick').value)!==t,playingAt)
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.waitForFunction(()=>document.querySelector('#play').textContent==='Play')
  await page.locator('.ports a[href="#playtest"]').press('Enter')
  assert.ok(await focused('#playtest'))
  await page.locator('[data-run=bug]').press('ArrowRight')
  assert.match(await page.textContent('#outcome'),/PASS/)
  assert.equal(await page.getAttribute('[data-run=fixed]','aria-pressed'),'true')
  await page.locator('[data-points="2"]').press('Home')
  await page.locator('#check').press('Enter')
  assert.match(await page.textContent('#report'),/PASS/)
  await page.locator('[data-test=clean]').press('ArrowLeft')
  assert.match(await page.textContent('#inspect'),/Malformed/)
  await page.locator('#copy').press('Enter')
  await page.waitForFunction(()=>window.command==='node cli.mjs dev template')
  assert.match(await page.textContent('#copyStatus'),/copied/)
  await page.evaluate(()=>{window.denyCopy=true})
  await key('Enter')
  await page.waitForFunction(()=>window.getSelection().toString()==='node cli.mjs dev template')
  assert.match(await page.textContent('#copyStatus'),/selected/)
  await audit(page,'lab after keyboard changes')

  failCapture = true
  await ready()
  await page.waitForFunction(()=>document.querySelector('#matchStatus').textContent.includes('Could not load'))
  assert.ok(await page.isDisabled('#play'))
  assert.ok(await page.isDisabled('#tick'))
  assert.equal(await page.locator('[data-tick]:enabled').count(),0)
  assert.deepEqual(errors,[])
  console.log('PASS · keyboard navigation, score announcements, motion preferences, copy and asset failure')
} finally {
  await browser.close()
}

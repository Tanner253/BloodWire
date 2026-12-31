// Live browser check for the training range. Only the temporary copy receives F9 notes.
import assert from 'node:assert/strict'
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {audit} from './accessibility.mjs'
import {chromium} from 'playwright-core'
import {startGame} from '../dev.mjs'

const root = resolve(import.meta.dirname,'..')
const range = join(root,'examples/range')
const cache = join(root,'.cache')
await mkdir(cache,{recursive:true})
const folder = await mkdtemp(join(cache,'range-check-'))
const note = 'Check the centered shot after reload'
const errors = []
let browser, app

async function expectScores(page, expected) {
  await page.waitForFunction(scores => {
    const text = document.getElementById('scores').textContent
    return !text.includes('offline') && (text.match(/\d+\/\d+/g) || []).join(' ') === scores
  },expected)
}

// Wait for the current server snapshot to reach the canvas after a tab switch.
async function painted(page) {
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
}

async function comparePin(page,png) {
  await page.locator('#detail').filter({hasText:note}).waitFor()
  await painted(page)
  const diff = await page.evaluate(async encoded => {
    const image = new Image()
    image.src = 'data:image/png;base64,'+encoded
    await image.decode()
    const canvas = document.getElementById('arena')
    const {width,height} = canvas
    const saved = document.createElement('canvas')
    saved.width=width
    saved.height=height
    const ctx = saved.getContext('2d',{willReadFrequently:true})
    ctx.drawImage(image,0,0,width,height)
    // The PNG has a developer label at the top. Ignore that strip and allow
    // minor antialiasing differences between GPU and software rasterization.
    const pixels = scene=>scene.getImageData(0,36,width,height-36).data
    const reference = pixels(ctx)
    function compare() {
      const current = pixels(canvas.getContext('2d'))
      let changed=0
      for(let i=0;i<reference.length;i+=4) {
        if(Math.max(Math.abs(reference[i]-current[i]), Math.abs(reference[i+1]-current[i+1]),
            Math.abs(reference[i+2]-current[i+2]))>24) changed++
      }
      return changed/(reference.length/4)
    }
    const initial = compare()
    // Wait across several simulation ticks to distinguish a frozen trace
    // from a live canvas that happened to line up for a single frame.
    await new Promise(done=>setTimeout(done,260))
    return [initial,compare()]
  },png.toString('base64'))
  for(const fraction of diff) assert.ok(fraction < .002,'Restored pin differs from the saved frame by '+(fraction*100).toFixed(3)+'%')
}

try {
  await cp(join(range,'public'),join(folder,'public'),{recursive:true})
  const rules = pathToFileURL(join(range,'game.mjs')).href
  await writeFile(join(folder,'game.mjs'),'export {default} from '+JSON.stringify(rules)+'\n')
  app = await startGame({folder,port:0})
  browser = await chromium.launch({channel:'chrome',headless:true})
  const context = await browser.newContext({viewport:{width:1250,height:1000}})
  context.setDefaultTimeout(8500)
  context.on('page',page=>page.on('pageerror',e=>errors.push(e.message)))
  context.on('response',r=>{
    if(r.status()>=400 && !r.url().endsWith('/favicon.ico')) errors.push(r.status()+' '+r.url())
  })
  const pilot = await context.newPage()
  await pilot.goto(app.url)
  await expectScores(pilot,'0/0')
  await audit(pilot,'server range')
  const room = await pilot.innerText('#room')
  assert.match(room,/^[A-HJ-NP-Z2-9]{7}$/)
  const [peer] = await Promise.all([pilot.waitForEvent('popup'),pilot.click('#invite')])
  await Promise.all([expectScores(pilot,'0/0 0/0'),expectScores(peer,'0/0 0/0')])
  assert.equal(await peer.innerText('#room'),room)
  assert.equal(app.hub.stats().players,2)
  assert.equal(app.hub.stats().rooms,1)

  await pilot.bringToFront()
  // Minimize the age of the first shot on slower CI runners. The score can
  // only change when the live server accepts a shot within the history window.
  await pilot.locator('#delay').press('Home')
  assert.equal(await pilot.innerText('#lag'),'0 ms')
  await pilot.waitForFunction(()=>performance.now()>200)
  await painted(pilot)
  await pilot.getByRole('button',{name:'Fire test shot'}).click()
  const firstShot = await pilot.evaluate(()=>performance.now())
  await pilot.locator('#rewind[data-verdict="hit"]').waitFor()
  await painted(pilot)
  await pilot.keyboard.press('F9')
  await pilot.fill('#pin-note',note)
  const [saved] = await Promise.all([
    pilot.waitForResponse(r=>r.url()===app.url+'/api/pins' && r.request().method()==='POST'),
    pilot.keyboard.press('Enter'),
  ])
  assert.equal(saved.status(),201)
  assert.equal((await saved.json()).n,1)
  await pilot.locator('#pin-note').waitFor({state:'hidden'})
  const pin = JSON.parse(await readFile(join(folder,'.pins/1.json'),'utf8'))
  const png = await readFile(join(folder,'.pins/1.png'))
  assert.equal(pin.note,note)
  assert.equal(pin.frame.state.report.rewound,'hit')
  assert.equal(pin.frame.state.tick,pin.frame.state.report.shotTick)
  assert.equal(png.toString('hex',0,8),'89504e470d0a1a0a')
  await Promise.all([expectScores(pilot,'1/1 0/0'),expectScores(peer,'1/1 0/0')])

  await pilot.locator('#delay').press('End')
  assert.equal(await pilot.innerText('#lag'),'300 ms')
  // Very fast machines may save the note before the input cooldown ends.
  await pilot.waitForFunction(at=>performance.now()-at>200,firstShot)
  await pilot.click('#fire')
  await pilot.locator('#rewind[data-verdict="stale"]').waitFor()
  await Promise.all([expectScores(pilot,'1/2 0/0'),expectScores(peer,'1/2 0/0')])

  let noteSockets=0
  pilot.on('websocket',()=>noteSockets++)
  await pilot.goto(app.url+'/?pin=1')
  await comparePin(pilot,png)
  await pilot.reload()
  await comparePin(pilot,png)
  assert.equal(noteSockets,0,'Reading an F9 note must not join a live room')
  assert.equal(await pilot.innerText('#rewind'),'HIT')
  assert.equal(await pilot.isDisabled('#fire'),true)
  assert.deepEqual(errors,[])
  console.log('PASS · two live range clients, shared score, delayed shot rejected, F9 picture and frozen trace restored twice')
} finally {
  try {
    await browser?.close()
  } finally {
    try { await app?.close() }
    finally { await rm(folder,{recursive:true,force:true,maxRetries:3}) }
  }
}

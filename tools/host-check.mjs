// End-to-end browser test with an ephemeral loopback identity. No system trust changes.
import {audit} from './accessibility.mjs'
import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { randomBytes, X509Certificate, createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { startHost } from '../host.mjs'
import assert from 'node:assert/strict'

await mkdir('.cache',{recursive:true})
const scratch=await mkdtemp(resolve('.cache/tls-browser-'))
const key=join(scratch,'key.pem'),cert=join(scratch,'cert.pem')
const gitssl='C:/Program Files/Git/usr/bin/openssl.exe'
const bin=process.env.OPENSSL || (existsSync(gitssl)?gitssl:'openssl')
const secret=randomBytes(32).toString('base64url')
let browser,site
try {
  execFileSync(bin,['req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','1','-subj','/CN=localhost',
    '-addext','subjectAltName=DNS:localhost,IP:127.0.0.1','-out',cert,'-keyout',key],{windowsHide:true,stdio:'ignore'})
  const identity=new X509Certificate(await readFile(cert))
  const pin=createHash('sha256').update(identity.publicKey.export({format:'der',type:'spki'})).digest('base64')
  site=await startHost({folder:'template',port:0,cert,key,public:true,env:{BLOODWIRE_JOIN_KEY:secret}})
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--ignore-certificate-errors-spki-list='+pin]})
  const ctx=await browser.newContext()
  const errors=[]
  const urls=[]
  ctx.on('page',p=>{
    p.setDefaultTimeout(6000)
    p.on('pageerror',e=>errors.push(e.message))
    p.on('websocket',ws=>urls.push(ws.url()))
    p.on('console',m=>{if(m.text().includes(secret))errors.push('key exposure')})
  })
  ctx.on('request',r=>urls.push(r.url()))
  const a=await ctx.newPage()
  await a.goto(site.url)
  await a.waitForSelector('#join-key')
  await audit(a,'TLS admission')
  await a.fill('#join-key','x'.repeat(39))
  await a.click('#unlock')
  await a.getByText(/key rejected/).waitFor()
  assert.equal(site.hub.rooms.size,0)
  for (const p of [a,await ctx.newPage()]) {
    if(p!==a)await p.goto(a.url())
    await p.fill('#join-key',secret)
    await p.click('#unlock')
    await p.waitForSelector('#scores .entry')
    assert.equal(await p.locator('#inspect').isVisible(),false)
    assert.equal(await p.locator('#join-key').inputValue(),'')
    const stores=await p.evaluate(()=>JSON.stringify([localStorage,sessionStorage,document.cookie]))
    assert.ok(!stores.includes(secret))
  }
  await a.waitForSelector('#scores .entry:nth-child(2)')
  await a.bringToFront()
  await a.keyboard.press('Space')
  await a.waitForFunction(()=>document.querySelector('#scores b').textContent==='1')
  assert.ok(!urls.some(url=>url.includes(secret)))
  assert.ok(urls.some(url=>url.startsWith('wss:')))
  assert.deepEqual(errors,[])
  console.log('PASS · browser TLS host, rejected wrong key, 2 authorized players, scoring, no key in URLs or browser storage')
} finally {
  await browser?.close()
  await site?.close()
  for(const file of [key,cert]) await rm(file,{force:true})
}

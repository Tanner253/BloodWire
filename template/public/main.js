import { connectGame } from '/bloodwire/client.js'
import { installPins } from '/bloodwire/pins.js'
import { move, width, height, cooldown } from './move.js'
import { createRenderer } from './art.js'

const $ = id => document.getElementById(id)
const canvas = document.querySelector('canvas')
const { draw, burst } = createRenderer(canvas)
const params = new URLSearchParams(location.search)
let game, frame, lost, ready = false
$('room').onclick = () => {
  releaseControls()
  $('rooms').showModal()
  $('join').elements.room.select()
}
$('cancel').onclick = () => $('rooms').close()
$('retry').onclick = () => location.reload()
$('second').onclick = event => {
  // Return pointer users to the playfield when they switch tabs again.
  if (ready && event.detail) canvas.focus({preventScroll:true})
}
$('join').onsubmit = event => {
  event.preventDefault()
  location.search = '?room=' + $('join').elements.room.value.toUpperCase()
}
$('inspect').onclick = () => {
  $('panel').hidden = !$('panel').hidden
  $('inspect').setAttribute('aria-expanded', String(!$('panel').hidden))
  if (!$('panel').hidden) $('panel').scrollIntoView({block:'nearest'})
}
$('drop').onclick = () => game?.interrupt()
let desiredNetwork, networkDeadline, nextMetrics = 0
function network() {
  desiredNetwork = {latency:Number($('latency').value), jitter:Number($('jitter').value), loss:Number($('loss').value)}
  networkDeadline = performance.now()+1500
  game.simulate(desiredNetwork)
}
for (const key of ['latency','jitter','loss']) $(key).onchange = network
function inspect(state) {
  if (desiredNetwork && (!game.owner || performance.now()>networkDeadline ||
      Object.keys(desiredNetwork).every(k=>desiredNetwork[k]===state.network[k]))) desiredNetwork = null
  for (const key of ['latency','jitter','loss']) {
    $(key).disabled = !game.owner || !game.tools
    if (document.activeElement !== $(key)) $(key).value = String((desiredNetwork || state.network)[key])
  }
  if ($('panel').hidden || performance.now()<nextMetrics) return
  nextMetrics = performance.now()+250
  const s = game.stats
  $('metrics').textContent = [
    'Tick ' + state.tick,
    'Player ' + game.id,
    s.snapshotHz + ' snapshots/s',
    Math.round(s.buffer) + ' ms buffer',
    s.pending + ' inputs pending',
    state.dropped + ' simulated drops'
  ].join('   ·   ')
}

// Keyboard and pointer controls both produce a direction vector.
const keys = new Set()
const directions = new Set(['ArrowRight','ArrowLeft','ArrowUp','ArrowDown','KeyA','KeyD','KeyW','KeyS'])
let target, pointer
function releaseControls() {
  keys.clear()
  target = null
  if (pointer != null && canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer)
  pointer = null
  game?.input(0,0)
}
function canPlay() {
  return ready && !frame.world.winner && !document.hidden && !document.querySelector('dialog[open]')
}
const down = (a,b) => Number(keys.has(a) || keys.has(b))
function steer() {
  let x = down('ArrowRight','KeyD') - down('ArrowLeft','KeyA')
  let y = down('ArrowDown','KeyS') - down('ArrowUp','KeyW')
  const me = frame?.players.find(p => p.id === game.id)
  if (target && me) {
    const dx = target.x - me.x, dy = target.y - me.y
    const scale = Math.max(22, Math.hypot(dx,dy))
    x = dx / scale
    y = dy / scale
  }
  game.input(x,y)
}

function dash() {
  if (canPlay() && !$('dash').disabled) game.action('dash', {})
}
$('dash').onclick = dash
$('again').onclick = () => { if (ready) game.action('again', {}) }
window.addEventListener('keydown', e => {
  if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey || !canPlay()) return
  if (e.target.closest('input, textarea, select, [contenteditable]')) return
  if (e.code === 'Space') {
    if (e.target.closest('button, a')) return
    e.preventDefault()
    if (!e.repeat) dash()
  } else if (directions.has(e.code)) {
    e.preventDefault()
    if (!e.repeat) keys.add(e.code)
  }
})
window.addEventListener('keyup', e => keys.delete(e.code))
window.addEventListener('blur',releaseControls)
document.addEventListener('visibilitychange',releaseControls)
document.addEventListener('focusin',e=>{ if (e.target.closest('dialog')) releaseControls() })
function aim(e) {
  const rect = canvas.getBoundingClientRect()
  target = { x:(e.clientX-rect.left)*width/rect.width, y:(e.clientY-rect.top)*height/rect.height }
}
canvas.onpointerdown = e => {
  if (!canPlay() || !e.isPrimary) return
  pointer = e.pointerId
  canvas.setPointerCapture(pointer)
  aim(e)
}
canvas.onpointermove = e => { if (pointer === e.pointerId && canPlay()) aim(e) }
canvas.onlostpointercapture = e => {
  if (pointer === e.pointerId) { pointer = null; target = null }
}

// Rebuild the roster only when a player joins, leaves or scores.
let roster
function updateHUD() {
  const { players, world, myId } = frame
  const signature = players.map(p => [p.id,p.name,p.score,p.connected].join(':')).join('|')
  if (roster !== signature) {
    roster = signature
    $('scores').replaceChildren(...players.map(p => {
      const entry = document.createElement('li')
      entry.className = 'entry'
      entry.style.color = p.color
      entry.textContent = p.name
      const points = document.createElement('b')
      points.textContent = p.score
      const tag = document.createElement('small')
      tag.textContent = p.connected ? (p.id === myId ? 'YOU' : '') : 'AWAY'
      if (tag.textContent) entry.append(tag)
      entry.append(points)
      return entry
    }))
  }
  const me = players.find(p => p.id === myId)
  $('dash').disabled = !ready || !me || me.cooldown > 0 || !!world.winner
  $('dash').querySelector('progress').value = 1 - (me?.cooldown || 0) / cooldown
  if ($('goal').textContent !== String(world.goal)) $('goal').textContent = world.goal
  if (world.winner && ($('overlay').hidden || $('message').textContent !== world.winner + ' wins!')) {
    releaseControls()
    $('message').textContent = world.winner + ' wins!'
    if (ready) notify($('message').textContent)
  }
  $('overlay').hidden = !world.winner
  $('again').hidden = !world.winner || !ready
}

// Retain the last image for a note, but never steer from a stale snapshot.
function pause(status, reason) {
  ready = false
  releaseControls()
  desiredNetwork = null
  canvas.tabIndex = -1
  for (const id of ['dash','prediction','drop','latency','loss','jitter','invite']) $(id).disabled = true
  $('second').removeAttribute('href')
  $('again').hidden = true
  $('overlay').hidden = false
  $('retry').hidden = status !== 'offline'
  $('fresh').hidden = status === 'syncing'
  $('message').textContent = reason
  const changed = $('status').className !== status
  if (changed) {
    $('status').className = status
    $('status').textContent = {reconnecting:'Reconnecting',syncing:'Syncing',offline:'Offline'}[status]
  }
  $('ping').textContent = ''
  $('metrics').textContent = ''
  if (status === 'offline') {
    $('history').textContent = reason
    $('history').className = 'offline'
    // A server rejection supplies its reason immediately after the status.
    if (changed) queueMicrotask(()=>{
      if (!document.querySelector('dialog[open]')) $('retry').focus({preventScroll:true})
    })
  }
}

function resume() {
  ready = true
  canvas.tabIndex = 0
  $('status').textContent = 'Online'
  $('status').className = 'online'
  $('second').href = '?room=' + encodeURIComponent(game.room)
  $('invite').disabled = $('prediction').disabled = false
  $('drop').disabled = !game.tools
  $('inspect').hidden = $('latency').parentElement.hidden = !game.tools
  if (!game.tools) $('panel').hidden = true
  $('retry').hidden = $('fresh').hidden = true
  nextMetrics = 0
  if (lost) {
    const delay = Math.round(performance.now()-lost.time)
    const same = game.id===lost.id
    const text = same ? 'Rejoined as ' + game.id + ' in ' + delay + ' ms. Original seat recovered.' : 'Seat expired. New ID ' + game.id
    $('history').textContent = text
    $('history').className = same ? 'online' : 'reconnecting'
    if ($('panel').hidden) notify(text)
    lost = null
  }
}

function loop() {
  const state = game.sample()
  if (state) {
    frame = { ...state, myId:game.id, pickups:state.world.pickups }
    if (!ready) resume()
    updateHUD()
    inspect(state)
    if (canPlay()) steer()
    const ping = Math.round(game.ping) + ' ms'
    if ($('ping').textContent !== ping) $('ping').textContent = ping
  }
  draw(frame)
  if (game.status !== 'offline') requestAnimationFrame(loop)
}

function readKey() {
  const popup = $('access')
  const field = $('join-key')
  return new Promise(resolve=>{
    $('access-cancel').onclick = () => popup.close('cancel')
    $('access-form').onsubmit = e => { e.preventDefault(); popup.close('accept') }
    popup.onclose = () => {
      const key = popup.returnValue === 'accept' ? field.value : null
      field.value = ''
      resolve(key)
    }
    popup.returnValue = 'cancel'
    popup.showModal()
  })
}
async function start() {
  const names = ['Echo','Luna','Nova','Iris','Atlas','Pip','Bolt','Rio']
  const name = names[Math.floor(Math.random()*names.length)]
  const hosted = location.protocol === 'https:' && await fetch('/bloodwire/host.json',{cache:'no-store'})
    .then(r=>r.ok ? r.json() : null).then(m=>m?.auth===true)
  for (;;) {
    const auth = hosted ? await readKey() : undefined
    if (auth === null) throw Error('Connection cancelled')
    try {
      game = await connectGame({room:params.get('room') || '',name,move,auth})
      break
    } catch (e) {
      if (!hosted || !/access denied|unauthorized/i.test(e.message)) throw e
      $('access-info').textContent = 'Join key rejected. Check the key with your host and try again.'
    }
  }
  game.on('event', ({name,data}) => { if (name === 'spark') burst(data) })
  game.on('error', message => pause('offline',message || 'Could not rejoin this room.'))

  const local = '?room=' + encodeURIComponent(game.room)
  history.replaceState(null, '', local)
  $('room').textContent = game.room
  $('room').setAttribute('aria-label','Room ' + game.room + '. Switch rooms')
  $('invite').onclick = async () => {
    try {
      await navigator.clipboard.writeText(game.inviteURL)
      notify('Invite link copied')
    } catch { window.prompt('Copy this invite link', game.inviteURL) }
  }
  $('prediction').onchange = e => { game.predict = e.target.checked }
  game.on('status',status=>{
    if (status==='reconnecting') {
      lost ??= {id:game.id, time:performance.now()}
      pause(status,'Reconnecting…')
      $('history').textContent = 'Connection dropped. Trying to rejoin as ' + lost.id + '…'
      $('history').className = 'reconnecting'
    } else if (status==='online') pause('syncing','Syncing the room…')
    else if (status==='offline') pause('offline','Connection closed.')
  })
  loop()
}

let timer
function notify(message) {
  $('notice').textContent = message
  $('notice').hidden = false
  clearTimeout(timer)
  timer = setTimeout(() => { $('notice').hidden = true }, 3000)
}
$('expand').hidden = !document.fullscreenEnabled
$('expand').onclick = () => document.fullscreenElement
  ? document.exitFullscreen() : $('stage').requestFullscreen()

// A note link renders a saved frame without opening a network session.
if (location.protocol === 'http:') installPins({ canvas, getFrame:() => frame, notify, restore(snapshot) {
  frame = snapshot
  updateHUD()
  draw(frame)
  $('status').textContent = 'Saved frame · tick ' + frame.tick
  window.addEventListener('resize', () => draw(frame))
}})
if (params.has('pin') && location.protocol === 'http:') {
  $('room').textContent = 'PIN ' + params.get('pin')
  $('room').setAttribute('aria-label',$('room').textContent + '. Switch rooms')
  $('second').textContent = 'Back to game'
  $('second').href = './'
  $('second').target = '_self'
  $('invite').hidden = true
  $('message').textContent = 'Opening note…'
  $('fresh').hidden = false
} else {
  start().catch(error => pause('offline',error.message || 'Could not join this room.'))
}

import { connectGame } from '/bloodwire/client.js'
import { installPins } from '/bloodwire/pins.js'
import { move, width, height, cooldown } from './move.js'
import { createRenderer } from './art.js'

const $ = id => document.getElementById(id)
const canvas = document.querySelector('canvas')
const { draw, burst } = createRenderer(canvas)
const params = new URLSearchParams(location.search)
let game, frame, lost
$('room').onclick = () => $('rooms').showModal()
$('cancel').onclick = () => $('rooms').close()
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
let desiredNetwork, networkDeadline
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
  if ($('panel').hidden) return
  const s = game.stats
  $('drop').disabled = game.status !== 'online'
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
let target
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
  if (!$('dash').disabled) game.action('dash', {})
}
$('dash').onclick = dash
$('again').onclick = () => game.action('again', {})
window.addEventListener('keydown', e => {
  if (e.target.matches('input, textarea, select') || document.querySelector('dialog[open]')) return
  if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault()
  if (!e.repeat && e.code === 'Space') dash()
  keys.add(e.code)
})
window.addEventListener('keyup', e => keys.delete(e.code))
window.addEventListener('blur', () => {
  target = null
  keys.clear()
  game?.input(0,0)
})
function aim(e) {
  const rect = canvas.getBoundingClientRect()
  target = { x:(e.clientX-rect.left)*width/rect.width, y:(e.clientY-rect.top)*height/rect.height }
}
canvas.onpointerdown = e => { canvas.setPointerCapture(e.pointerId); aim(e) }
canvas.onpointermove = e => { if (canvas.hasPointerCapture(e.pointerId)) aim(e) }
canvas.onlostpointercapture = () => { target = null }

// Rebuild the roster only when a player joins, leaves or scores.
let roster
function updateHUD() {
  const { players, world, myId } = frame
  const signature = players.map(p => [p.id,p.name,p.score,p.connected].join(':')).join('|')
  if (roster !== signature) {
    roster = signature
    $('scores').replaceChildren(...players.map(p => {
      const entry = document.createElement('span')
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
  $('dash').disabled = !game || !me || me.cooldown > 0 || !!world.winner
  $('dash').querySelector('progress').value = 1 - (me?.cooldown || 0) / cooldown
  $('goal').textContent = world.goal
  $('overlay').hidden = !world.winner
  if (world.winner) $('message').textContent = world.winner + ' wins!'
  $('again').hidden = !world.winner || !game
}

function loop() {
  if (document.querySelector('dialog[open]')) {
    keys.clear()
    target = null
  }
  steer()
  const state = game.sample()
  if (state) {
    frame = { ...state, myId:game.id, pickups:state.world.pickups }
    updateHUD()
    inspect(state)
    $('status').textContent = game.status[0].toUpperCase() + game.status.slice(1) + ' · ' + Math.round(game.ping) + ' ms'
    $('status').className = game.status
  }
  draw(frame)
  requestAnimationFrame(loop)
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
  game.on('error', e => {
    notify(e.message || String(e))
    $('fresh').hidden = false
    $('second').textContent = 'New room'
    $('second').href = './'
    $('second').target = '_self'
    $('invite').disabled = true
  })

  const local = '?room=' + encodeURIComponent(game.room)
  history.replaceState(null, '', local)
  $('room').textContent = game.room
  $('second').href = local
  $('invite').disabled = false
  $('invite').onclick = async () => {
    try {
      await navigator.clipboard.writeText(game.inviteURL)
      notify('Invite link copied')
    } catch { window.prompt('Copy this invite link', game.inviteURL) }
  }
  $('prediction').disabled = false
  $('prediction').onchange = e => { game.predict = e.target.checked }
  $('inspect').hidden = !game.tools
  $('latency').parentElement.hidden = !game.tools
  game.on('status',status=>{
    if(status==='reconnecting' && !lost) {
      lost = {id:game.id, time:performance.now()}
      $('history').textContent = 'Connection dropped. Trying to rejoin as ' + lost.id + '…'
      $('history').style.color = '#ffad71'
    } else if(status==='online' && lost) {
      const delay = Math.round(performance.now()-lost.time)
      $('history').textContent = game.id===lost.id ? 'Rejoined as ' + game.id + ' in ' + delay + ' ms. Original seat recovered.' : 'Seat expired. New ID ' + game.id
      $('history').style.color = game.id===lost.id ? '#6af0ab' : '#ffad71'
      lost = null
    }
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
  $('second').textContent = 'Back to game'
  $('second').href = './'
  $('second').target = '_self'
  $('invite').hidden = true
  $('message').textContent = 'Opening note…'
  $('fresh').hidden = false
} else {
  start().catch(error => {
    $('message').textContent = error.message || 'Could not join this room'
    $('status').textContent = 'Offline'
    $('fresh').hidden = false
  })
}

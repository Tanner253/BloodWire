const el = id => document.getElementById(id)
const modes = [...document.querySelectorAll('[data-mode]')]
const motion = matchMedia('(prefers-reduced-motion: reduce)')
const matrix = el('matrix')
const snapshot = !!matrix
const payload = 'receipt ✓'
const frame = [0x81, 11, ...new TextEncoder().encode(payload)]
const legend = ['FIN', 'LEN', ...'receipt', '␣', '└', '✓', '┘']
const size = snapshot ? 1024 : frame.length
const minCut = snapshot ? 1 : 0
const maxCut = size - minCut
const cells = snapshot ? [] : frame.map((value, i) => {
  const cell = document.createElement('span')
  const hex = document.createElement('b')
  const label = document.createElement('small')
  hex.textContent = value.toString(16).padStart(2, '0').toUpperCase()
  label.textContent = legend[i]
  cell.append(hex, label)
  el('bytes').append(cell)
  return cell
})

const human = {
  queued: 'queued',
  timeout: 'timeout',
  [payload]: payload,
  abnormal: 'abnormal close',
  fragment: 'first frame',
  ping: 'Ping',
  pong: 'Pong',
  drop: 'disconnect',
  complete: 'snapshot',
}
const traces = new Map()
let mode = 'eof', run, started = null, display = {}, visible = true
let nextFrame = 0, lastFrame = 0, ambientUntil = 0

function key(cut, type) { return type + '-' + cut }
function bytes(n) { return n + (n === 1 ? ' byte' : ' bytes') }

// One column-major cell per payload byte. Keep the exact count at both
// extremes even when several bytes share a column on small screens.
function paintBytes(n) {
  if (!matrix || !run) return
  const context = matrix.getContext('2d')
  if (!context) return
  const rows = matrix.width < 650 * Math.min(devicePixelRatio || 1, 2) ? 16 : 8
  const dx = matrix.width / (size / rows)
  const dy = matrix.height / rows
  context.clearRect(0, 0, matrix.width, matrix.height)
  for (let i = 0; i < size; i++) {
    context.fillStyle = i >= n ? '#463130' : i >= run.cut ? '#7ce9bc' : '#ff594a'
    context.fillRect(Math.floor(i / rows) * dx, (i % rows) * dy, dx * .72, dy * .71)
  }
}

function setView(state, label, n, eventCount) {
  if (state !== display.state) el('demo').dataset.state = state
  if (label !== display.label) el('result').textContent = label
  if (snapshot) {
    if (eventCount !== display.eventCount) {
      el('counter').textContent = eventCount >= 3 ? 'Pong sent.' : eventCount === 2 ? 'Ping in.' : 'Open.'
      el('demo').dataset.pong = String(eventCount >= 3)
    }
  } else if (n !== display.n) el('counter').textContent = String(n).padStart(2, '0')
  if (state !== display.state || n !== display.n || run !== display.run) {
    paintBytes(n)
    cells.forEach((cell, i) => {
      cell.className = i >= n ? 'missing' : i >= run.cut ? 'resumed' : ''
    })
  }
  if (run !== display.run || eventCount !== display.eventCount) {
    const items = run.events.slice(0, eventCount).map(event => {
      const item = document.createElement('li')
      item.dataset.event = event === payload ? 'receipt' : event
      item.textContent = event === 'timeout' ? 'timeout · ' + run.timeMs + ' ms' : human[event]
      return item
    })
    el('events').replaceChildren(...items)
  }
  display = { state, label, n, eventCount, run }
}

function describe() {
  const missing = size - run.cut
  if (snapshot) {
    const sent = 'The client sent a Pong after ' + bytes(run.cut) + '. '
    if (!run.snapshots) return sent + 'The connection dropped before the last ' + bytes(missing) + ' arrived. The game received no snapshot.'
    return sent + 'After a ' + run.timeMs + ' ms virtual timeout, the final ' + bytes(missing) +
      ' completed one byte-perfect snapshot.'
  }
  if (!missing) return 'All 13 bytes arrived before the connection closed. The client received one complete receipt.'
  if (run.timeMs) return 'The read timed out after ' + run.timeMs + ' ms. The ' +
    (missing === 1 ? 'last byte' : 'remaining ' + bytes(missing)) +
    ' arrived on the same connection. The client received the receipt once.'
  return 'Disconnect after ' + bytes(run.cut) + '. The client saw “queued” and an abnormal close. No partial receipt reached the game.'
}

function playback(playing) {
  el('demo').dataset.playing = String(playing)
  el('play').querySelector('span').textContent = playing ? 'Stop' : 'Replay'
  el('play').querySelector('path').setAttribute('d', playing ? 'M2 2H14V14H2Z' : 'M2 1 15 8 2 15Z')
}

function renderSnapshotCase() {
  const title = 'snapshot split at ' + run.cut + ' with ' + run.mode
  el('case-code').textContent = `namespace receipt

test "${title}" {
    let result = snapshot_trial(${run.cut}, ${run.mode === 'pause'})?
    assert result.pong
    assert result.snapshots == ${run.snapshots}
    assert result.timeMs == ${run.timeMs}
}`
  el('case-label').textContent = title
  el('copy-case').textContent = 'Copy test'
  el('case').hidden = false
}

// The whole frame has already arrived at cut 13, so there is nothing to resume.
function renderCase() {
  const title = run.mode === 'pause' && !run.timeMs ? 'full delivery at byte 13' :
    (run.timeMs ? 'pause' : 'disconnect') + ' after ' + bytes(run.cut)
  const lines = [
    'let (client, peer) = wiretest.open()?',
    'defer client.abort()',
    'defer peer.close()',
    '',
    'client.send_text("save", wiretest.after(100))?',
    'peer.expect_text("save")?',
    'peer.text("queued")?',
    'peer.text("receipt ✓", .Some(' + run.cut + '))?',
  ]
  const read = 'client.next_event(wiretest.after(100))'
  if (!run.timeMs) lines.push('peer.disconnect()?')
  lines.push('assert ' + read + '? == .Some(.Message(.Text("queued")))')
  if (run.timeMs) lines.push(
    'assert (try ' + read + ') is .Err(.Transport(.Timeout))',
    'peer.resume()?',
    'peer.disconnect()?',
  )
  if (run.receipts) lines.push('assert ' + read + '? == .Some(.Message(.Text("receipt ✓")))')
  lines.push(
    'assert ' + read + '? == .Some(.Closed(.Abnormal))',
    'assert ' + read + '? is .None',
    'assert !peer.has_request()?',
  )
  const code = el('case-code')
  code.textContent = 'namespace receipt\n\ntest "save reply with ' + title + '" {\n    provide { wiretest.Network } {\n'
  for (const line of lines) {
    const row = document.createElement(line.startsWith('peer.') ? 'b' : 'span')
    row.textContent = (line && '        ' + line) + '\n'
    code.append(row)
  }
  code.append('    }\n}')
  el('case-label').textContent = title
  el('copy-case').textContent = 'Copy test'
  el('case').hidden = false
}

function finish() {
  started = null
  playback(false)
  const delivered = snapshot ? run.snapshots : run.receipts
  const label = snapshot ? (delivered ? '1 snapshot.' : 'No snapshot.') :
    (delivered ? '1 receipt.' : 'No receipt.')
  setView(delivered ? 'ok' : 'lost', label, delivered ? size : run.cut, run.events.length)
  el('summary').textContent = describe()
  draw(motion.matches ? 0 : performance.now() / 1000)
}

function select(n, type = mode) {
  mode = type
  run = traces.get(key(n, type))
  el('share').textContent = 'Copy case link'
  el('back').disabled = n === minCut
  el('next').disabled = n === maxCut
  el('cut').value = n
  for (const button of modes) button.setAttribute('aria-pressed', button.dataset.mode === mode)
  if (snapshot) {
    el('chosen').textContent = n + ' B'
    el('remaining').textContent = (size - n) + ' B'
    el('cut').setAttribute('aria-valuetext', bytes(n) + ' in the first frame, ' + bytes(size - n) + ' remaining')
    renderSnapshotCase()
  } else {
    el('chosen').textContent = bytes(n)
    el('cut').setAttribute('aria-valuetext', bytes(n) + ' of 13 before interruption')
    renderCase()
  }
  el('demo').style.setProperty('--offset', n * 100 / size + '%')
  ambientUntil = performance.now() + 4600
  finish()
  wake()
}

function playSnapshot(t) {
  if (t < 1) return setView('send', 'Waiting.', Math.floor(t * run.cut), 0)
  if (t < 1.6) return setView('send', 'Waiting.', run.cut, 1)
  if (t < 2.2) return setView('send', 'Waiting.', run.cut, 2)
  if (t < 3.1) return setView('wait', 'Waiting.', run.cut, 3)
  if (!run.snapshots) return finish()
  if (t < 3.95) return setView('wait', 'Timed out.', run.cut, 4)
  if (t < 4.85) {
    const count = run.cut + Math.floor((t - 3.95) / .9 * (size - run.cut))
    return setView('send', 'Resuming…', count, 4)
  }
  finish()
}

function play(now) {
  // Presentation time only. The timeout and outcome are read from the trace.
  const t = (now - started) / 1000
  if (snapshot) return playSnapshot(t)
  const pause = run.events.includes('timeout')
  const total = pause ? 4.8 : 3.6
  if (t >= total) return finish()
  if (t < .6) return setView('send', 'Queued.', 0, 1)
  const count = Math.floor(Math.min(1, (t - .6) / 1.72) * run.cut)
  if (t < 2.36) return setView('send', 'Reading…', count, 1)
  if (pause && t < 3.37) return setView('wait', 'Timed out.', run.cut, 2)
  if (pause && t < 3.9) {
    const sent = run.cut + Math.floor((t - 3.37) / .53 * (frame.length - run.cut))
    return setView('send', 'Resuming…', sent, 2)
  }
  if (!run.receipts) return setView('lost', 'No receipt.', run.cut, run.events.length)
  setView('ok', '1 receipt.', frame.length, run.events.length - Number(t < total - .48))
}

function frameLoop(now) {
  nextFrame = 0
  if (document.hidden || !visible) return
  if (now - lastFrame >= 30 || motion.matches) {
    if (started !== null) play(now)
    draw(motion.matches ? 0 : now / 1000)
    lastFrame = now
  }
  if ((now < ambientUntil && !motion.matches) || started !== null) nextFrame = requestAnimationFrame(frameLoop)
}

function wake() {
  if (!nextFrame && visible && !document.hidden) nextFrame = requestAnimationFrame(frameLoop)
}

el('play').onclick = () => {
  if (started !== null) return finish()
  started = performance.now()
  playback(true)
  el('summary').textContent = 'Replaying a recorded ' + (mode === 'eof' ? 'disconnect' : 'pause') +
    ' after ' + bytes(run.cut) + '.'
  play(started)
  wake()
}
el('back').onclick = () => select(run.cut - 1)
el('next').onclick = () => select(run.cut + 1)
el('cut').oninput = () => select(el('cut').valueAsNumber)
for (const button of modes) button.onclick = () => select(run.cut, button.dataset.mode)
async function copy(id, button) {
  const source = el(id)
  try {
    await navigator.clipboard.writeText(source.textContent)
    button.textContent = 'Copied'
  } catch {
    const range = document.createRange()
    range.selectNodeContents(source)
    getSelection().removeAllRanges()
    getSelection().addRange(range)
    button.textContent = 'Select and copy'
  }
}
el('copy').onclick = () => copy('commands', el('copy'))
el('copy-case').onclick = () => copy('case-code', el('copy-case'))
el('share').onclick = async () => {
  const selected = run
  // Include only the test parameters, even when the page came from a tracked link.
  const url = new URL(location.pathname, location.origin)
  url.searchParams.set('cut', selected.cut)
  url.searchParams.set('mode', selected.mode)
  try {
    await navigator.clipboard.writeText(url.href)
    if (run === selected) el('share').textContent = 'Link copied'
  } catch {
    if (run === selected) {
      history.replaceState(null, '', url)
      el('share').textContent = 'Copy from the address bar'
    }
  }
}

function readFragments(data) {
  const expected = maxCut * 2
  if (data.version !== '0.2.0' || data.payloadBytes !== size || data.runs.length !== expected) throw Error()
  for (const item of data.runs) {
    const { split, mode, pong, timeMs, snapshots } = item
    if (!['eof', 'pause'].includes(mode) || !Number.isInteger(split) || split < minCut || split > maxCut) throw Error()
    if (pong !== true || timeMs !== (mode === 'pause' ? 100 : 0) || snapshots !== Number(mode === 'pause')) throw Error()
    const events = ['fragment', 'ping', 'pong', ...(snapshots ? ['timeout', 'complete'] : ['drop'])]
    traces.set(key(split, mode), { ...item, cut: split, events })
  }
  if (traces.size !== expected) throw Error()
}

function readData(data) {
  if (data.payload !== payload || data.frameBytes !== frame.length || data.runs.length !== 28) throw Error()
  for (const item of data.runs) {
    const { cut, mode, events, timeMs, requests, receipts, closed } = item
    if (!['eof', 'pause'].includes(mode) || !Number.isInteger(cut) || cut < 0 || cut > frame.length) throw Error()
    const expected = ['queued']
    if (mode === 'pause' && cut < frame.length) expected.push('timeout')
    if (mode === 'pause' || cut === frame.length) expected.push(payload)
    expected.push('abnormal')
    if (JSON.stringify(events) !== JSON.stringify(expected) || !closed || requests !== 1 ||
        timeMs !== (expected.includes('timeout') ? 100 : 0) || receipts !== Number(expected.includes(payload))) throw Error()
    traces.set(key(cut, mode), item)
  }
  if (traces.size !== 28) throw Error()
}

// The diagram encodes the recorded state, with a decorative bundle of filaments
// that breaks, waits, or carries the completed message across the screen.
const canvas = el('wire')
const ctx = canvas.getContext('2d')
let width = 0, height = 0
function glow(x, y, r, tone, opacity) {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, r)
  gradient.addColorStop(0, 'rgba(' + tone + ',' + opacity + ')')
  gradient.addColorStop(.26, 'rgba(' + tone + ',' + opacity * .39 + ')')
  gradient.addColorStop(1, 'rgba(' + tone + ',0)')
  ctx.fillStyle = gradient
  ctx.fillRect(x - r, y - r, r * 2, r * 2)
}

function star(x, y, size) {
  ctx.beginPath()
  ctx.moveTo(x - size * 2, y)
  ctx.lineTo(x - 1, y - 1)
  ctx.lineTo(x, y - size)
  ctx.lineTo(x + 1, y - 1)
  ctx.lineTo(x + size * 2, y)
  ctx.lineTo(x + 1, y + 1)
  ctx.lineTo(x, y + size)
  ctx.lineTo(x - 1, y + 1)
  ctx.fillStyle = '#fff7dd'
  ctx.fill()
}

// A pulse travels through the first bundle while the WebSocket answers.
// The gap at the center represents the missing continuation.
function heartbeat(t, y, center, gap) {
  const beat = (t * .8) % 1
  const scale = Math.min(height * .28, width * .122)
  const x = center - Math.max(gap, width * .06) - scale * 1.65
  const points = [[-1.2,0],[-.85,0],[-.62,-.16],[-.48,0],[-.32,0],[-.20,.28],[0,-.94],
    [.19,.47],[.33,0],[.44,0],[.61,-.24],[.79,0],[1.1,0]]
  ctx.save()
  ctx.strokeStyle = '#ffe2d2'
  ctx.lineWidth = 1.9
  ctx.lineJoin = 'round'
  ctx.shadowColor = '#ff1f11'
  ctx.shadowBlur = 12
  ctx.globalAlpha = .76 + Math.cos(beat * 2 * Math.PI) * .23
  ctx.beginPath()
  for (const [dx, dy] of points) ctx.lineTo(x + dx * scale, y + dy * scale)
  ctx.stroke()
  const head = beat * 2.3 - 1.2
  const i = points.findIndex(p => p[0] > head)
  if (i > 0) {
    const [a,b] = points[i - 1]
    const [c,d] = points[i]
    const py = y + (b + (head - a) * (d - b) / (c - a)) * scale
    glow(x + head * scale, py, 30, '255,72,56', .9)
    star(x + head * scale, py, 5)
  }
  ctx.restore()
}

function draw(t) {
  if (!ctx || !width || !height) return
  const state = display.state
  const lost = state === 'lost'
  const waiting = state === 'wait'
  const compact = width < 650
  const y = height * .726
  const center = width / 2
  const gap = lost ? Math.min(47, width * .067) : waiting ? 11 : 0
  const tone = state === 'ok' ? '83,216,172' : waiting ? '249,162,70' : '255,48,37'
  const phase = t * 1.4
  ctx.clearRect(0, 0, width, height)
  ctx.fillStyle = '#ffc0a321'
  for (let i = center % 24; i < width; i += 24) {
    for (let j = y % 24; j < height; j += 24) ctx.fillRect(i, j, 1, 1)
  }
  ctx.globalCompositeOperation = 'lighter'
  const wave = (x, k) => {
    const u = x / width
    const d = Math.abs(u - .5)
    const amp = Math.sin(d * Math.PI) * Math.min(1, d * 12)
    const base = Math.sin(4 * Math.PI * u + .4 * Math.sin(phase) + k) * .36
    const sweep = Math.sin(8 * Math.PI * u + k * 2.6 - phase * .7) * .45
    const flicker = Math.sin(29 * u - phase + k * 1.8) * .18
    return y + (base + sweep + flicker) * amp * height * .20 +
      k * Math.min(4, d * 40) + (lost ? Math.sign(u - .5) * 5 : 0)
  }
  for (const side of [-1, 1]) {
    const color = side === -1 ? '255,48,37' : tone
    const start = center + gap * side
    const dim = side === 1 && lost
    const steps = Math.ceil(width / 10)
    const edge = side === 1 ? width : 0
    for (let strand = 0; strand < 30; strand++) {
      const k = (strand / 29 - .5) * 2.4
      ctx.beginPath()
      for (let j = 0; j <= steps; j++) {
        const x = start + (edge - start) * j / steps
        ctx.lineTo(x, wave(x, k))
      }
      ctx.strokeStyle = 'rgba(' + color + ',' + (dim ? .16 : strand % 7 === 0 ? .6 : .29) + ')'
      ctx.lineWidth = strand % 7 === 0 ? 1.1 : .65
      ctx.stroke()
    }
    for (let i = 0; i < (compact ? 7 : 16); i++) {
      const a = (t * (.13 + i % 5 * .037) + i * .633) % 1
      const x = side === -1 ? a * start : start + (width - start) * a
      const h = wave(x, Math.sin(i * 23))
      glow(x, h, dim ? 8 : 16, color, dim ? .32 : .69)
      ctx.fillStyle = dim ? '#ff837740' : '#ffeed3e8'
      ctx.fillRect(x - 1.1, h - 1, 2.2, 2)
    }
    if (gap > 0) {
      const cy = wave(start, 0)
      glow(start, cy, compact ? 50 : 94, color, .63 + Math.sin(3 * t) * .08)
      glow(start, cy, 19, color, .92)
      star(start, cy, 8)
      for (let s = 1; s <= (compact ? 22 : 46); s++) {
        const f = (s * .3752 + t * (.47 + (s % 8) * .07)) % 1
        const angle = s * 49.37
        const x = start + Math.cos(angle) * f * gap * 1.13
        const h = cy + Math.sin(angle) * f * height * .27
        ctx.fillStyle = 'rgba(255,156,117,' + (1 - f) + ')'
        ctx.fillRect(x, h, s % 3 + 1, 1.2)
      }
    }
  }
  if (lost || waiting) {
    const r = compact ? 9 : 14
    ctx.strokeStyle = waiting ? '#ffdf94' : '#ff7362'
    ctx.lineWidth = compact ? 2 : 3
    ctx.beginPath()
    for (const x of [-1, 1]) {
      ctx.moveTo(center + x * r * .34 + (lost ? r * .29 : 0), y - r)
      ctx.lineTo(center + x * r * .34 - (lost ? r * .29 : 0), y + r)
    }
    ctx.stroke()
  } else {
    const x = state === 'ok' ? width * .82 : width * ((t * .58) % 1)
    const h = wave(x, 0)
    glow(x, h, compact ? 41 : 72, tone, .6)
    glow(x, h, 15, tone, .78)
    star(x, h, 11 + Math.sin(4 * t) * 1.5)
  }
  if (snapshot && display.eventCount >= 3) heartbeat(t, y, center, gap)
  ctx.globalCompositeOperation = 'source-over'
}

function resize() {
  const scale = Math.min(devicePixelRatio || 1, 2)
  if (matrix) {
    matrix.width = matrix.clientWidth * scale
    matrix.height = matrix.clientHeight * scale
    paintBytes(display.n)
  }
  width = canvas.clientWidth
  height = canvas.clientHeight
  canvas.width = width * scale
  canvas.height = height * scale
  ctx?.setTransform(scale, 0, 0, scale, 0, 0)
  draw(motion.matches ? 0 : performance.now() / 1000)
}
const observer = new ResizeObserver(resize)
observer.observe(canvas)
if (matrix) observer.observe(matrix)
new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting
  wake()
}).observe(canvas)
document.addEventListener('visibilitychange', wake)
motion.addEventListener('change', () => {
  if (run && motion.matches) finish()
  wake()
})
async function start() {
  const response = await fetch(snapshot ? './fragments.json' : './runs.json')
  if (!response.ok) throw Error()
  const data = await response.json()
  if (snapshot) readFragments(data)
  else readData(data)
  const params = new URLSearchParams(location.search)
  const linked = traces.get(key(params.get('cut'), params.get('mode')))
  if (linked) select(linked.cut, linked.mode)
  else select(snapshot ? 768 : 12)
  for (const control of [...modes, el('play'), el('cut'), el('share')]) control.disabled = false
  wake()
}

start().catch(() => {
  el('summary').textContent = 'The recorded runs could not load. Reload the page or run the kit locally below.'
  el('result').textContent = 'No data'
})

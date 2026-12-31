import {draw} from './signal.js'

const el = id => document.getElementById(id)
const motion = matchMedia('(prefers-reduced-motion: reduce)')
const modes = [...document.querySelectorAll('[data-mode]')]
const select = el('split')
const region = el('region')
const size = 1024
const format = n => n.toLocaleString('en-US')
const bytes = n => format(n) + (n === 1 ? ' byte' : ' bytes')
const time = n => n.toFixed(1) + ' ms'
const traces = new Map()
const names = {iad1:'Washington, D.C.', fra1:'Frankfurt', hnd1:'Tokyo'}
let run, events, playing = false, start, frame, lastDraw, ambientUntil, visible = true

async function load(file, internet) {
  const response = await fetch(file)
  if (!response.ok) throw Error('Missing record')
  const data = await response.json()
  if (data.version !== '0.3.0' || data.payloadBytes !== size || !data.runs.length) throw Error('Invalid record')
  if (internet && (data.protocol !== 'wss' || data.reason !== 'deploy' || data.code !== 1001)) throw Error('Unexpected setup')
  const seen = new Set()
  for (const row of data.runs) {
    const {mode, split, code, reply, pong, snapshots, region, pingMs, closeMs} = row
    if (!Number.isInteger(split) || split < 1 || split >= size || !['close','complete'].includes(mode) ||
        code !== 1001 || reply !== 1001 || pong !== true || snapshots !== Number(mode === 'complete')) throw Error('Unexpected result')
    if (internet && (typeof region !== 'string' || !/^[a-z0-9-]{1,24}$/.test(region) ||
        row.reason !== data.reason || row.ping !== true || row.replyBytes !== 0 ||
        ![pingMs, closeMs].every(n => Number.isFinite(n) && n >= 0))) {
      throw Error('Invalid measurement')
    }
    const key = [internet ? region : 'sim', split, mode].join('-')
    if (seen.has(key)) throw Error('Duplicate measurement')
    seen.add(key)
  }
  return data
}

function chart(runs) {
  const medians = [...traces.keys()].map(region => {
    const values = runs.filter(row => row.region === region).map(row => row.pingMs).sort((a,b) => a-b)
    // Both modes are present for every split, so this count is even.
    const middle = values.length / 2
    return {region, ms:(values[middle-1] + values[middle]) / 2}
  })
  const longest = Math.max(...medians.map(point => point.ms), 1)
  for (const point of medians) {
    const row = document.createElement('li')
    const bar = document.createElement('i')
    const label = document.createElement('strong')
    bar.setAttribute('aria-hidden','true')
    bar.style.setProperty('--width', 100*point.ms/longest + '%')
    label.textContent = Math.round(point.ms) + ' ms'
    row.append(point.region,bar,label)
    el('times').append(row)
  }
  el('latency').hidden = false
}

function showResults({client, clientOS, server, runs}) {
  const early = runs.filter(row => row.mode === 'close')
  const late = runs.filter(row => row.mode === 'complete')
  const measures = [
    ['Trials', rows => rows.length],
    ['Pongs', rows => rows.filter(row => row.pong).length],
    ['1001 replies', rows => rows.filter(row => row.reply === 1001).length],
    ['Snapshots', rows => rows.reduce((n, row) => n + row.snapshots, 0)],
  ]
  for (const [name, value] of measures) {
    const tr = el('measures').insertRow()
    const th = document.createElement('th')
    th.scope = 'row'
    th.textContent = name
    tr.append(th)
    for (const group of [early, late]) tr.insertCell().textContent = format(value(group))
  }
  el('count').textContent = traces.size + (traces.size === 1 ? ' region' : ' regions') + ' · replay'
  el('edition').textContent = format(runs.length) + ' PUBLIC WSS TRIALS'
  chart(runs)
  el('scope').textContent = client + ' on ' + clientOS + ' connected to ' + server +
    ' over public WSS. The server measured Ping to matching Pong, then Close to the end of the connection. The animation slows down the exchange. These are individual observations. No server was restarted.'
}

function renderCase() {
  el('case-code').textContent = [
    'namespace receipt',
    '',
    'test "snapshot ' + run.mode + ' at byte ' + run.split + '" {',
    '    let result = close_trial(' + run.split + ', ' + (run.mode === 'complete') + ')?',
    '    assert result.pong',
    '    assert result.code == ' + run.code,
    '    assert result.reply == ' + run.reply,
    '    assert result.snapshots == ' + run.snapshots,
    '}',
  ].join('\n')
  el('case').hidden = false
  el('copy-case').textContent = 'Copy test'
}

function update(n, stage, label) {
  el('sent').textContent = format(n)
  const missing = size - n
  el('gap').textContent = missing ? bytes(missing) + ' left' : 'All bytes sent'
  el('detail').textContent = label
  const final = stage >= events.length - 1
  const delivered = run.snapshots && stage >= 3
  el('demo').dataset.state = delivered ? 'ok' : final ? 'lost' : 'wait'
  el('result').textContent = delivered ? '1 snapshot' : final ? '0 snapshots' : 'Waiting'
  for (const [i, item] of events.entries()) {
    item.className = i > stage ? 'future' : i === stage && !final ? 'active' :
      i >= events.length - 2 ? 'closing' : i >= 2 ? 'complete' : ''
  }
}

function setButton(active) {
  playing = active
  el('play').querySelector('span').textContent = active ? 'Stop' : 'Replay'
  el('play').querySelector('path').setAttribute('d',active ? 'M2 2H14V14H2Z' : 'M2 1 15 8 2 15Z')
}

function finish() {
  setButton(false)
  update(run.snapshots ? size : run.split, events.length - 1, 'Close ' + run.code + ' returned')
  el('summary').textContent = run.region + ' · ' + (run.snapshots
    ? 'The final ' + (run.split === size-1 ? 'byte' : bytes(size - run.split)) + ' arrived before Close. The client received one exact copy of the snapshot.'
    : 'The server closed after ' + bytes(run.split) + '. The client answered both Ping and Close without delivering a partial snapshot.')
}

function choose(mode) {
  run = traces.get(region.value).get(+select.value)[mode]
  for (const button of modes) button.setAttribute('aria-pressed', button.dataset.mode === mode)
  el('ping').textContent = time(run.pingMs)
  el('end').textContent = time(run.closeMs)
  el('share').textContent = 'Copy case link'
  const steps = ['Frame 1','Ping','Pong',...(run.snapshots ? ['Frame 2'] : []),'Close','Reply']
  events = steps.map(name => {
    const li = document.createElement('li')
    li.textContent = name
    return li
  })
  el('events').replaceChildren(...events)
  renderCase()
  finish()
  ambientUntil = performance.now() + 3600
  lastDraw = 0
  wake()
}

function chooseRegion(split, mode) {
  const values = [...traces.get(region.value).keys()].sort((a,b) => a - b)
  select.replaceChildren(...values.map(n => new Option(format(n) + ' B', n)))
  select.value = values.includes(split) ? split : values.at(-1)
  choose(mode)
}

function paint(now) {
  const elapsed = (now - start) / 1000
  const end = run.snapshots ? 4.1 : 3.3
  if (playing && elapsed >= end + .65) finish()
  let count = run.snapshots ? size : run.split
  let stage = events.length - 1
  if (playing) {
    if (elapsed < 1.3) {
      stage = 0
      count = Math.floor(run.split * elapsed / 1.3)
    } else if (elapsed < 2.05) {
      stage = 1
      count = run.split
    } else if (elapsed < 2.65) {
      stage = 2
      count = run.split
    } else if (elapsed < end - .65) {
      stage = 3
    } else if (elapsed < end) {
      stage = events.length - 2
    }
    update(count,stage,events[stage].textContent)
  }
  draw(motion.matches ? 0 : now / 1000, count, stage === events.length - 1 && !run.snapshots)
}

function loop(now) {
  frame = 0
  if (!visible || document.hidden || !run) return
  if (!lastDraw || now - lastDraw >= 31) {
    paint(now)
    lastDraw = now
  }
  if (playing || (!motion.matches && now < ambientUntil)) wake()
}

function wake() {
  if (!frame && visible && !document.hidden) frame = requestAnimationFrame(loop)
}

new ResizeObserver(() => {lastDraw = 0; wake()}).observe(el('signal'))
new IntersectionObserver(([entry]) => {visible = entry.isIntersecting; wake()}).observe(el('signal'))
document.addEventListener('visibilitychange', wake)
motion.addEventListener('change', () => {lastDraw = 0; wake()})
el('play').onclick = () => {
  if (playing) finish()
  else {
    start = performance.now()
    setButton(true)
    el('summary').textContent = 'Replaying the recorded ' + run.region + ' exchange with ' + bytes(run.split) + ' in the first frame.'
  }
  lastDraw = 0
  wake()
}
region.onchange = () => chooseRegion(run.split, run.mode)
select.onchange = () => choose(run.mode)
for (const button of modes) button.onclick = () => choose(button.dataset.mode)

async function copy(button, source) {
  const selected = run
  const url = new URL(location.pathname, location.origin)
  if (!source) url.search = new URLSearchParams({region:run.region,split:run.split,mode:run.mode})
  try {
    await navigator.clipboard.writeText(source ? source.textContent : url.href)
    if (selected === run || source === el('commands')) button.textContent = source ? 'Copied' : 'Link copied'
  } catch {
    if (selected !== run && source !== el('commands')) return
    if (source) {
      const range = document.createRange()
      range.selectNodeContents(source)
      getSelection().removeAllRanges()
      getSelection().addRange(range)
      button.textContent = 'Select and copy'
    } else {
      history.replaceState(null, '', url)
      button.textContent = 'Copy address bar'
    }
  }
}
el('copy').onclick = () => copy(el('copy'), el('commands'))
el('copy-case').onclick = () => copy(el('copy-case'), el('case-code'))
el('share').onclick = () => copy(el('share'))

load('./internet.json', true).then(data => {
  for (const row of data.runs) {
    if (!traces.has(row.region)) traces.set(row.region, new Map())
    const table = traces.get(row.region)
    if (!table.has(row.split)) table.set(row.split, {})
    table.get(row.split)[row.mode] = row
  }
  for (const [name, rows] of traces) {
    for (const pair of rows.values()) if (!pair.close || !pair.complete) throw Error('Unpaired trial')
    region.add(new Option(name + (names[name] ? ' · ' + names[name] : ''), name))
  }
  const params = new URLSearchParams(location.search)
  if (traces.has(params.get('region'))) region.value = params.get('region')
  showResults(data)
  chooseRegion(Number(params.get('split')), params.get('mode') === 'complete' ? 'complete' : 'close')
  for (const control of [...modes, select, region, el('play'), el('share')]) control.disabled = false
}).catch(() => {
  el('summary').textContent = 'The WSS results could not be verified. Open the raw results below or try again.'
  el('result').textContent = 'No data'
})
load('./sim.json', false).then(data => {
  if (data.runs.length !== (size - 1) * 2) throw Error('Missing case')
  el('sim-result').textContent = 'In a separate simulation using Blood’s SimNet, ' + format(data.runs.length) +
    ' cases passed. The test tries both closing sequences at all 1,023 splits of a 1,024-byte snapshot. It checks the Pong, both Close codes and every byte of each completed snapshot.'
}).catch(() => {
  el('sim-result').textContent = 'The simulation results could not be verified. Download the kit to run the native tests locally.'
})

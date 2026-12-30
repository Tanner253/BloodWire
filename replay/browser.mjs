import { check, fields, inspect, plain, readRecords, maxBytes, maxRows, maxRow, parseRow, synchronous } from './format.mjs'

const dt = 1 / 60
const uint = n => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const playerId = id => typeof id === 'string' && /^p[1-9]\d{0,9}$/.test(id)
const playerName = name => typeof name === 'string' && name.length > 0 && name.length <= 32
const copy = value => JSON.parse(JSON.stringify(value))

function validateMember(m, movement) {
  fields(m, ['id','name','connected','ack'], movement && m.connected ? ['input','moved'] : [])
  check(playerId(m.id) && playerName(m.name) && typeof m.connected === 'boolean' && uint(m.ack), 'Invalid player metadata')
  if (movement && m.connected) {
    fields(m.input, ['x','y','buttons'])
    const {x,y,buttons} = m.input
    check([x,y].every(n => Number.isFinite(n) && Math.abs(n) <= 1) &&
      uint(buttons) && buttons <= 65535, 'Invalid movement input')
    if ('moved' in m) check(plain(m.moved), 'Invalid movement result')
  }
}

function validate(row) {
  const extras = {
    world:[], spawn:['info'], leave:['member'], action:['members','id','name','data'], tick:['members']
  }
  const {hook,room,tick,expected} = row
  check(typeof hook === 'string' && Object.hasOwn(extras,hook), 'Unknown simulation hook')
  fields(row, ['hook','room','tick','expected',...extras[hook]])
  check(typeof room === 'string' && /^[A-Z0-9]{1,24}$/.test(room) && uint(tick), 'Invalid room or tick')
  if (hook === 'world') {
    fields(expected, ['world'])
    check(plain(expected.world), 'Expected world object')
  } else if (hook === 'spawn') {
    fields(row.info, ['id','name','index','bot'])
    const {id,name,index,bot} = row.info
    check(playerId(id) && playerName(name) && uint(index) && index < 64 && typeof bot === 'boolean', 'Invalid spawn')
    fields(expected, ['player'])
    check(plain(expected.player), 'Expected player object')
  } else if (hook === 'leave') {
    validateMember(row.member,false)
    fields(expected, ['player','world'])
    check(plain(expected.player) && plain(expected.world), 'Invalid leave result')
  } else {
    check(Array.isArray(row.members) && row.members.length <= 64, 'Invalid roster')
    row.members.forEach(m => validateMember(m,hook === 'tick'))
    if (hook === 'action') {
      check(playerId(row.id) && typeof row.name === 'string' && /^[a-zA-Z][a-zA-Z0-9_.-]{0,47}$/.test(row.name)
        && JSON.stringify(row.data).length <= 2048, 'Invalid action')
    }
    fields(expected, ['players','world','events'])
    check(Array.isArray(expected.players) && expected.players.length === row.members.length &&
      expected.players.every(plain) && plain(expected.world) && Array.isArray(expected.events) &&
      expected.events.length <= 256, 'Invalid tick or action result')
    for (const event of expected.events) {
      fields(event, ['name','data'], ['to'])
      check(typeof event.name === 'string' && event.name.length <= 48, 'Invalid emitted event')
    }
  }
}

function difference(expected, actual, path = '') {
  if (expected === actual) return
  if (!expected || !actual || typeof expected !== 'object' || typeof actual !== 'object' ||
      Array.isArray(expected) !== Array.isArray(actual)) return {path,expected,actual}
  const keys = new Set([...Object.keys(expected),...Object.keys(actual)])
  for (const key of keys) {
    const next = Array.isArray(expected) ? path + '[' + key + ']'
      : /^[a-zA-Z_]\w*$/.test(key) ? (path ? path + '.' : '') + key
      : path + '[' + JSON.stringify(key) + ']'
    const left = Object.hasOwn(expected,key), right = Object.hasOwn(actual,key)
    if (!left || !right) return { path:next, expected:left ? expected[key] : '<absent>', actual:right ? actual[key] : '<absent>' }
    const change = difference(expected[key],actual[key],next)
    if (change) return change
  }
}

function applyMember(p, m) {
  check(p && p.id === m.id, 'Roster does not match prior spawns')
  Object.assign(p, { name:m.name, connected:m.connected, ack:m.ack })
}

class HookError extends Error {
  constructor(hook, error) {
    const category = ['SyntaxError','TypeError','RangeError','ReferenceError'].includes(error?.name) ? error.name : 'Error'
    super(category)
    this.hook = hook
  }
}

function simulate(row, rooms, game, stats, onTick) {
  function call(hook, ...args) {
    try { return synchronous(game[hook]?.(...args)) }
    catch (error) { throw new HookError(hook,error) }
  }
  const {hook,room,tick,expected} = row
  let state = rooms.get(room)
  if (!state) {
    check(hook === 'world' && tick === 0, 'Room must start with a world at tick 0')
    check(rooms.size < 1024, 'Too many rooms')
    state = {tick:0, players:new Map(), slots:new Map(), seen:new Set()}
    rooms.set(room,state)
    stats.rooms++
  }
  check(tick === state.tick + (hook === 'tick' ? 1 : 0), 'Out-of-order simulation record')
  state.tick = tick
  let phase = hook
  const compare = (before, after, path) => {
    inspect(after)
    const change = difference(before,after,path)
    if (change) return {room,tick,hook:phase,...change}
  }

  // All behavior comes from the explicit local game definition. The expected
  // player and world values below are compared only, never used to drive it.
  if (hook === 'world') {
    state.players.clear()
    state.slots.clear()
    state.world = call('world',room) ?? {}
    return compare(expected,{world:state.world})
  }
  if (hook === 'spawn') {
    const {id,name,index} = row.info
    check(!state.players.has(id) && !state.slots.has(index), 'Duplicate player or slot')
    const player = call('spawn',{...row.info}) ?? {}
    state.players.set(id,{...player,id,name,connected:true,ack:0})
    state.slots.set(index,id)
    if (!state.seen.has(id)) {
      state.seen.add(id)
      stats.players++
      stats.joins++
    }
    stats.peakPlayers = Math.max(stats.peakPlayers,state.players.size)
    return compare(expected,{player})
  }
  const world = state.world
  if (hook === 'leave') {
    const p = state.players.get(row.member.id)
    applyMember(p,row.member)
    state.players.delete(p.id)
    for (const [slot,id] of state.slots) if (id === p.id) state.slots.delete(slot)
    call('leave',p,world)
    stats.leaves++
    return compare(expected,{player:p,world})
  }

  const players = [...state.players.values()]
  check(row.members.length === players.length, 'Incomplete roster')
  players.forEach((p,i) => applyMember(p,row.members[i]))
  const events = []
  function emit(name,data,to) {
    check(events.length < 256, 'Too many events')
    inspect(data)
    events.push({name,data:copy(data),...(to === undefined ? {} : {to})})
  }
  const ctx = {room,tick,dt,players,world,emit}
  if (hook === 'action') {
    const player = state.players.get(row.id)
    check(player?.connected, 'Action from missing or disconnected player')
    stats.actions++
    call('action',{...ctx,player},row.name,row.data)
  } else {
    stats.ticks++
    phase = 'move'
    for (const [i,m] of row.members.entries()) {
      if (!m.connected) continue
      stats.inputs++
      call('move',players[i],m.input,dt)
      const delta = compare(m.moved ?? expected.players[i],players[i],'players[' + i + ']')
      if (delta) return {...delta, player:m.id}
    }
    phase = 'tick'
    call('tick',ctx)
  }
  stats.events += events.length
  const delta = compare(expected,{players,world,events})
  if (!delta && hook === 'tick' && onTick) onTick(copy({room,tick,players,world,events}))
  return delta
}

// For web demos, parse text locally. This module has no filesystem, network
// or dynamic import calls. Both entry points use the same validation and runner.
function *textLines(text) {
  const encoder = new TextEncoder()
  check(typeof text === 'string' && text.length <= maxBytes && encoder.encode(text).length <= maxBytes,
    'Expected replay text up to 64 MiB')
  let number = 0
  for (let start = 0; start < text.length;) {
    const end = text.indexOf('\n',start)
    check(end >= 0, 'Incomplete replay row')
    const line = text.slice(start,end)
    check(++number <= maxRows + 2 && encoder.encode(line).length <= maxRow, 'Replay record limit exceeded')
    yield parseRow(line,number)
    start = end + 1
  }
}

export function verifyText(text, game, options) {
  return verifyRows(textLines(text),game,options)
}

export function verifyRows(lines, game, {onTick} = {}) {
  check(typeof game?.move === 'function', 'Supply a trusted game definition with move()')
  const rooms = new Map()
  const stats = {ok:true,rooms:0,ticks:0,players:0,peakPlayers:0,joins:0,leaves:0,actions:0,events:0,inputs:0}
  let line = 1
  for (const row of readRecords(lines)) {
    line++
    try {
      validate(row)
      const divergence = simulate(row,rooms,game,stats,onTick)
      if (divergence) return {...stats,ok:false,divergence}
    } catch (error) {
      if (error instanceof HookError) {
        const divergence = {room:row.room,tick:row.tick,hook:error.hook,path:'exception',
          expected:'returned normally', actual:error.message}
        return {...stats,ok:false,divergence}
      }
      throw new Error('Replay line ' + line + ' · ' + error.message)
    }
  }
  check(stats.ticks > 0 && stats.players > 0, 'No playable ticks in this capture')
  return stats
}

const count = (n, label) => n + ' ' + label + (n === 1 ? '' : 's')
function show(value) {
  const text = JSON.stringify(value)
  return text.length > 160 ? text.slice(0,157) + '…' : text
}

export function formatReport(result) {
  const {rooms,players,ticks,actions,events,divergence:d} = result
  if (result.ok) return 'PASS  ' + [count(rooms,'room'), count(players,'player'), count(ticks,'tick'),
    count(actions,'action'),count(events,'event')].join(' · ')
  return [
    'DIVERGED  room ' + d.room + ' · tick ' + d.tick + ' · ' + d.hook + (d.player ? ' · ' + d.player : ''),
    '  field     ' + d.path,
    '  expected  ' + show(d.expected),
    '  actual    ' + show(d.actual)
  ].join('\n')
}

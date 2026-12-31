import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {createTicketIssuer} from 'bloodwire/tickets'
import {createTicketGate} from '../tickets.mjs'

const key = () => randomBytes(32).toString('base64url')
const room = 'ABCJ234'
const userId = 'private-player-932'

test('issuance requires an explicit account and room decision, with bounded lifetime',()=>{
  for (const secret of [undefined, 'short', ' '.repeat(64), 'a'.repeat(257)])
    assert.throws(()=>createTicketIssuer({secret}),/ticket key/)
  const issue = createTicketIssuer({secret:key()})
  for (const id of [undefined,null,'',' ',123,'bad\ud800','é'.repeat(129)])
    assert.throws(()=>issue({userId:id,room}),/account ID/)
  for (const code of [undefined,null,'*','bad','ABCDEFGH','AAAAAA0','ABC 234'])
    assert.throws(()=>issue({userId,room:code}),/room/)
  for (const ttlSeconds of [0,0.5,301,NaN,'30'])
    assert.throws(()=>issue({userId,room,ttlSeconds}),/ttlSeconds/)
  const a = issue({userId,room})
  assert.ok(a.length<180)
  assert.ok(!a.includes(userId))
  assert.notEqual(issue({userId,room}),a)
})

test('only a verified ticket with the intended purpose and room can be committed',()=>{
  const secret = key(), gate = createTicketGate({secret})
  const issue = createTicketIssuer({secret})
  const ticket = issue({userId,room})
  const own = issue({userId,room:''})
  const foreign = createTicketIssuer({secret:key()})({userId,room})
  for(const bad of [null,{},secret,foreign,own,ticket+'.',ticket+'=',ticket.slice(1),
    ticket.replace('.60.','.300.'),ticket.replace('bw1.','bw2.'),'x'.repeat(5000)])
    assert.equal(gate(bad,room),undefined)
  assert.equal(gate(ticket,''),undefined)
  assert.equal(gate(ticket,'ABCDEFG'),undefined)
  assert.equal(gate(ticket.replace(room,'ABCDEFG'),'ABCDEFG'),undefined)
  assert.ok(gate(ticket,room)) // no seat allocated yet
  const accepted = gate(ticket,room)
  accepted.commit()
  assert.equal(gate(ticket,room),undefined)
  assert.equal(gate(own,''),undefined)
  assert.equal(accepted.resume(ticket),true)
  assert.equal(accepted.resume(own),false)
  accepted.release()
  assert.equal(gate(ticket,room),undefined)
  assert.ok(gate(own,''))
})

test('admission rejects earlier process tickets and expiry, including a local clock rollback',t=>{
  const secret = key(), issue = createTicketIssuer({secret})
  let now = Date.now()
  t.mock.method(Date,'now',()=>now)
  const stale = issue({userId,room})
  now += 10
  const gate = createTicketGate({secret})
  assert.equal(gate(stale,room),undefined)
  const fresh = issue({userId,room,ttlSeconds:1})
  now += 999
  assert.ok(gate(fresh,room))
  now++
  assert.equal(gate(fresh,room),undefined)
  now -= 500
  assert.equal(gate(fresh,room),undefined)
})

test('a full replay cache denies admissions without evicting an unexpired entry',t=>{
  let now = Date.now()
  t.mock.method(Date,'now',()=>now)
  const secret = key(), gate = createTicketGate({secret}), issue = createTicketIssuer({secret})
  const first = issue({userId,room,ttlSeconds:60})
  for(let i=0;i<4096;i++) {
    const permit = gate(i ? issue({userId,room,ttlSeconds:1}) : first,room)
    permit.commit()
    permit.release()
  }
  const last = issue({userId,room})
  assert.equal(gate(last,room),undefined)
  now+=1000
  assert.equal(gate(first,room),undefined)
  assert.ok(gate(last,room))
})

test('a restored account keeps only its original resume proof, even beyond ticket expiry',t=>{
  let now = Date.now()
  t.mock.method(Date,'now',()=>now)
  const secret = key(), issue = createTicketIssuer({secret}), gate = createTicketGate({secret})
  const ticket = issue({userId,room,ttlSeconds:1})
  const unused = issue({userId:'unused',room})
  const accepted = gate(ticket,room)
  assert.throws(()=>accepted.checkpoint(),/committed/)
  accepted.commit()
  const text = JSON.stringify({gate:gate.checkpoint(),seat:accepted.checkpoint()})
  for (const privateValue of [secret,ticket,unused,userId]) assert.equal(text.includes(privateValue),false)
  const image = JSON.parse(text)
  now += 1001
  const next = createTicketGate({secret})
  next.restoreSpent(image.gate)
  const seat = next.restore(image.seat)
  assert.deepEqual(seat.checkpoint(),image.seat)
  assert.equal(next.checkpoint().spent.length,0)
  const fresh = issue({userId,room})
  assert.equal(next(unused,room),undefined)
  assert.equal(next(fresh,room),undefined)
  assert.equal(seat.resume(ticket),true)
  for (const wrong of [fresh,unused,undefined,image.seat.proof,ticket+'x']) assert.equal(seat.resume(wrong),false)
  seat.release()
  assert.equal(seat.resume(ticket),false)
  const other = next(fresh,room)
  other.commit()
  seat.release()
  assert.equal(next(issue({userId,room}),room),undefined)
})

test('a same-millisecond restart keeps spent tickets after seat release, even in an empty host',t=>{
  let now = Date.now()
  t.mock.method(Date,'now',()=>now)
  const secret = key(), issue = createTicketIssuer({secret}), gate = createTicketGate({secret})
  const used = issue({userId,room})
  const permit = gate(used,room)
  permit.commit()
  permit.release()
  const image = gate.checkpoint()
  const next = createTicketGate({secret})
  next.restoreSpent(JSON.parse(JSON.stringify(image)))
  assert.equal(next(used,room),undefined)
  assert.ok(next(issue({userId,room}),room))
  image.spent[0][0] = ''
  assert.deepEqual(next.checkpoint(),gate.checkpoint())
  const empty = createTicketGate({secret})
  now += 60001
  empty.restoreSpent(gate.checkpoint())
  assert.equal(empty.checkpoint().spent.length,0)
})

test('failed restoration cannot install a forged gate, duplicate seat or alternate resume proof',()=>{
  const secret = key(), issue = createTicketIssuer({secret}), gate = createTicketGate({secret})
  const accepted = gate(issue({userId,room}),room)
  accepted.commit()
  const data = gate.checkpoint(), saved = accepted.checkpoint()
  assert.throws(()=>createTicketGate({secret:key()}).restoreSpent(data),/checkpoint/)
  const next = createTicketGate({secret})
  for (const bad of [null,{}, {...data,spent:[]},{...data,spent:[null]},
    {...data,highWater:data.highWater+1},{...data,seal:key()}])
    assert.throws(()=>next.restoreSpent(bad),/checkpoint/)
  assert.throws(()=>next.restore(saved),/checkpoint/)
  next.restoreSpent(data)
  assert.throws(()=>next.restoreSpent(data),/checkpoint/)
  for (const bad of [null,{}, {...saved,proof:key()},{...saved,subject:key()},{...saved,seal:key()}])
    assert.throws(()=>next.restore(bad),/checkpoint/)
  const seat = next.restore(saved)
  assert.throws(()=>next.restore(saved),/checkpoint/)
  seat.release()
  next(issue({userId,room}),room)
  assert.throws(()=>next.restore(saved),/checkpoint/)
})

test('a checkpoint clock rollback cannot re-open pre-checkpoint ordinary admissions',t=>{
  let now = Date.now()
  t.mock.method(Date,'now',()=>now)
  const secret = key(), issue = createTicketIssuer({secret}), gate = createTicketGate({secret})
  const earlier = issue({userId,room})
  now += 50
  const saved = gate.checkpoint()
  now -= 100
  const next = createTicketGate({secret})
  next.restoreSpent(saved)
  assert.equal(next(earlier,room),undefined)
  now += 101
  assert.ok(next(issue({userId,room}),room))
})

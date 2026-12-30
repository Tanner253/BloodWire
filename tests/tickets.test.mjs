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

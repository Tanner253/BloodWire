import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {createHub} from '../hub.mjs'
import {Wire} from '../web/wire.js'

test('starter server syncs two clients without an arena or game adapter', {timeout:4000}, async t=>{
  const http=createServer()
  const hub=createHub(http)
  const clients=[]
  t.after(()=>{clients.forEach(c=>c.close()); hub.close();http.close()})
  await new Promise(resolve=>http.listen(0,'127.0.0.1',resolve))
  const url='ws://127.0.0.1:'+http.address().port+'/wire'
  function seat(room) {
    return new Promise(resolve=>{
      const w=new Wire({room,url})
      clients.push(w)
      w.on('welcome',()=>resolve(w)).connect()
    })
  }
  const a=await seat(),b=await seat(a.room)
  assert.throws(()=>a.sync({v:{pos:1}}))
  assert.throws(()=>a.sync({v:Infinity}))
  assert.equal(a.sync({x:41,team:'red',jump:false}),1)
  assert.equal(b.sync({x:42}),1)
  const f=await new Promise(resolve=>b.on('frame',f=>{
    if(f.players.length===2 && f.players.every(p=>p.ack===1))resolve(f)
  }))
  assert.deepEqual(f.players.find(p=>p.id===a.id).state,{x:41,team:'red',jump:false})
  assert.deepEqual(f.players.find(p=>p.id===b.id).state,{x:42})
})

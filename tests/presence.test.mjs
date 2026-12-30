import test from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {startPresence} from '../tools/presence.mjs'
import {connectPresence} from '../web/presence.js'
import {Wire} from '../web/wire.js'
import {WebSocket} from 'ws'
import {once} from 'node:events'

async function until(fn){
  const end=performance.now()+3500
  while(!fn()){ if(performance.now()>end)throw Error('Presence update timed out'); await delay(10) }
}
async function start(t){
  const app=await startPresence({port:0})
  const url=app.url.replace('http:','ws:')+'/wire'
  const clients=[]
  t.after(async()=>{for(const c of clients)c.close();await app.close()})
  return {app,url,async join(room){
    const c=await connectPresence({url,room})
    clients.push(c)
    return c
  }}
}

test('presence clients exchange only validated peer state and resume after a real cut',async t=>{
  const {join,app}=await start(t)
  const a=await join(),b=await join(a.room),other=await join()
  let peers,foreign
  a.onPeers(p=>peers=p)
  other.onPeers(p=>foreign=p)
  const state={x:3.2,y:0,z:-7,yaw:81}
  assert.equal(b.publish(state),true)
  await until(()=>peers?.length===1 && foreign)
  assert.deepEqual(peers[0].state,state)
  assert.deepEqual(foreign,[])
  assert.throws(()=>a.publish({...state,yaw:NaN}),RangeError)
  const member=app.hub.rooms.get(a.room).members.get(b.id)
  member.ws.terminate()
  await until(()=>peers.length===0)
  await until(()=>peers.length===1 && b.status==='online')
  assert.equal(peers[0].id,b.id)
  assert.ok(b.publish({...state,x:22}))
  await until(()=>peers[0].state.x===22 && peers[0].ack===2)
})
test('presence rejects arbitrary state, remote web origins and unrelated files',async t=>{
  const {app,url,join}=await start(t)
  await assert.rejects(startPresence({origin:'https://example.org'}),/local/)
  const denied=new WebSocket(url,{origin:'https://example.org'})
  const [error]=await once(denied,'error')
  assert.match(error.message,/403/)
  assert.equal((await fetch(app.url+'/game.mjs')).status,404)
  const a=await join()
  const b=new Wire({room:a.room,url})
  t.after(()=>b.close())
  b.connect()
  await until(()=>b.status==='online')
  let peers
  a.onPeers(p=>peers=p)
  b.sync({x:0,y:0,z:0,yaw:0,inventory:1})
  await until(()=>app.hub.stats().malformed>0 && peers)
  assert.deepEqual(peers,[])
})

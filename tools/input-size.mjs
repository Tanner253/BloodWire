// Measure actual WebSocket message bodies at the receiver, not string estimates.
// A minute of 60 Hz controls is sent in a burst to a loopback sink. This checks
// bytes and round trips of the data, not wall-clock speed or full wire traffic.
import {WebSocketServer} from 'ws'
import {once} from 'node:events'
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {makeCore} from '../web/core.js'
import {Wire} from '../web/wire.js'

const core=makeCore(await readFile(new URL('../web/wirecore.wasm',import.meta.url)))
const count=3600
const directions=[[0,0],[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1],[0,-1],[1,-1]]
const controls=Array.from({length:count},(_,i)=>{
  const [x,y]=directions[Math.floor(i/20)%directions.length]
  return {seq:i+1,x,y,buttons:i%60<3?1:0}
})
async function measure(binary){
  const server=new WebSocketServer({host:'127.0.0.1',port:0,perMessageDeflate:false})
  let timer,client
  try {
    await once(server,'listening')
    const url='ws://127.0.0.1:'+server.address().port+'/wire'
    client=new Wire({url,autoReconnect:false,core:binary?core:undefined})
    const total=await new Promise((ok,fail)=>{
      timer=setTimeout(()=>fail(Error('Input comparison timed out')),10000)
      server.on('connection',socket=>socket.on('error',fail).on('message',(buf,bin)=>{
        try {
          if (!bin && JSON.parse(buf).type==='join'){
            socket.send(JSON.stringify({type:'welcome',id:'p1',room:'TEST',token:'fixture',seq:0}))
            return
          }
          if (!bin && JSON.parse(buf).type==='ping')return
          assert.equal(bin,binary)
          const decoded=bin?core.unpack(buf):JSON.parse(buf)
          if(!bin){assert.equal(decoded.type,'input');delete decoded.type}
          assert.deepEqual(decoded,controls[received])
          size+=buf.length
          if(++received===count)ok(size)
        }catch(e){fail(e)}
      }))
      let size=0,received=0
      client.on('welcome',()=>{
        try{
          for(const {seq,x,y,buttons} of controls)assert.equal(client.input(x,y,buttons),seq)
        }catch(e){fail(e)}
      }).connect()
    })
    return total
  }finally{
    clearTimeout(timer)
    client?.close()
    for(const socket of server.clients)socket.terminate()
    server.close()
  }
}
const jsonBytes=await measure(false)
const binaryBytes=await measure(true)
assert.equal(binaryBytes,12*count)
console.log(JSON.stringify({inputs:count,jsonBytes,binaryBytes,percentSmaller:+((1-binaryBytes/jsonBytes)*100).toFixed(2),
  scope:'uncompressed input message bodies only',decodedIdentically:true},null,2))

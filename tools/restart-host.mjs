// One isolated test host, supervised by restart-check. No remote control
// endpoint. Only the parent process can terminate or replace this server.
import {createServer} from 'node:http'
import {once} from 'node:events'
import {timingSafeEqual} from 'node:crypto'
import {attachGame} from '../game.mjs'
import game from '../template/game.mjs'

const [build,port,directory,network]=process.argv.slice(2)
const secret=process.env.BLOODWIRE_TEST_KEY
if(!process.send || !/^[a-f0-9]{64}$/.test(secret) || !['A','B'].includes(build))
  throw Error('Start this fixture via restart-check.mjs')
const server=createServer((_,res)=>{res.writeHead(404);res.end()})
server.maxConnections=12
const hub=attachGame(server,{
  ...game,
  // The two compatible builds identify themselves to the clients. This
  // marker changes on the first simulated tick after a real replacement.
  tick(ctx){game.tick(ctx);ctx.world.build=build}
},{
  maxClients:6,maxRooms:1,joinTimeoutMs:3500,
  authorize:({auth})=>typeof auth==='string' && /^[a-f0-9]{64}$/.test(auth) &&
    timingSafeEqual(Buffer.from(secret),Buffer.from(auth)),
  recovery:{directory,gameVersion:'spark-v1',key:process.env.BLOODWIRE_RECOVERY_KEY},
})
async function stop(){
  clearInterval(watch)
  await hub.close()
  server.close(()=>process.disconnect())
}
process.once('SIGTERM',stop)
process.once('message',msg=>{if(msg==='stop')stop()})
process.once('disconnect',()=>process.exit(0))
server.listen(Number(port),network==='edge'?'0.0.0.0':'127.0.0.1')
await once(server,'listening')
const stats=hub.stats()
process.send({ready:server.address().port,restoredRooms:stats.restoredRooms,restoredSeats:stats.restoredSeats})
const watch=setInterval(()=>{
  for(const r of hub.rooms.values()){
    const state=r.game.snapshot(r.members)
    if(state.players.length!==2 || !state.players.every(p=>p.connected && p.score===1 && p.ack>0))continue
    if(build==='B' && !state.players.every(p=>Math.abs(p.y-240)>30))continue
    clearInterval(watch)
    process.send({milestone:build})
  }
},60)

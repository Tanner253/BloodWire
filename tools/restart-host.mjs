// One isolated test host, supervised by restart-check. No remote control
// endpoint. Only the parent process can terminate or replace this server.
import {createServer} from 'node:http'
import {once} from 'node:events'
import {timingSafeEqual} from 'node:crypto'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {attachGame} from '../game.mjs'
import game from '../template/game.mjs'

const [build,port,directory,network,folder]=process.argv.slice(2)
const secret=process.env.BLOODWIRE_TEST_KEY
if(!process.send || !/^[a-f0-9]{64}$/.test(secret) || !['A','B'].includes(build))
  throw Error('Start this fixture via restart-check.mjs')
const project = network==='project'
function report(error,exit) {
  const fault = String(error?.message || 'Game host failed').split(/[\r\n]/)[0]
    .replaceAll(secret,'[redacted]').replaceAll(process.env.BLOODWIRE_RECOVERY_KEY,'[redacted]').slice(0,400)
  if (process.connected) process.send({fault},exit)
}
process.once('disconnect',()=>process.exit(0))
if (project) process.once('uncaughtException',error=>report(error,()=>process.exit(1)))
const server=createServer((_,res)=>{res.writeHead(404);res.end()})
server.maxConnections=12
const rules = project ? (await import(pathToFileURL(resolve(folder,'game.mjs')))).default : {
  ...game,
  // The two compatible builds identify themselves to the clients. This
  // marker changes on the first simulated tick after a real replacement.
  tick(ctx){game.tick(ctx);ctx.world.build=build}
}
const hub=attachGame(server,rules,{
  maxClients:6,maxRooms:1,joinTimeoutMs:3500,
  onFault:project ? error=>report(error) : undefined,
  authorize:({auth})=>typeof auth==='string' && /^[a-f0-9]{64}$/.test(auth) &&
    timingSafeEqual(Buffer.from(secret),Buffer.from(auth)),
  recovery:{directory,gameVersion:project?'project-test-v1':'spark-v1',key:process.env.BLOODWIRE_RECOVERY_KEY},
})
let watch
async function stop(){
  clearInterval(watch)
  await hub.close()
  server.close(()=>process.disconnect())
}
process.once('SIGTERM',stop)
process.once('message',msg=>{if(msg==='stop')stop()})
server.listen(Number(port),network==='edge'?'0.0.0.0':'127.0.0.1')
await once(server,'listening')
const stats=hub.stats()
process.send({ready:server.address().port,restoredRooms:stats.restoredRooms,restoredSeats:stats.restoredSeats})
if (!project) watch=setInterval(()=>{
  for(const r of hub.rooms.values()){
    const state=r.game.snapshot(r.members)
    if(state.players.length!==2 || !state.players.every(p=>p.connected && p.score===1 && p.ack>0))continue
    if(build==='B' && !state.players.every(p=>Math.abs(p.y-240)>30))continue
    clearInterval(watch)
    process.send({milestone:build})
  }
},60)

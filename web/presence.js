import { Wire } from './wire.js'

// Coordinates use metres, +Y up, +Z forward, yaw clockwise in degrees.
export function connectPresence({url='ws://127.0.0.1:8792/wire',room='',name='Web',auth}={}) {
  return new Promise((ok,fail)=>{
    const wire=new Wire({url,room,name,auth})
    const timer=setTimeout(()=>stop('Cannot reach the presence relay'),7500)
    const listeners=new Set()
    let last=0
    function stop(message) {
      clearTimeout(timer)
      wire.close()
      fail(Error(message))
    }
    const client={
      get id(){return wire.id},
      get room(){return wire.room},
      get status(){return wire.status},
      publish({x,y,z,yaw=0}) {
        if (![x,y,z,yaw].every(n=>Number.isFinite(n)&&Math.abs(n)<=1e7))
          throw RangeError('Use finite coordinates and yaw within ±10000000')
        const now=performance.now()
        if(now-last<1000/30 && last) return false
        const sent=wire.sync({x,y,z,yaw})
        if(sent) last=now
        return !!sent
      },
      onPeers(handler){listeners.add(handler);return ()=>listeners.delete(handler)},
      close(){listeners.clear();wire.close()}
    }
    wire.on('status',status=>{
      if(status!=='online')for(const handler of listeners)handler([])
    }).on('error',e=>stop(e.message)).on('welcome',e=>{
      if (!e.presence) return stop('Use the BloodWire presence relay')
      clearTimeout(timer)
      ok(client)
    }).on('frame',frame=>{
      const peers=frame.players.filter(p=>p.id!==wire.id && p.connected && p.ack>0)
      for(const handler of listeners)handler(peers)
    }).connect()
  })
}

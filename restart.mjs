// A checkpoint is a private server image, never a client-supplied snapshot.
// Open exactly one store per hub. Transport buffers and held inputs are transient.
import {openRecoveryStore} from './recovery-store.mjs'

function requireState(ok){
  if(!ok)throw Error('Incompatible BloodWire checkpoint. Check game version, capacity and admission mode.')
}
const natural=n=>Number.isSafeInteger(n) && n>=0

export function openRestart(config,{rooms,createRoom,permits,ticketGate,capacity,maxRooms,maxClients}){
  const {rejoinMs=30000}=config
  if(!Number.isInteger(rejoinMs) || rejoinMs<1000 || rejoinMs>120000)
    throw RangeError('rejoinMs must be 1000 to 120000 milliseconds')
  if(ticketGate && !['checkpoint','restoreSpent','restore'].every(key=>typeof ticketGate[key]==='function'))
    throw Error('Recovery needs a restorable ticket gate.')
  const store=openRecoveryStore(config)
  const stats={checkpoints:0,checkpointMaxMs:0,restoredRooms:0,restoredSeats:0,recoveryFailed:0}
  function save(){
    const start=performance.now(),wall=Date.now()
    const data={format:1,capacity,tickets:ticketGate?.checkpoint() ?? null,rooms:[]}
    for(const r of rooms.values()){
      const members=[]
      for(const m of r.members.values()){
        // Hosts before 0.7 must refuse a checkpoint carrying receipts.
        // Otherwise a downgrade could discard deduplication history.
        if(m.receipt) data.format=2
        members.push({id:m.id,index:m.index,name:m.name,token:m.token,seq:m.seq,
          ...(m.receipt ? {receipt:m.receipt} : {}),
          until:m.ws ? null : wall+Math.max(0,Math.ceil(m.expires-start)),
          waiting:!!m.ws || !!m.waiting,
          permit:ticketGate ? permits.get(m).checkpoint() : null})
      }
      if(members.length)data.rooms.push({id:r.id,tick:r.tick,epoch:r.epoch,serial:r.serial,
        owner:r.owner,members,state:r.game.checkpoint(r.members)})
    }
    store.save(data.rooms.length || ticketGate ? data : null)
    stats.checkpoints++
    stats.checkpointMaxMs=Math.max(stats.checkpointMaxMs,Math.ceil(performance.now()-start))
  }
  function restore(image){
    const {data}=image
    requireState((data?.format===1 || data?.format===2) && data.capacity===capacity && !!data.tickets===!!ticketGate &&
      Array.isArray(data.rooms) && data.rooms.length<=maxRooms)
    if(ticketGate)ticketGate.restoreSpent(data.tickets)
    const now=performance.now(),wall=Date.now()
    const tokens=new Set()
    for(const row of data.rooms){
      requireState(row && /^[A-HJ-NP-Z2-9]{7}$/.test(row.id) && !rooms.has(row.id) &&
        natural(row.tick) && natural(row.epoch) && natural(row.serial) &&
        Array.isArray(row.members) && row.members.length>0 && row.members.length<=capacity)
      const r=createRoom(row.id)
      Object.assign(r,{tick:row.tick,epoch:row.epoch,serial:row.serial,owner:row.owner})
      const slots=new Set()
      for(const m of row.members){
        requireState(m && /^p[1-9]\d*$/.test(m.id) && +m.id.slice(1)<=row.serial && !r.members.has(m.id) &&
          natural(m.index) && m.index<capacity && !slots.has(m.index) && typeof m.name==='string' &&
          /^[a-f0-9]{48}$/.test(m.token) && !tokens.has(m.token) && natural(m.seq) && m.seq<=0xffffffff &&
          typeof m.waiting==='boolean' && (m.until===null || natural(m.until)))
        slots.add(m.index)
        tokens.add(m.token)
        // Existing disconnected reservations never gain another grace period.
        const expires=now+(m.until===null ? rejoinMs : Math.max(0,Math.min(120000,m.until-wall)))
        const member={id:m.id,index:m.index,name:m.name,seq:m.seq,token:m.token,
          bot:false,x:0,y:0,buttons:0,ws:null,applied:r.tick,expires,queue:[],lastFrame:-1,waiting:m.waiting}
        if(Object.hasOwn(m,'receipt')){
          const receipt=m.receipt
          requireState(data.format===2 && r.game.supportsSubmit && receipt &&
            natural(receipt.seq) && receipt.seq>0 && receipt.seq<=0xffffffff &&
            natural(receipt.tick) && receipt.tick<=row.tick &&
            ['processed','rejected'].includes(receipt.status) &&
            typeof receipt.key==='string' && /^[a-f0-9]{32}$/.test(receipt.key) &&
            typeof receipt.fingerprint==='string' && /^[a-f0-9]{64}$/.test(receipt.fingerprint))
          member.receipt=receipt
        }
        if(ticketGate)permits.set(member,ticketGate.restore(m.permit))
        r.members.set(m.id,member)
        stats.restoredSeats++
      }
      requireState(r.owner===null || r.members.has(r.owner))
      r.game.restore(row.state,r.members)
      stats.restoredRooms++
    }
    requireState(stats.restoredSeats<=maxRooms*capacity)
    const waiters=[...rooms.values()].flatMap(r=>[...r.members.values()]).filter(m=>m.waiting)
    requireState(waiters.length<=maxClients)
  }
  try{
    const image=store.load()
    if(image)restore(image)
  }catch(err){
    store.close()
    throw err
  }
  return {save,stats,close:()=>store.close()}
}

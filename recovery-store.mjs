import {createCipheriv,createDecipheriv,hkdfSync,randomBytes} from 'node:crypto'
import {closeSync,constants,fstatSync,fsyncSync,lstatSync,mkdirSync,openSync,readSync,
  realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {join,resolve} from 'node:path'

// v1 = magic | 96-bit nonce | 128-bit GCM tag | encrypted UTF-8 JSON.
// Even the timestamp and game version are inside the authenticated envelope.
const magic = Buffer.from('BWCP\x01','ascii')
const nonceEnd = magic.length+12
const header = nonceEnd+16
const limit = 16*1024*1024
const require = createRequire(import.meta.url)

function privatePath(path, directory = false) {
  const info = lstatSync(path,{throwIfNoEntry:false})
  if (!info && !directory) return null
  if (!info || (directory ? !info.isDirectory() : !info.isFile() || info.nlink!==1))
    throw Error('Recovery requires a dedicated directory with ordinary files and no links.')
  // On Windows the operator controls the directory ACL. Node mode bits do
  // not describe the effective permissions there.
  if (process.platform!=='win32' && ((info.mode & 0o077) || info.uid!==process.getuid()))
    throw Error('Use an owner-only recovery directory (0700) and files (0600).')
  return info
}

function checkLocation(path) {
  if (path.split(/[\\/]/).some(part=>part.toLowerCase().replace(/[. ]+$/,'')==='public'))
    throw Error('Keep the recovery directory outside public assets.')
}

function prepare(directory) {
  if (typeof directory!=='string' || !directory.trim()) throw Error('Choose a private recovery directory.')
  const path = resolve(directory)
  checkLocation(path)
  // Resolve existing ancestors before creating a directory through a symlink.
  let ancestor = path
  while (!lstatSync(ancestor,{throwIfNoEntry:false})) {
    const parent = resolve(ancestor,'..')
    if (parent===ancestor) throw Error('Cannot locate the recovery directory.')
    ancestor = parent
  }
  checkLocation(realpathSync(ancestor))
  mkdirSync(path,{recursive:true,mode:0o700})
  privatePath(path,true)
  const actual = realpathSync(path)
  checkLocation(actual)
  return actual
}

function lock(path) {
  // No data goes into SQLite. BEGIN IMMEDIATE holds a kernel-managed writer
  // lock. Keep the lock file across restarts, including after a hard kill.
  const {DatabaseSync} = require('node:sqlite')
  if (!privatePath(path)) {
    try { closeSync(openSync(path,'wx',0o600)) }
    catch (err) { if (err.code!=='EEXIST') throw err }
  }
  const identity = privatePath(path)
  let db
  try {
    db = new DatabaseSync(path)
    db.exec('PRAGMA busy_timeout = 0; PRAGMA journal_mode = MEMORY; BEGIN IMMEDIATE;')
  } catch (err) {
    db?.close()
    if (err.errcode===5 || err.errcode===6)
      throw Error('Another process already holds the recovery writer lock.')
    throw Error('Cannot acquire the recovery lock. Use a private directory on a local filesystem.')
  }
  return {
    check() {
      const file = privatePath(path)
      if (!file || file.dev!==identity.dev || file.ino!==identity.ino)
        throw Error('The recovery lock file changed. Stop the host and check the directory.')
    },
    close() { db.close() },
  }
}

function syncDirectory(directory) {
  // Windows has no Node directory fsync. Flush the file before rename on
  // both platforms, and also persist the directory entry where supported.
  if (process.platform==='win32') return
  const fd = openSync(directory,'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

function readCheckpoint(file) {
  const expected = privatePath(file)
  if (!expected) return null
  const fd = openSync(file,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const {dev,ino,size} = fstatSync(fd)
    // Windows lstat can omit the device ID while fstat supplies one.
    if ((expected.dev && dev!==expected.dev) || ino!==expected.ino || size<=header || size>limit+header)
      throw Error('Invalid recovery checkpoint size or file identity.')
    const bytes = Buffer.alloc(size)
    for (let offset=0;offset<size;) {
      const n = readSync(fd,bytes,offset,size-offset,null)
      if (!n) throw Error('Truncated recovery checkpoint.')
      offset += n
    }
    if (fstatSync(fd).size!==size) throw Error('Recovery checkpoint changed while reading.')
    return bytes
  } finally { closeSync(fd) }
}

function decode(bytes,key) {
  try {
    if (!bytes.subarray(0,magic.length).equals(magic)) throw Error()
    const decipher = createDecipheriv('aes-256-gcm',key,bytes.subarray(magic.length,nonceEnd),{authTagLength:16})
    decipher.setAAD(magic)
    decipher.setAuthTag(bytes.subarray(nonceEnd,header))
    const json = Buffer.concat([decipher.update(bytes.subarray(header)),decipher.final()])
    const record = JSON.parse(json.toString('utf8'))
    if (!Number.isSafeInteger(record?.savedAt) || record.savedAt<=0 ||
        typeof record.gameVersion!=='string' || record.data==null) throw Error()
    return record
  } catch { throw Error('Corrupt recovery checkpoint or wrong recovery key. Authentication failed.') }
}

function encode(record,key) {
  let json, minimum = 0
  try {
    json = JSON.stringify(record,function(name,value) {
      // Reject implicit conversions (for example Date.toJSON) and stop
      // oversized trees early, before allocating a huge serialized string.
      if (this[name]!==value) throw Error()
      const type = typeof value
      if (value!==null && type==='object') {
        const proto = Object.getPrototypeOf(value)
        if (!Array.isArray(value) && proto!==Object.prototype && proto!==null) throw Error()
      } else if (value!==null && type!=='string' && type!=='boolean' && !Number.isFinite(value)) throw Error()
      minimum += (Array.isArray(this) ? 0 : name.length) + (type==='string' ? value.length+2 : 1)
      if (minimum>limit) throw Error()
      return value
    })
  } catch {
    if (minimum<=limit) throw Error('Recovery data must contain only JSON values and finite numbers.')
  }
  if (minimum>limit || Buffer.byteLength(json)>limit) throw Error('Recovery checkpoint exceeds 16 MiB.')
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm',key,nonce,{authTagLength:16})
  cipher.setAAD(magic)
  const body = cipher.update(json,'utf8')
  const tail = cipher.final()
  return Buffer.concat([magic,nonce,cipher.getAuthTag(),body,tail])
}

export function openRecoveryStore({directory,key,gameVersion,maxAgeMs=120000} = {}) {
  if (typeof key!=='string' || !/^[!-~]{32,256}$/.test(key))
    throw Error('Use a separate random 32–256 character ASCII recovery key without spaces.')
  if (typeof gameVersion!=='string' || !gameVersion.trim() || !gameVersion.isWellFormed() ||
      Buffer.byteLength(gameVersion)>256) throw Error('Set a nonempty gameVersion up to 256 UTF-8 bytes.')
  if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs<1) throw Error('Set maxAgeMs to a positive integer.')
  const dir = prepare(directory)
  const file = join(dir,'bloodwire.checkpoint')
  const pending = join(dir,'.bloodwire.checkpoint.tmp')
  const secret = Buffer.from(hkdfSync('sha256',key,'','BloodWire recovery checkpoint v1',32))
  const owner = lock(join(dir,'bloodwire.lock'))
  let closed = false, validated = false
  function check() {
    if (closed) throw Error('Recovery store is closed.')
    privatePath(dir,true)
    owner.check()
  }
  function load() {
    check()
    validated = false
    const bytes = readCheckpoint(file)
    let result = null
    if (bytes) {
      const {gameVersion:version,savedAt,data} = decode(bytes,secret)
      if (version!==gameVersion) throw Error('Recovery gameVersion mismatch. Use matching game rules.')
      const age = Date.now()-savedAt
      if (age<0) throw Error('Recovery checkpoint is in the future. Check the system clock.')
      if (age<=maxAgeMs) result = {savedAt,data}
      else if (!Array.isArray(data.rooms) || data.rooms.length!==0)
        throw Error('Recovery checkpoint is too old. Review the expired match before restarting.')
    }
    validated = true
    return result
  }
  function save(data) {
    check()
    // A mistaken key or version must not overwrite a previous installation.
    if (!validated) load()
    const existing = privatePath(file)
    // A hard kill before rename can leave only this unpublished staging file.
    const staged = privatePath(pending)
    if (staged) unlinkSync(pending)
    if (data===null) {
      if (existing) unlinkSync(file)
      if (existing || staged) syncDirectory(dir)
      return
    }
    const bytes = encode({gameVersion,savedAt:Date.now(),data},secret)
    const fd = openSync(pending,'wx',0o600)
    try {
      try {
        writeFileSync(fd,bytes)
        fsyncSync(fd)
      } finally { closeSync(fd) }
      renameSync(pending,file)
    } catch (err) {
      try { unlinkSync(pending) } catch {}
      throw err
    }
    syncDirectory(dir)
  }
  function close() {
    if (closed) return
    closed = true
    secret.fill(0)
    owner.close()
  }
  return {load,save,close}
}

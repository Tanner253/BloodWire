import { createHub, sync as synchronous } from './hub.mjs'
import { isProxy } from 'node:util/types'

const dt = 1 / 60
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)

// A JSON round trip silently drops properties, invokes toJSON, flattens
// classes and destroys shared references. Copy only unambiguous data trees.
function copyState(value, seen = new WeakSet(), depth = 0) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' ||
      (Number.isFinite(value) && !Object.is(value,-0))) return value
  if (typeof value !== 'object' || isProxy(value) || depth > 64 || seen.has(value))
    throw new TypeError('Game checkpoint requires a finite JSON tree without shared references')
  seen.add(value)
  const array = Array.isArray(value)
  if (Object.getPrototypeOf(value) !== (array ? Array.prototype : Object.prototype))
    throw new TypeError('Game checkpoint requires plain JSON objects and arrays')
  const keys = Reflect.ownKeys(value)
  if (array && (keys.pop() !== 'length' || keys.length !== value.length))
    throw new TypeError('Game checkpoint requires dense JSON arrays')
  const copy = array ? [] : {}
  for (const key of keys) {
    const prop = Object.getOwnPropertyDescriptor(value,key)
    if (typeof key !== 'string' || !prop.enumerable || !Object.hasOwn(prop,'value') ||
        key === '__proto__' || key === 'prototype' || key === 'constructor' ||
        (array && key !== String(copy.length)))
      throw new TypeError('Game checkpoint contains an unsupported JSON property')
    copy[key] = copyState(prop.value,seen,depth+1)
  }
  return copy
}

// All hooks are synchronous. Only game data and public identity fields cross
// this boundary. A fresh world and fresh player objects belong to each room.
export function attachGame(server, definition, options = {}) {
  if (typeof definition?.move !== 'function') throw new TypeError('Provide move(player, input, dt)')
  const { inputTimeoutTicks = 30, record, capacity = definition.capacity ?? 8, ...hubOptions } = options
  if (record !== undefined && typeof record !== 'function') throw new TypeError('Expected a record wrapper')
  if (record && hubOptions.recovery) throw new TypeError('Cannot combine record and recovery')
  if (!Number.isInteger(inputTimeoutTicks) || inputTimeoutTicks < 1 || inputTimeoutTicks > 600)
    throw new RangeError('inputTimeoutTicks must be between 1 and 600')

  return createHub(server, {
    allowTools: false, ...hubOptions, capacity, allowBots: false, bots: 0,
    game({core, emit, room, restoring}) {
      // A recorder wraps public game hooks per room. The transport, session
      // credentials, admission requests and neighboring rooms stay private.
      const rules = record ? synchronous(record(definition,room)) : definition
      if (typeof rules?.move !== 'function') throw new TypeError('Invalid game wrapper')
      const states = new Map()
      const seeds = new Map()
      let world = restoring ? undefined : synchronous(rules.world?.(room)) ?? {}
      function spawn(info) {
        const {id, name} = info
        states.set(id, {...synchronous(rules.spawn?.({...info})), id, name, connected:true, ack:0})
      }
      const identity = (id,m) => ({id, name:m.name, connected:!!m.ws, ack:m.seq})
      function players(members) {
        for (const [id, m] of members) {
          Object.assign(states.get(id), identity(id,m))
        }
        return [...states.values()]
      }
      function context(tick, members) {
        return {world, players:players(members), tick, dt, room, emit}
      }
      return {
        supportsSubmit: typeof definition.action === 'function' && typeof rules.action === 'function',
        join(info) {
          spawn(info)
          seeds.set(info.id, info)
        },
        leave(id) {
          const p = states.get(id)
          states.delete(id)
          seeds.delete(id)
          synchronous(rules.leave?.(p, world))
        },
        validateAction(name, data) {
          return !rules.validateAction || rules.validateAction(name, data)
        },
        action(id, name, data, tick, members) {
          synchronous(rules.action?.({...context(tick, members), player:states.get(id)}, name, data))
        },
        step(tick, members) {
          const ctx = context(tick, members)
          for (const p of ctx.players) {
            const m = members.get(p.id)
            if (!m.ws) continue
            const input = core.active(tick - m.applied, inputTimeoutTicks)
              ? {x:m.x, y:m.y, buttons:m.buttons} : {x:0, y:0, buttons:0}
            synchronous(rules.move(p, input, dt))
          }
          synchronous(rules.tick?.(ctx))
        },
        snapshot(members) {
          return {players:players(members), world}
        },
        checkpoint(members) {
          if (!object(world) || !(members instanceof Map) || states.size !== members.size)
            throw new TypeError('Invalid game checkpoint world or roster')
          const saved = copyState({world, players:[...states.values()]})
          let index = 0
          for (const id of states.keys()) {
            const m = members.get(id)
            if (!m || m.id !== id) throw new TypeError('Invalid game checkpoint roster')
            Object.assign(saved.players[index++], identity(id,m))
          }
          return saved
        },
        restore(data, members) {
          if (states.size || seeds.size) throw new Error('Restore requires an empty game')
          const saved = copyState(data)
          if (!object(saved) || Object.keys(saved).length !== 2 || !object(saved.world) ||
              !Array.isArray(saved.players) || !(members instanceof Map) || saved.players.length !== members.size)
            throw new TypeError('Invalid game checkpoint shape or roster size')
          // Validate every seat before installing any state. No game hooks run
          // here. Only public spawn metadata survives for subsequent resets.
          const roster = new Map(), slots = new Set()
          for (const p of saved.players) {
            const m = object(p) && members.get(p.id)
            if (!m || typeof p.id !== 'string' || !p.id || m.id !== p.id || roster.has(p.id) ||
                typeof p.name !== 'string' || !p.name || p.name !== m.name || typeof p.connected !== 'boolean' ||
                !Number.isInteger(m.seq) || m.seq < 0 || m.seq > 0xffffffff || p.ack !== m.seq ||
                !Number.isInteger(m.index) || m.index < 0 || m.index >= capacity ||
                slots.has(m.index) || m.bot !== false || m.ws !== null)
              throw new TypeError('Invalid game checkpoint roster')
            slots.add(m.index)
            roster.set(p.id, {id:p.id,name:m.name,index:m.index,bot:false})
            p.connected = false
            p.ack = m.seq
          }
          world = saved.world
          for (const p of saved.players) {
            states.set(p.id,p)
            seeds.set(p.id,roster.get(p.id))
          }
        },
        reset() {
          world = synchronous(rules.world?.(room)) ?? {}
          for (const info of seeds.values()) spawn(info)
        }
      }
    }
  })
}

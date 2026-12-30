import { createHub, sync as synchronous } from './hub.mjs'

const dt = 1 / 60

// All hooks are synchronous. Only game data and public identity fields cross
// this boundary. A fresh world and fresh player objects belong to each room.
export function attachGame(server, definition, options = {}) {
  if (typeof definition?.move !== 'function') throw new TypeError('Provide move(player, input, dt)')
  const { inputTimeoutTicks = 30, record, ...hubOptions } = options
  if (record !== undefined && typeof record !== 'function') throw new TypeError('Expected a record wrapper')
  if (!Number.isInteger(inputTimeoutTicks) || inputTimeoutTicks < 1 || inputTimeoutTicks > 600)
    throw new RangeError('inputTimeoutTicks must be between 1 and 600')

  return createHub(server, {
    capacity: definition.capacity ?? 8, allowTools: false, ...hubOptions, allowBots: false, bots: 0,
    game({core, emit, room}) {
      // A recorder wraps public game hooks per room. The transport, session
      // credentials, admission requests and neighboring rooms stay private.
      const rules = record ? synchronous(record(definition,room)) : definition
      if (typeof rules?.move !== 'function') throw new TypeError('Invalid game wrapper')
      const states = new Map()
      const seeds = new Map()
      let world = synchronous(rules.world?.(room)) ?? {}
      function spawn(info) {
        const {id, name} = info
        states.set(id, {...synchronous(rules.spawn?.({...info})), id, name, connected:true, ack:0})
      }
      function players(members) {
        for (const [id, m] of members) {
          Object.assign(states.get(id), {id, name:m.name, connected:!!m.ws, ack:m.seq})
        }
        return [...states.values()]
      }
      function context(tick, members) {
        return {world, players:players(members), tick, dt, room, emit}
      }
      return {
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
        reset() {
          world = synchronous(rules.world?.(room)) ?? {}
          for (const info of seeds.values()) spawn(info)
        }
      }
    }
  })
}

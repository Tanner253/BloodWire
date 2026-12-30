import { openSync, writeSync, closeSync } from 'node:fs'
import { header, inspect, check, synchronous, maxBytes, maxRows, maxRow } from './format.mjs'

function member(p) {
  return { id:p.id, name:p.name, connected:p.connected, ack:p.ack }
}

// Recording is deliberately outside the wire protocol. One wrapper per room
// observes exactly the inputs accepted by the authoritative simulation.
export function createRecorder(path, { onError = error => console.error(error.message) } = {}) {
  const fd = openSync(path, 'wx', 0o600)
  let bytes = 0, count = 0, closed = false, failure = null

  function write(row) {
    inspect(row)
    const buffer = Buffer.from(JSON.stringify(row) + '\n')
    check(buffer.length <= maxRow, 'Replay row exceeds 512 KiB')
    check(bytes + buffer.length <= maxBytes, 'Replay exceeds 64 MiB')
    for (let offset = 0; offset < buffer.length;) {
      const n = writeSync(fd,buffer,offset,buffer.length-offset)
      check(n > 0, 'Could not write replay data')
      offset += n
    }
    bytes += buffer.length
  }

  try { write(header) } catch (error) { closeSync(fd); throw error }

  // Never stop the live room for a recording failure. A failed file has no
  // completion marker, so it can never pass as a fully checked run.
  function abort(error) {
    if (closed) return
    closed = true
    failure = new Error('Recording stopped · ' + error.message)
    closeSync(fd)
    onError(failure)
  }

  function close() {
    if (closed) return
    try { write({ end:count }) } catch (error) { abort(error); return }
    closed = true
    closeSync(fd)
  }

  function record(game, room) {
    let tick = 0
    const inputs = new Map()
    function call(hook, ...args) {
      try { return synchronous(game[hook]?.(...args)) }
      catch (error) {
        abort(new Error('Game hook failed: ' + hook + ' in ' + room))
        throw error
      }
    }
    function append(hook, data, expected) {
      if (closed) return
      try {
        check(count < maxRows, 'Replay exceeds 250000 records')
        write({room, tick, hook, ...data, expected})
        count++
      } catch (error) { abort(error) }
    }
    function copy(value) {
      if (closed) return
      try {
        inspect(value)
        return JSON.parse(JSON.stringify(value))
      } catch (error) { abort(error) }
    }

    function simulate(ctx, action) {
      const { players, world } = ctx
      const events = []
      function emit(name, data, to) {
        const result = ctx.emit(name,data,to)
        if (events.length >= 256) abort(new Error('Too many events in one simulation hook'))
        if (!closed) events.push(copy({name, data, ...(to === undefined ? {} : {to})}))
        return result
      }
      const members = players.map(p => inputs.get(p.id) || member(p))
      inputs.clear()

      if (action) {
        const { name, data } = action
        const args = { members, id:ctx.player.id, name, data:copy(data) }
        call('action',{...ctx,emit},name,data)
        append('action', args, {players, world, events})
      } else {
        // A tick can also change a player's position. Keep an intermediate
        // result only when it differs so a movement regression is localized.
        const moved = copy(players)
        call('tick',{...ctx,emit})
        if (closed) return
        try {
          for (let i=0;i<members.length;i++) {
            if (members[i].input && JSON.stringify(moved[i]) !== JSON.stringify(players[i]))
              members[i].moved = moved[i]
          }
        } catch { abort(new Error('Player state must be JSON serializable')) }
        append('tick', {members}, {players, world, events})
      }
    }

    return {
      world(code) {
        const world = call('world',code) ?? {}
        inputs.clear()
        append('world', {}, {world})
        return world
      },
      spawn(info) {
        const { id, name, index, bot } = info
        const player = call('spawn',info) ?? {}
        append('spawn', {info:{id,name,index,bot}}, {player})
        return player
      },
      leave(player, world) {
        const identity = member(player)
        call('leave',player,world)
        append('leave', {member:identity}, {player,world})
      },
      move(player, input, dt) {
        if (!closed) {
          const {x,y,buttons} = input
          inputs.set(player.id,{...member(player),input:{x,y,buttons}})
        }
        call('move',player,input,dt)
      },
      action(ctx, name, data) {
        if (closed) return game.action?.(ctx,name,data)
        simulate(ctx,{name,data})
      },
      tick(ctx) {
        if (closed) return game.tick?.(ctx)
        tick = ctx.tick
        simulate(ctx)
      }
    }
  }

  return { record, close, get error() { return failure } }
}

import { move, width, height, cooldown } from './public/move.js'

// Only the server can place sparks, award points and start another round.
function world() {
  const spots = [[243,240], [162,106], [379,147], [553,78], [720,240],
    [819,119], [817,373], [550,335], [347,407], [143,356]]
  return { goal:12, winner:'', seed:1729, pickups:spots.map(([x,y]) => ({x,y})) }
}

function spawn({index}) {
  const [x,y,dx] = [[118,240,1],[842,240,-1],[480,85,0],[480,395,0]][index]
  return { x,y,dx,dy:index === 2 ? 1 : index === 3 ? -1 : 0, slot:index,
    color:['#37e4e7','#ff667d','#b493ff','#a2ec65'][index],
    boost:0, cooldown:0, score:0, frozen:false }
}

// Keep the random sequence in room state so a replay gets the same sparks.
function random(state) {
  state.seed = (Math.imul(state.seed, 1664525) + 1013904223) >>> 0
  return state.seed / 4294967296
}

function relocate(spark, players, state) {
  const others = [...players, ...state.pickups]
  for (let attempt = 0; attempt < 40; attempt++) {
    const x = Math.round(60 + random(state) * (width - 120))
    const y = Math.round(60 + random(state) * (height - 120))
    if (others.every(p => Math.hypot(x-p.x, y-p.y) > 85)) {
      Object.assign(spark, {x,y})
      return
    }
  }
}

export function makeRules(pointsPerSpark = 1) {
  return {
    capacity:4, move, world, spawn,

    action({player, players, world:state}, name) {
      if (name === 'dash' && !state.winner && player.cooldown === 0) {
        player.boost = 0.18
        player.cooldown = cooldown
      }
      if (name === 'again' && state.winner) {
        Object.assign(state, world())
        for (const p of players) Object.assign(p, spawn({index:p.slot}))
      }
    },

    tick({world:state, players, emit}) {
      if (state.winner) return
      for (const p of players) {
        if (!p.connected) continue
        for (const spark of state.pickups) {
          if (Math.hypot(p.x-spark.x, p.y-spark.y) > 30) continue
          p.score += pointsPerSpark
          emit('spark', {x:spark.x, y:spark.y, color:p.color})
          relocate(spark, players, state)
          if (p.score >= state.goal) {
            state.winner = p.name
            for (const pilot of players) pilot.frozen = true
            return
          }
        }
      }
    }
  }
}

export default makeRules()

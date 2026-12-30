import rules from '../game.mjs'

// Deliberate regression. Disconnecting is not the same as leaving the game.
export default {
  ...rules,
  tick({ players }) {
    for (const p of players) {
      if (!p.connected) p.coins = 0
    }
  }
}

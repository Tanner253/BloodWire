// One coin in the world. Only the server can award it.
export default {
  world: () => ({ coin: true }),
  spawn: () => ({ coins: 0, x: 0 }),
  move(player, input, dt) { player.x += input.x * dt },
  action({ player, world }, name) {
    if (name === 'collect' && world.coin) {
      player.coins++
      world.coin = false
    }
  }
}

export default {
  async prepare({ player, until }) {
    player.action('collect')
    await until(p => p.coins === 1)
  },
  keep: ['coins'],
  async after({ player, until }) {
    // Try to claim the very same coin again. Let the server process the action.
    const previous = player.latest.tick
    player.action('collect')
    await until((p, frame) => frame.tick >= previous + 12)
  }
}

// Edit this scenario to exercise the items or abilities your game needs to keep.
export default {
  async prepare({ player, until }) {
    player.action('dash')
    await until(p => p.score === 1)
  },
  keep: ['score']
}

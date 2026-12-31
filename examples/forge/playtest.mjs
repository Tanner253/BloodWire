export default {
  async prepare({player,until}) {
    const receipt = await player.submit('brew', {})
    if (receipt.status !== 'processed') throw Error('Brew was not processed')
    await until(p => p.potions===1 && p.leaves===4 && p.amber===2)
  },
  keep: ['leaves','amber','potions'],
  async after({player,until}) {
    // New input after recovery must still respect the server recipe.
    const receipt = await player.submit('brew', {quantity:99})
    if (receipt.status !== 'rejected') throw Error('Unexpected quantity accepted')
    await until((p,f) => f.tick>=receipt.tick && p.potions===1 && p.leaves===4 && p.amber===2)
  }
}

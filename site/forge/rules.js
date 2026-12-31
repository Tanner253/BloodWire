// The client sends an intention, never a price or quantity. A receipt means
// the hook ran. The next authoritative snapshot reveals whether it granted a brew.
export default {
  spawn: () => ({ leaves:6, amber:3, potions:0 }),
  move() {},
  validateAction(name, data) {
    return (name==='brew' || name==='restock') && data !== null &&
      typeof data==='object' && !Array.isArray(data) && Object.keys(data).length===0
  },
  action({player}, name) {
    if (name==='brew' && player.leaves>=2 && player.amber>=1) {
      player.leaves -= 2
      player.amber--
      player.potions++
    } else if (name==='restock' && player.leaves===0 && player.amber===0) {
      player.leaves = 6
      player.amber = 3
    }
  }
}

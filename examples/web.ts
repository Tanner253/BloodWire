import { connectGame, type Player } from 'bloodwire'
import type { GameDefinition } from 'bloodwire/server'

// A THREE.Mesh satisfies this interface. The application owns the scene and assets.
interface Mesh {
  visible: boolean
  position: { set(x: number, y: number, z: number): unknown }
  removeFromParent(): unknown
}

type Pilot = {
  x: number; y: number; dx: number; dy: number
  color: string; score: number; slot: number
  boost: number; cooldown: number; frozen: boolean
}
type Arena = { goal: number; winner: string; pickups: { x: number; y: number }[] }

/** Pass a factory that creates a mesh, adds it to the scene and returns it.
 * Call update() from your animation loop before rendering the scene.
 * Only pass move if it is the same function used by the game server.
 */
export async function connectArena(
  createMesh: (player: Player<Pilot>, local: boolean) => Mesh,
  room = '',
  move?: GameDefinition<Pilot, Arena>['move'],
) {
  const game = await connectGame<Pilot, Arena>({ room, name: 'Web', ...(move && { move }) })
  const meshes = new Map<string, Mesh>()

  function update(x: number, y: number) {
    game.input(x, y)
    const frame = game.sample()
    if (!frame) return
    const active = new Set<string>()
    for (const player of frame.players) {
      active.add(player.id)
      let mesh = meshes.get(player.id)
      if (!mesh) {
        mesh = createMesh(player, player.id === game.id)
        meshes.set(player.id, mesh)
      }
      // Project the 960 × 480 arena onto a 20 × 10 XZ plane.
      mesh.position.set((player.x - 480) / 48, 0, (player.y - 240) / 48)
      mesh.visible = player.connected
    }
    for (const [id, mesh] of meshes) {
      if (active.has(id)) continue
      mesh.removeFromParent()
      meshes.delete(id)
    }
    return frame.world
  }

  return {
    game, update,
    dash: () => game.action('dash'),
    // Await this receipt before submitting another restart. A processed
    // request still needs a winning round for Spark Rush to reset the arena.
    restartRound: () => game.submit('again', {}, { timeoutMs: 10000 }),
    dispose() {
      game.close()
      for (const mesh of meshes.values()) mesh.removeFromParent()
      meshes.clear()
    },
  }
}

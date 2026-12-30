# Rewind a shot to the tick the player saw

At 60 Hz, a target moving at 300 units per second travels 30 units in six ticks. A shot aimed at the target on tick 100 can appear to miss when the server processes it on tick 106. BloodWire tests the ray against the shooter, targets and cover recorded on tick 100. The live game stays on tick 106.

The server owns positions, hit radii, range, shot policy and scoring. The client supplies a shot sequence, a server tick and an aim direction. Treat the tick as a claim. A bounded window limits how far back the client can aim, and the game must still enforce its firing rules.

## Add a two-player shooting range

This example is a complete server definition for `attachGame` or a game's `game.mjs`. Load the compiled Blood module once. Keep each room's history in a private `WeakMap` so snapshots contain only game data. A fresh world gets a fresh history on reset.

```js
import { readFileSync } from 'node:fs'
import { createRewind } from 'bloodwire/rewind'

const bytes = readFileSync(new URL(import.meta.resolve('bloodwire/wirecore.wasm')))
const module = new WebAssembly.Module(bytes)
const histories = new WeakMap()

export default {
  capacity: 2,
  world() {
    const world = {}
    histories.set(world, createRewind(module, {
      maxRewindTicks: 12, maxBodies: 3, maxDistance: 500,
    }))
    return world
  },
  spawn({index}) {
    return {x: 50 + index * 300, y: 90, radius: 10, score: 0, readyAt: 0}
  },
  move(player, input, dt) {
    player.y = Math.max(10, Math.min(170, player.y + input.y * 120 * dt))
  },
  tick({world, players, tick}) {
    const wall = {id: 'cover', x: 200, y: 30, radius: 24, blocker: true}
    histories.get(world).record(tick, [...players.filter(p => p.connected), wall])
  },
  validateAction(name, data) {
    return name === 'fire' && data !== null && typeof data === 'object'
  },
  action({world, player, players, tick, emit}, name, data) {
    if (name !== 'fire' || !player.connected || tick < player.readyAt) return
    const {seq, tick: seen, dx, dy} = data
    const shot = histories.get(world).shoot({
      shooter: player.id, seq, tick: seen, dx, dy, allowedAgeTicks: 8,
    })
    if (!shot.ok) return
    player.readyAt = tick + 10
    if (shot.kind === 'hit' && players.some(p => p.id === shot.id && p.connected)) {
      player.score++
    }
    emit('shot', shot, player.id)
  },
}
```

Fire from the client using the **server tick of the displayed snapshot**. Track a separate increasing shot ID for this player, preserving it across brief reconnects. For example, fire to the right when the player clicks.

```js
let seq = 0
function fireRight(game, displayedFrame) {
  game.action('fire', {seq: ++seq, tick: displayedFrame.tick, dx: 1, dy: 0})
}
```

The example allows eight ticks of compensation, about 133 ms. A production game can choose a smaller or larger allowance per player from its own latency measurements and display delay. Never pass the client's entire payload to `shoot`. Use the authenticated player ID from the server hook and choose the allowance on the server.

## History and results

`createRewind(source, options)` accepts Wasm bytes, a compiled WebAssembly module or the object returned by `makeCore`. The library has no Node imports. For a browser visualization, load the same module with `createRewind(await (await fetch('./wirecore.wasm')).arrayBuffer())`. Browser results are for presentation only.

| Option | Default | Range |
| --- | --- | --- |
| `maxRewindTicks` | 12 | Integer 0–24. Zero permits only the latest tick. |
| `maxBodies` | 64 | Integer 1–256, including shooters and blockers. |
| `maxDistance` | 1200 | Positive world units, up to 1 billion. |

- `record(tick, bodies)` copies one complete frame. Start at any nonnegative safe integer and increase strictly. Record every simulation tick after movement, including empty frames. Invalid records throw before changing history. A gap stays unavailable.
- A body has a unique string `id` of 1–128 characters, finite `x`, `y`, optional `z` and a positive `radius`. Position magnitudes and radii are bounded by 1 billion. Use `blocker: true` for solid cover. Omitted Z and `dz` default to zero for XY games. Include moving cover in every frame.
- `shoot({shooter, seq, tick, dx, dy, dz?, allowedAgeTicks?})` takes a finite nonzero direction of any length and a positive uint32 shot ID. The optional nonnegative integer policy can only tighten the configured window. The shooter must exist in the chosen frame and remain present through the latest recorded frame. The origin is the shooter's recorded center.
- A fired shot returns `{ok:true, kind, id, tick, ageTicks, origin, point, distance}`. A `hit` or `blocked` result names the first intersected player or blocker. A `miss` has a null ID and ends at maximum range. Both points include X, Y and Z. All three outcomes consume the sequence number.
- A rejected request returns `{ok:false, reason}` without consuming the sequence. Reasons are `invalid` for malformed data, `future`, `stale`, `missing` for absent history, `shooter` for an unavailable shooter or `replay` for a repeated or decreasing shot ID.
- `latestTick` is null before the first frame. `clear()` discards history and sequence marks. Use a new room epoch after a reset so old network requests cannot apply to a new round.

## Geometry and limits

[Blood's ray test](wirecore/rewind.blood) uses circles in XY or spheres in XYZ. It checks at most 256 bodies per shot and returns the nearest positive surface crossing within range. Tangents count. At equal distances cover wins, then record order. Starting inside a target gives the positive exit distance. Starting inside solid cover stops the shot immediately. The shooter is excluded.

History holds at most `maxRewindTicks + 1` frames, at most 6,400 bodies per room. Shot counters stay active while the shooter is present and expire after an absence longer than the history window. Use distinct IDs for distinct lives. Recheck the victim's current identity, team, invulnerability and eligibility before awarding damage. Validate ammunition, cooldowns, allowed aim angles and rate limits separately.

This is integer-tick hitscan. It does not simulate projectiles, interpolate between ticks, test triangle meshes or prove which frame a client rendered. Approximate complex cover with multiple uniquely named spheres or use a game-specific collision system. At very large scales, keep coordinates near the scene origin to preserve floating-point precision.

Run `node --test tests/rewind.test.mjs` in the DevKit for geometry, ring-buffer and live socket checks. `node tools/build.mjs` runs the Blood VM tests and rebuilds Wasm. Add `--test` to run the Blood tests natively.

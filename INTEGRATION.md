# Add multiplayer to a game

BloodWire 0.3.0 is an alpha SDK. The game owns the world, player state and rules. BloodWire runs a 60 Hz simulation, delivers inputs and snapshots, and holds seats during short disconnects. Keep credentials and other private data out of player state, events and the world.

## Install and start

Use Node.js 22.14 or newer. Install the local npm tarball shipped with the DevKit in an ESM project. Adjust the path to the extracted file. This version has no npm registry release.

```sh
npm install ../BloodWire/bloodwire-0.3.0.tgz
npx bloodwire init arena
npx bloodwire dev arena
```

Open [the game](http://127.0.0.1:8791/) and click **Open player 2**. The starter includes a server definition in `arena/game.mjs`, shared movement in `arena/public/move.js` and a browser client in `arena/public/main.js`. From the [repository](https://github.com/Tanner253/BloodWire/tree/main) or DevKit root use `node cli.mjs` in place of `npx bloodwire`. Run `npm ci` first in a fresh source checkout.

## Share a transform first

Run `npx bloodwire presence` and open [the inspector](http://127.0.0.1:8792/). A browser app served from another local origin can use `npx bloodwire presence --origin http://localhost:5173` with its actual origin. The npm export `connectPresence` targets this local relay by default.

```js
import { connectPresence } from 'bloodwire/presence'

const client = await connectPresence({ room: 'ABCD234', name: 'Web' })
client.onPeers(peers => console.log(peers.map(p => [p.id, p.state])))
client.publish({ x: 1, y: 2, z: 3, yaw: 45 })
// Publish again as your player moves. On shutdown call client.close().
```

Replace the example code with the inspector's room. Each update replaces the player's entire pose. Values are metres with +Y up, +Z forward and yaw in degrees toward +X. The relay checks the shape of the data but trusts client positions. Use the server rules below for collisions, scores and rewards.

For private native sessions use `host --presence` with the TLS and join key settings described below. This mode serves no inspector or game assets. Browsers on separate origins cannot connect. To support a browser, serve the site and proxy the WSS endpoint under one exact HTTPS origin, preserving the host and origin headers.

## Integrate your server

Attach the game to your HTTP(S) server. This example creates a loopback WebSocket endpoint only. For the CLI, export the same rules as the default export of `game.mjs` and keep browser assets in `public/`.

```js
import { createServer } from 'node:http'
import { attachGame } from 'bloodwire/server'
import { move } from './public/move.js'

const server = createServer()
const rules = {
  capacity: 4,
  world: () => ({ goal: 3 }),
  spawn: ({ index }) => ({ x: 50 + 80 * index, y: 80, score: 0, cooldown: 0 }),
  move,
  validateAction: name => name === 'dash',
  action({ player, emit }, name) {
    if (name !== 'dash' || player.cooldown > 0) return
    player.x = Math.min(960, player.x + 40)
    player.cooldown = 1
    emit('dashed', { id: player.id })
  }
}
const hub = attachGame(server, rules)
server.listen(8791, '127.0.0.1')
```

Share this movement function in `public/move.js`. The browser can run it multiple times per rendered frame. Keep side effects and scoring in server hooks.

```js
export function move(p, input, dt) {
  p.x = Math.max(0, Math.min(960, p.x + 200 * input.x * dt))
  p.y = Math.max(0, Math.min(480, p.y + 200 * input.y * dt))
  p.cooldown = Math.max(0, p.cooldown - dt)
}
```

## Connect a browser

In a bundled app, import the SDK and shared movement. Under the CLI static server, use `/bloodwire/client.js` and `/move.js` for these imports. Define `drawPlayer` in your renderer.

```js
import { connectGame } from 'bloodwire'
import { move } from './public/move.js'

const room = new URLSearchParams(location.search).get('room') || ''
const game = await connectGame({ name: 'Ari', room, move })
game.on('event', ({ name, data }) => console.log(name, data))

// Use these calls in your own input handlers.
game.input(1, 0)      // held until changed
game.action('dash')   // a single request, checked on the server
// On release call game.input(0, 0). On shutdown call game.close().

function render() {
  const frame = game.sample()
  if (frame) for (const p of frame.players) drawPlayer(p)
  requestAnimationFrame(render)
}
render()
```

The SDK uses `/wire` on the current origin. Supply `url` for a separate server or a non-browser client. Bundlers should preserve the relative URL of `wirecore.wasm` or pass the compiled module or bytes in `wasm`. The package exports `bloodwire/wirecore.wasm`. See [the typed example](examples/web.ts).

## Server hooks and limits

Hooks are synchronous. Store JSON-compatible state in each room’s world and players. BloodWire reserves `id`, `name`, `connected` and `ack`. Check `connected` before granting pickups. Use the stable player ID for identity within a room. A slot can be reused.

| Hook | When to use it |
| --- | --- |
| `world(room)` | Return fresh world state for a new room or reset. |
| `spawn({id, name, index})` | Return a new player's fields. The slot index starts at zero. |
| `move(player, input, dt)` | Mutate each connected player once per tick using `x`, `y` and `buttons`. |
| `tick(ctx)` | Resolve collisions, scoring and world changes after movement. |
| `validateAction(name, data)` | Optional payload check. Only a synchronous `true` forwards the request. |
| `action(ctx, name, data)` | Check gameplay permissions and cooldowns. `ctx.player` identifies the sender. |
| `leave(player, world)` | Release resources on seat expiry, shutdown or room disposal. |

`ctx` contains `room`, `tick`, `dt`, `players`, `world` and `emit(name, data, optionalPlayerId)`. Omitting the ID broadcasts to the room. Events reach active sockets only. Put lasting changes in snapshots. A simulation fault can stop the affected room. Keep hooks short because the hub shares one process and clock.

Use `attachGame(server, rules, options)` to set these defaults.

| Options | Default behavior |
| --- | --- |
| `path`, `capacity`, `snapshotHz` | `/wire`, 8 seats unless set by the game, 20 snapshots/s. Choose 1–64 seats and 10, 12, 15, 20, 30 or 60 snapshots/s. |
| `graceMs`, `inputTimeoutTicks`, `joinTimeoutMs` | 4,500 ms to reclaim a seat, 30 ticks before stopping stale movement, 6,000 ms to join. |
| `maxRooms`, `maxClients` | 32 rooms and 128 open clients per hub, including clients awaiting admission. |
| `maxBufferedBytes`, `maxQueuedPerClient` | 262,144 bytes per socket and 128 pending simulated deliveries per seat. |
| `allowOrigin(req)`, `authorize({req, room, name, auth})` | By default the hub accepts matching origins or clients without an Origin header. No join credential is required. When configured, both checks must return true synchronously. Authorization runs on every join and resume. |
| `allowTools`, `onFault(error, roomId)` | Development controls default to off. Supply a callback to handle faults. |

Read `hub.stats()` for aggregate counters. On shutdown, stop accepting connections, `await hub.close()` to drain sockets and release rooms, and close the HTTP(S) listener you own.

## Client behavior

`game.on(type, handler)` returns an unsubscribe function. Events are `frame`, `event`, `status` and `error`. `game.latest` is a copy of the last authoritative frame. `game.sample()` returns null until the first snapshot. It interpolates remote x, y and z and optionally reruns at most 60 pending inputs for the local player. Toggle `game.predict` or pass a custom `interpolate(output, from, to, fraction)`. The browser holds the reconnect token in memory. Refreshing creates a fresh client.

`game.stats` reports payload bytes, jitter, interpolation buffer in milliseconds, pending inputs and snapshot rate. In development the owner can call `game.simulate({latency:160, jitter:20, loss:3})`. Latency is a target round trip in milliseconds. Loss is a percentage. This delays or drops application inputs and snapshots on a reliable socket. Discrete actions and events bypass these impairments. `game.interrupt()` closes this client's transport to exercise automatic recovery.

## Reproduce a bug

Run `npx bloodwire playtest arena` to cut and restore a real connection between two local clients and the server. The optional `arena/playtest.mjs` scenario can prepare game state, list player fields in `keep` and check behavior after reconnect. Use `--json` to inspect each phase. The command exits nonzero for a lost field or failed session.

Start `npx bloodwire dev arena --record round.bwr` with a fresh filename outside `public/`. Reproduce the bug, stop with Ctrl+C and run `npx bloodwire replay round.bwr --game arena --json`. The CLI reports the first changed field and exits with 1 for a divergence or invalid capture. A match exits with 0.

Replay checks server hooks with the inputs actually applied. Keep the RNG seed in world state and use tick time. Only supply a trusted local game directory. Capture files contain game data including names and targeted events across all rooms. Review before sharing. The [replay guide](replay/README.md) covers the hook wrapper, format and limits.

For a local screenshot and note, press **F9** in the starter, type the note and press **Enter**. Run `node tools/pins.mjs` inside `arena` to list pictures and frozen-frame links.

## Host a private playtest

`dev` and `serve` use plaintext sockets. `serve` turns off the development tools and note API. For an invited group, run `npx bloodwire host --help` and follow the [TLS and deployment guide](deployment/README.md). The host needs a certificate, private key and a separate shared join key. A non-loopback bind requires an exact HTTPS origin. Adding `--public` makes supported files under `public/` and the browser SDK accessible before authentication.

Pass the join key from a runtime prompt as `auth` over `wss://`. Keep it out of source, logs and invitation URLs. A room code selects the room. The same shared key grants access to the host for every participant. This alpha has no per-user accounts, durable state or cross-server room migration. Restarting ends all matches.

## Implement another client

1. Open a WebSocket at `/wire`. Send `{"type":"join","room":"","name":"Nova"}`. For private hosting add `auth`. The welcome message contains `room`, `id`, `token`, `owner`, `seq` and timing. To resume, supply the same room, private token and any required auth while the seat is reserved. Advance from the confirmed sequence.
2. Send `{"type":"input","seq":1,"x":1,"y":0,"buttons":0}` using increasing positive 32-bit sequences, axes from −1 to 1 and a 16-bit button mask. Send updates while held and zeros on release. In game rooms the server advertises `binaryInput: true`. The bundled web, Unity, Godot and native Blood clients use the [12-byte binary format](wirecore/PROTOCOL.md) for movement. Control messages and snapshots remain JSON.
3. Send `{"type":"action","name":"dash","data":{}}` for discrete requests. Listen for `event` messages with name, data and tick. A `frame` contains tick, players, owner ID and world. Ignore older ticks. Each player's `ack` is the most recently accepted input sequence. An `error` can indicate rejection.
4. Inbound messages are capped at 4 KiB and 200 messages per second per socket. Up to 30 actions per second are accepted. Keep action data within 2 KiB, events within 8 KiB and snapshots within 128 KiB.

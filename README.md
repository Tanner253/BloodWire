[![BloodWire firing range](site/poster.png)](https://www.bloodwire.dev/)

# BloodWire

**Open-source multiplayer netcode for small games.** Check a shot against the tick a player saw, restore a seat after a disconnect and test both on your laptop. Bring your existing JavaScript game server or start a room with clients in Unity, Godot, the browser and native Blood.

[Try the firing range](https://www.bloodwire.dev/#range) · [Replay lab](https://www.bloodwire.dev/lab/) · [Download the Windows DevKit](https://github.com/Tanner253/BloodWire/releases/download/v0.7.0/BloodWire-DevKit.zip) · [Install the JS SDK](INTEGRATION.md) · [Watch the trailer](https://www.bloodwire.dev/trailer.mp4)

**0.7.0 public alpha** · Node.js 22.14+ · MIT · Self-hosted

## Close one byte before the end of a game update

[Replay 72 public WSS trials](https://www.bloodwire.dev/close/) · [Download BloodWire WS 0.3.0](https://www.bloodwire.dev/close/bloodwire-ws-0.3.0.zip) · [Repeat the internet test](socket/live/README.md) · [Native Blood examples](socket/README.md)

In all 72 connections, the native Blood client answered a Ping and both ends reported Close 1001. The client received zero snapshots when the server closed between fragments and one exact snapshot per connection when the server finished the message first. Use the last complete update your game applied to decide where to resume.

We ran 24 trials per region from one Windows machine against temporary servers in iad1, fra1 and hnd1. The separate SimNet suite checks all 1,023 internal splits of the same synthetic payload in both orders. The main multiplayer SDK remains at 0.7.0.

## Test a heartbeat during a fragmented game update

[Replay the 2,046 cases](https://www.bloodwire.dev/socket/) · [Download BloodWire WS 0.2.0](https://www.bloodwire.dev/socket/bloodwire-ws-0.2.0.zip) · [Test your own bytes](socket/README.md) · [28 interrupted save replies](https://www.bloodwire.dev/socket/receipt.html)

The WebSocket answered a Ping. Did the game receive the snapshot? BloodWire WS is a standalone test kit written in Blood. Split a message into two frames, verify the Pong between them, then disconnect or deliver the rest. Copy a runnable regression test or share the exact case. It uses Blood 0.0.28, a native toolchain and a simulated network.

## Retry a craft without spending twice

[Watch Ember Forge](https://www.bloodwire.dev/forge/) · [Action receipts](SUBMIT.md) · [Run the restart test on your own game](RESTART-PROJECT.md)

Run `npx bloodwire forge` after SDK installation or `node cli.mjs forge` in the kit. Select **Brew & drop receipt**. The server crafts a potion and cuts the connection before replying. The JS client retries the same order. The server returns the saved receipt without crafting again.

## Restart a server mid-match

[Watch the 24-second test and inspect the snapshots](https://www.bloodwire.dev/restart/) · [Set up recovery](RESTART.md)

Run `npx bloodwire restart-test` after installing the SDK, or `node cli.mjs restart-test` in the kit. Two clients score, the test kills its own host process, then a new process has to recover the room, restore both players and accept fresh movement. Add `--graceful` to try a planned shutdown.

## Check your setup

In the extracted kit or a checkout after `npm ci`, run `node cli.mjs doctor`. In an npm project with the [SDK installed](INTEGRATION.md), use `npx bloodwire doctor`. The command checks the Blood binary input codec, starts two local clients, awards a point and reconnects one player. It needs no hosted server or credentials.

[First-run checks and fixes](DOCTOR.md) · [Choose your first task](https://www.bloodwire.dev/#start)

## Start with the problem you have

| What you need | Where to start | What you own |
|---|---|---|
| Check hits against moving targets | [Server rewind](REWIND.md) | Trusted positions, shot timing policy and scoring |
| Check dozens of simultaneous rooms | [WebSocket soak](SOAK.md) | Timing budgets for your own test machine |
| Stop taking new players before a deploy | [Graceful shutdown](deployment/README.md) | Routing returning players to the same process |
| Test disconnects under different network conditions | [Automated sweep](SWEEP.md) | The game scenario and what each client must observe |
| Limit an invitation to one player and room | [Join tickets](TICKETS.md) | Identity and authorization in your backend |
| See a second character in an existing 3D scene | [Presence](#sync-an-existing-character) | Your controller, models and animations |
| Make a multiplayer game with server-owned pickups and scores | [Spark Rush](#start-a-new-game) | Server rules in JavaScript and rendering in your engine |
| Reproduce lost inventory after a disconnect | [Automated playtest](#catch-a-lost-coin) | The actions and which player fields must survive |
| Detect a change to an old match after a refactor | [Replay](replay/README.md) | Deterministic server rules and representative recordings |

For a checkout, run `npm ci` first. The extracted Windows kit includes the runtime dependency and precompiled Blood core. All commands below run from the BloodWire directory. No hosted VM or cloud account is needed for local play.

## Cut a socket while 32 rooms are playing

```sh
node cli.mjs soak --rooms 32 --players 4 --seconds 60 --cuts 6 --seed 17
```

The runner starts a local server, connects 128 clients and cuts six sockets per room over a minute. All four clients in each room must see the same player return with their score, move again and receive an acknowledgement for new input. The command fails on a missed recovery. Set `--max-recovery` in milliseconds to enforce a deadline in CI.

[Inspect all 192 recoveries](https://www.bloodwire.dev/#soak) · [Recorded JSON](verification/soak.json) · [Measurement limits](SOAK.md)

This measures one process on one machine with a small test game. Run the [playtest](#catch-a-lost-coin) against your own game rules too.

## Reproduce a disputed shot

```sh
node cli.mjs range
```

Open the printed URL and invite a second player. Aim at the drone. At 150 ms, nine simulation ticks elapse before the shot arrives, plus any real network delay. Compare the current target with its recorded position when the player fired. The example caps rewind at 12 ticks (200 ms). Both players see the server’s score.

Already have a server? Use `bloodwire/rewind` on its own. Feed it trusted circle or sphere positions and cover each tick. It uses the compiled Blood core for ray intersections. [Server example and limits](REWIND.md)

## Test more than two open windows

```sh
node cli.mjs sweep template --players 2,3,4 --profile clean --profile wifi --profile mobile --profile 350,80,20 --seeds 17,41,97,321 --report sweep.json --junit sweep.xml
```

We cut a real WebSocket after the runner scored. In [48 local matches](verification/sweep.json), all 144 client checks confirmed the point survived and fresh inputs were acknowledged. Latency, jitter and loss were injected locally. These results describe recovery on one machine. They do not predict internet capacity. [Run your own scenario](SWEEP.md) · [JUnit report](verification/sweep.xml)

## Sync an existing character

```sh
node cli.mjs presence
```

Open [the local inspector](http://127.0.0.1:8792/) and click **Open second client**. Move a slider. The other tab shows the pose received through the relay.

To see it in your game, attach [BloodWirePresence in Unity](adapters/unity/README.md) or [a BloodWirePresence child in Godot](adapters/godot/README.md) and enter the room code. Move a slider again. Each component creates and smooths remote avatars, and removes them on disconnect. You can replace the block with your own visual scene or prefab. The [browser SDK](INTEGRATION.md) can publish poses too.

This path needs no game server code. Clients control their transforms. Use it for prototypes and social spaces where you trust the players. Use server rules for hits, rewards and inventory.

## Start a new game

```sh
node cli.mjs init my-game
node cli.mjs dev my-game
```

Visit [the local game](http://127.0.0.1:8791/) and click **Open player 2**. Dash with Space. Use **BloodWire tools** to introduce latency, jitter, loss or a disconnect. F9 saves a local note and screenshot in the development build.

Change `my-game/game.mjs` to set the rules. Players send inputs and actions, the server advances the world at 60 Hz, and the clients receive snapshots at 20 Hz by default. Only the server awards points. [Integrate a client](INTEGRATION.md) · [Web / Three.js](examples/web.ts) · [Godot](adapters/godot) · [Unity](adapters/unity) · [Native Blood](adapters/blood)

## Catch a lost coin

Run two real WebSocket clients against the included game without opening an engine. The runner picks up a coin. BloodWire terminates its socket. The other client observes the seat go offline. The runner rejoins and tries to collect the same coin again.

```sh
# Deliberately broken game. This command should exit 1.
node cli.mjs playtest examples/coins/buggy

# Fixed game. This command should exit 0.
node cli.mjs playtest examples/coins
```

| Recorded run | Collected | Offline | Rejoined | Tried again |
|---|---:|---:|---:|---:|
| [Broken](verification/bug.json) | 1 | 0 | 0 | 0 |
| [Fixed](verification/fixed.json) | 1 | 1 | 1 | 1 |

The [offending line](examples/coins/buggy/game.mjs) treats a dropped connection as a reason to empty the inventory. The [test](examples/coins/playtest.mjs) stays the same. Tick numbers vary between runs.

To use this in your game, customize `playtest.mjs` alongside your server rules. Use `prepare` to earn an item, `keep` to name public player fields, and `after` to try something once reconnected. The check compares four observed snapshots. Without a scenario file the CLI checks connectivity, room, seat and input acknowledgements only. Run trusted game code in a test environment with external writes disabled.

```sh
node cli.mjs playtest my-game --json
node cli.mjs dev my-game --record match.bwr
# Play, then press Ctrl+C to finalize the recording.
node cli.mjs replay match.bwr --game my-game
```

The [replay checker](replay/README.md) compares deterministic server state and emitted events. It can identify the first changed field even between snapshots. It does not recreate the network or render an engine scene. Review recordings for private gameplay data before sharing.

## What Blood does

[Blood](https://github.com/anomalyco/blood) handles ray intersections, binary inputs, ordering, input expiry, jitter estimation and prediction timing. The browser and Node server load the same [WebAssembly core](web/wirecore.wasm). The [native Blood adapter](adapters/blood) also connects to WebSocket rooms. Node runs the room service, game rules and CLI. Engine components use C# and GDScript.

The [binary input format](wirecore/PROTOCOL.md) takes **12 bytes**. Our [repeatable test](tools/input-size.mjs) sent the same 3,600 digital controls through the JS client using both encodings. The server received 43,200 binary bytes and 184,893 JSON bytes with identical decoded inputs. The 76.6% reduction applies to those input message bodies alone. [Measurement details](BENCH.md)

## Before shipping

This release targets prototypes, automated tests and small invited playtests. [Private hosting](deployment/README.md) supports TLS, single-use tickets or shared join keys, origin checks, capacity limits, health checks and optional aggregate metrics. Development mode is for your own machine or a trusted LAN.

- Rooms live in one process. Opt in to [checkpoints](RESTART.md) to resume the latest saved state on the same disk after a compatible restart. A brief transport drop can recover a seat for 4.5 seconds by default. Reloading a page loses the in-memory resume credential.
- [Single-use tickets](TICKETS.md) let your account backend authorize one player per invitation. A shared key admits anyone who knows it. Player accounts, persistent inventory and purchase verification remain your responsibility.
- The sample native Blood pilot uses local plaintext WebSockets. Unity WebGL, exported console builds, public internet capacity and production uptime are unverified.
- Existing engine physics and game rules need explicit integration. Teams with mature networking should evaluate a small isolated feature before considering migration.

[Run the checks](VERIFY.md) · [Rebuild the Blood core](BUILD.md) · [Report a reproducible issue](https://github.com/Tanner253/BloodWire/issues/new) · [License](LICENSE) · [Credits](CREDITS.md)

BloodWire is an independent project. No affiliation with Blood or its maintainers is implied.

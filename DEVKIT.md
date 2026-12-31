# BloodWire 0.7.0 · Multiplayer DevKit

**New in 0.7** · Run `node cli.mjs forge` to try [action receipts](SUBMIT.md). Run `node cli.mjs restart-test my-game` with [your own playtest](RESTART-PROJECT.md) to check what survives a server crash.

Start a four-player game, reproduce a scoring bug and test your fix against the same inputs. Spark Rush includes a browser game, Godot and Unity samples, and a native Blood pilot. A single Node.js server owns the rules and scores.

**Alpha** · [BloodWire](https://www.bloodwire.dev/) · [Source on main](https://github.com/Tanner253/BloodWire/tree/main) · [API](INTEGRATION.md) · [Private hosting](deployment/README.md) · [Replay](replay/README.md) · [Verification](VERIFY.md)

## Verify the installation

Open a terminal in the extracted BloodWire folder. Run `node cli.mjs doctor` with Node.js 22.14 or newer. It starts a temporary local match and checks that two clients agree about the score before and after a disconnect. Look for **Ready for local multiplayer.** A failed check includes a suggested fix. [Troubleshooting](DOCTOR.md)

## Run 32 rooms on one machine

```sh
node cli.mjs soak --rooms 32 --players 4 --seconds 60 --cuts 6 --seed 17
```

See [what passes a recovery check](SOAK.md) and [inspect our run](https://www.bloodwire.dev/#soak). Each room uses four real WebSocket connections to a private local test server.

## Play in two tabs

Use Node.js 22.14 or newer. Extract the Windows DevKit ZIP and open **Play BloodWire.cmd**. The ZIP includes the server dependency and compiled Blood core. For a source checkout, run `npm ci` first. To start manually, run this from the project root.

```sh
node cli.mjs dev template
```

1. Visit [Spark Rush](http://127.0.0.1:8791/) and click **Open player 2**. In the original tab, press **Space** once without moving. Watch both scoreboards update.
2. Collect twelve sparks to win. Steer with WASD, arrows or drag. Press **Space** to dash. Click **Copy invite** to share the room link or click the seven-character code to switch rooms.
3. In the first tab, set **Simulated latency** to 160 ms. Toggle **Prediction** while steering. The room owner can also change jitter and loss in **BloodWire tools**.
4. Select **Drop my connection**. The second player can keep moving. Watch the inspector for confirmation that the first player recovered the original seat and score.

Keep the terminal open while you play. **Ctrl+C** stops the host and ends its rooms.

## See why a shot missed

Stop Spark Rush and run `node cli.mjs range`. Open [the training range](http://127.0.0.1:8791/) and fire at the moving drone. For a second player, join the same room from another tab. Use `--port 8793` if you want to keep Spark Rush running.

The local range uses real WebSocket clients and a simulated shot delay. The server tests the same aim against the drone at arrival and at the recorded shot tick. Only the historical hit earns a point. At 60 Hz, the 12-tick history allows up to 200 ms of shot age. Older shots cannot score. See [how rewind works](REWIND.md).

## Share a 3D player

Run `node cli.mjs presence` and open [the local transform inspector](http://127.0.0.1:8792/). Add **BloodWirePresence** to your [Unity](adapters/unity/README.md) or [Godot](adapters/godot/README.md) player, enter the browser's room code and move a slider. A remote block follows it in your scene. The relay trusts each client’s position and yaw. For a private native relay, use `node cli.mjs host --presence --cert cert.pem --key key.pem` with the [join key and origin settings](deployment/README.md). Enable **Use Environment Key** only for a trusted WSS relay. Browser clients need a same-origin setup such as a reverse proxy.

## Check a disconnect

Run `node cli.mjs playtest template`. Two local clients join, one earns a point, and the test cuts its socket. The observer checks that the same player returns with the point and keeps receiving input acknowledgements. Edit `playtest.mjs` in your game to prepare a different scenario and list fields in `keep`. Append `--json` for CI. Try `node cli.mjs playtest examples/coins/buggy` to see a deliberately lost coin trigger a failure.

Run `node cli.mjs sweep template` to repeat recovery checks with two and four players under three simulated network profiles. Each case starts a fresh local game. Use `node cli.mjs sweep template --players 2 --profile wifi --seeds 17 --json` to isolate one case. See [network sweeps](SWEEP.md) for time limits and CI reports.

## Find the first changed tick

Run the included two-player recording without starting a server.

```sh
node cli.mjs replay replay/spark-rush.bwr --game template
```

The baseline passes **9 ticks, 2 actions and 2 events**. To reproduce a scoring regression, run `node cli.mjs init my-game`, then change the last line of `my-game/game.mjs` to `export default makeRules(2)`. Check the same recording against the edited game.

```sh
node cli.mjs replay replay/spark-rush.bwr --game my-game
```

At tick **7**, `players[1].score` changes from 1 to 2. Restore `export default makeRules()` and rerun to confirm the fix. A match exits with 0. A difference or invalid recording exits with 1. Use `--json` for CI.

To capture your own regression, use a new filename outside `public/`. Play a short match, then stop the server with **Ctrl+C** before running the second command.

```sh
node cli.mjs dev my-game --record round.bwr
node cli.mjs replay round.bwr --game my-game
```

This records every room on that development host. Review names, actions, state and events before sharing. Replay runs the trusted local game rules with the inputs the server applied. Keep time and randomness deterministic. See [what replay checks](replay/README.md).

## Make the starter yours

`node cli.mjs init my-game` creates a fresh copy in an empty or new folder. If you ran the regression exercise, keep that copy. Run `node cli.mjs dev my-game` and restart after changing the server rules.

| Change | File in `my-game/` |
| --- | --- |
| Spawn points, scoring, pickups and win conditions | `game.mjs` |
| Movement shared by server and browser prediction | `public/move.js` |
| Controls, scoreboard, invites and reconnect feedback | `public/main.js` |
| Arena and player graphics | `public/art.js` |

In a loopback development session press **F9**, type a note and press **Enter**. Run `node tools/pins.mjs` inside the generated game folder, or at the DevKit root for `template`. The command lists notes and pictures in `.pins/` and prints links to frozen frames. Set `BLOODWIRE_URL` to your local browser origin if you changed the port.

## Bring another client

Leave the game running. Use `ws://127.0.0.1:8791/wire` locally. An empty room creates a match and a seven-character room code joins one.

| Client | First step |
| --- | --- |
| Web or TypeScript | Follow the [API guide](INTEGRATION.md) and [TypeScript example](examples/web.ts). |
| Godot 4 | Open [project.godot](adapters/godot/project.godot) or reuse `BloodWire.gd`. See the [Godot guide](adapters/godot/README.md). |
| Unity desktop | Install [the local package](adapters/unity/package.json) from disk and import **Arena**. See the [Unity guide](adapters/unity/README.md). |
| Native Blood | [Build or run the pilot](adapters/blood/README.md). Pass the room code, port, name and desired snapshot count. |

The npm SDK ships as a **local tarball**. In another Node ESM project, point npm to the extracted file. The following example assumes the DevKit is in a sibling folder called `BloodWire`.

```sh
npm install ../BloodWire/bloodwire-0.7.0.tgz
npx bloodwire init arena
npx bloodwire dev arena
```

## Choose a host

| Mode | What it exposes |
| --- | --- |
| `node cli.mjs dev template` | Loopback HTTP and WebSocket game with development tools and local notes. |
| `node cli.mjs serve template` | Same local protocol with the tools and note API disabled. |
| `node cli.mjs dev template --lan` | Listens on all IPv4 interfaces. Use the printed address on a trusted private network only. LAN traffic is plaintext and a room code grants no authentication. |
| `node cli.mjs host template --help` | Private TLS games using a shared key or individual tickets. Add `--public` to serve the browser game and SDK. These files are visible before joining. |

For a private deployment, follow the [certificate and Docker Compose instructions](deployment/README.md). A small group can exchange one join key separately from invitations. If your game already has accounts, issue [one ticket per player](TICKETS.md) on the backend. Only the server and issuer should have the signing key. The native Blood pilot currently supports plaintext local sessions only.

## Alpha limits

Blood provides input coding, ordering, expiry, prediction bounds, jitter estimates and simulated transport conditions through WebAssembly. Node.js runs the clock, WebSockets and JavaScript rules. The browser predicts movement and interpolates remote players. The engine samples display server snapshots.

Rooms and ticket reservations live in memory by default. Enable [encrypted restart recovery](RESTART.md) on a single host with persistent storage. Try `node cli.mjs restart-test` to see two clients reclaim a match. You supply login and room permissions. Persistent worlds, managed relay, NAT traversal and cross-server matchmaking are outside this SDK. Measure your actual game with [the benchmark](BENCH.md) before choosing a client limit.

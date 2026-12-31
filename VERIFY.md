# Verify BloodWire 0.7.0

Run these checks from the [BloodWire source root](https://github.com/Tanner253/BloodWire/tree/main) or the extracted DevKit with Node.js 22.14 or newer. Run `npm ci` in a fresh checkout. The Windows DevKit includes `ws` and the compiled Blood core. Install development dependencies with `npm ci` before the browser, TypeScript or cross-engine checks.

The [BloodWire site](https://www.bloodwire.dev/) introduces the examples. The checks below run locally.

## Lose a crafting receipt

Run `node tools/receipt-crash.mjs` to stop a temporary server between its disk commit and receipt delivery. Run `node cli.mjs restart-test examples/forge --json` for a [project-specific restart test](RESTART-PROJECT.md). After installing development dependencies, `npm run test:forge` checks the [browser example](SUBMIT.md), keyboard notes and mobile layout.

## Replace a live game process

Run `node cli.mjs restart-test`, then `node cli.mjs restart-test --graceful`. The harness creates its own temporary private storage and loopback child processes. The second process must load one room and two seats. Both clients must agree on their scores, positions, world and resumed inputs. On Windows the graceful test requests a clean shutdown over IPC. Linux uses SIGTERM. See [public WSS measurements and test procedure](RESTART.md).

## Check the site and the downloads

From a full checkout after `npm ci`, run `npm run test:site` in headless Chrome. The tests check keyboard navigation, reduced motion, captions, replay controls and the generated site assets. The starter and range browser tests also use axe-core. Its automated checks catch a subset of accessibility problems. Test with a keyboard, a screen reader and real touch devices before shipping your own game.

`npm run test:distribution` builds both archives, extracts the Windows ZIP, installs the tarball in a fresh npm project and exercises diagnosis, game creation and a live playtest. It requires tar on Windows or zip and unzip on Linux.

## Fast checks

```sh
npm test
node cli.mjs doctor template --json
node cli.mjs playtest template
node cli.mjs replay replay/spark-rush.bwr --game template
node --test tests/replay.test.mjs
```

Check the Node test summary for skipped cases. The live playtest cuts a real socket and verifies that a player returns with the original point. The recorded case should report 9 ticks, 2 actions and 2 events. The replay suite also changes movement and scoring, checks the first mismatch, exercises the browser module and verifies the CLI exit codes.

## Simultaneous rooms and planned shutdown

```sh
node cli.mjs soak --rooms 32 --players 4 --seconds 60 --cuts 6 --seed 17 --json
npm run test:lifecycle
```

Compare your results with [the recorded run](verification/soak.json) using [the metric definitions](SOAK.md). Timings vary by machine. The test workload runs on loopback with the clients and server in one process.

The lifecycle test needs OpenSSL, including the copy installed by Git for Windows. It creates temporary keys, starts a TLS host, scores a point, closes admission and checks that a returning player keeps their score and can move again. In Linux CI, `node tools/lifecycle.mjs --docker` uses a read-only `bloodwire:test` container under the runner's non-root UID, sends SIGTERM and requires an exit before the deadline. Check file permissions separately with your own Compose secrets.

## Reconnect under different network conditions

```sh
node cli.mjs sweep template
node cli.mjs sweep template --players 2 --profile wifi --seeds 17 --json
```

The first command runs six recovery cases across two and four clients and the clean, Wi-Fi and mobile profiles. The second isolates one case. Verify the number passed and check recovery times and snapshot gaps. The seed controls simulated transport decisions. Scheduling and measured delays can still vary. See [SWEEP.md](SWEEP.md) for report files and failure thresholds.

## Check a delayed shot

Run `node --test tests/rewind.test.mjs tests/range.test.mjs` to exercise [historical shot checks](REWIND.md) and the training rules. With Chrome and development dependencies installed, run `node tools/range-check.mjs` for the browser check.

For manual testing run `node cli.mjs range` and open [the local training range](http://127.0.0.1:8791/). Aim at the moving drone. Compare the current-position result with the historical result for the same shot. The clients use live loopback sockets. The shot delay is simulated. Only historical hits within the 12-tick window can score. Stop the range before starting the template on the same port.

## Replay another match

For a CI check, append `--json` to the replay command. A match exits with 0. A divergence, invalid capture or load failure exits with 1. To test another game, use `node cli.mjs dev my-game --record round.bwr`, play, stop with Ctrl+C and run `node cli.mjs replay round.bwr --game my-game`. Only use game folders you trust. See the [recording format and limits](replay/README.md).

## Live traffic and private hosting

Start `node cli.mjs dev template`. In a second terminal run the following command.

```sh
node cli.mjs bench --url ws://127.0.0.1:8791/wire --clients 4 --seconds 5
```

The [benchmark](BENCH.md) creates a separate room with four automated WebSocket clients. Check snapshot gaps and acknowledgement delay. Loopback measurements apply to this machine and workload.

Run `node --test tests/host.test.mjs tests/tickets.test.mjs` to check TLS admission, rejected joins, isolation, movement and shutdown. The [ticket tests](TICKETS.md) cover wrong-room access, concurrent reuse, one seat per account, expiry, reconnect with both credentials and the bounded replay cache. The TLS cases need OpenSSL 1.1.1+ on PATH, the `OPENSSL` environment variable pointing at the executable, or Git for Windows’ bundled OpenSSL. Check for skips. The staging test runs the selected runtime files directly in Node. Verify the Docker image, mounted file permissions and service health on the target host separately.

For an actual playtest, follow [private deployment](deployment/README.md) to prepare a trusted certificate and either a shared join key or a backend ticket issuer. Start `node cli.mjs host` with those settings. Check `/health` and `/ready` and try valid and invalid credentials. With `--public`, verify that every asset served before joining is safe to share.

## Browser and engines

| Command | Prerequisites and coverage |
| --- | --- |
| `npm run test:types` | Checks the web and server TypeScript imports. |
| `npm run test:devkit` | Uses installed Chrome to create a fresh game, open two tabs, replicate scoring, simulate network trouble, reconnect, save and reopen an F9 note, and join from a mobile-sized viewport. |
| `node adapters/blood/smoke.mjs` | Runs four [native Blood pilots](adapters/blood/README.md) against a temporary game. Build the executable first if absent. |
| `node tools/unity-playmode.mjs` | Enters headless Play Mode in a licensed Unity Editor with a temporary project and real loopback server. |
| `npm run test:interop` | Starts Chrome, the Unity client under Mono, a native Blood pilot and Godot headless in one Spark Rush room. |

See [BUILD.md](BUILD.md) to rebuild the Blood WebAssembly core or configure the native compiler.

### 3D presence

Run `node --test tests/presence.test.mjs` for the local relay. For a visual check, start `node cli.mjs presence`, open [the inspector](http://127.0.0.1:8792/) and set the displayed room code on the [Godot](adapters/godot/README.md) and [Unity](adapters/unity/README.md) components. Move the browser sliders to Z 3 and yaw 45°. The views should approach Z 3 and yaw 45° in Unity, Z −3 and yaw −45° in Godot. Close the browser tab and check that its block disappears.

Run `node adapters/godot/presence-check.mjs` for a headless test using a licensed Unity Editor 6000.6.4f1 and Godot 4.5.1. Set `UNITY_EDITOR` and `GODOT` to the executables if needed. The test creates isolated projects under `.cache/`, forces a Godot reconnect, then exchanges two poses through the local relay. It checks both engines’ interpolated positions, final headings and the disappearance of the remote block when Unity leaves.

### Unity Editor Play Mode

The Windows run passed in **Unity Editor 6000.6.4f1**. Set `UNITY_EDITOR` to the editor executable if installed outside the default Unity Hub location. The check copies the package and Arena source into a fresh project under `.cache/`, starts the editor in batch mode and enters Play Mode. A test component connects, dashes and sends held movement. It requires acknowledged movement, a score and at least 12 frames. Look for `BW_ENTERED_PLAY_MODE` and `BW_PLAY_MODE_PASS` in the printed project's `editor.log`.

This exercises the real Editor update loop. It leaves graphics, UI interaction, screenshots and exported player builds to separate tests.

### Four-client interoperability

Use Windows, Chrome, Godot 4.5.1, the Windows Blood pilot and the [Unity Mono harness](adapters/unity/README.md). Build the harness first. Set `GODOT` to the Godot console executable and `UNITY_MONO` to Unity’s `mono.exe` if needed.

The test compares all four clients’ IDs, names, positions and scores at the first common four-player tick. It verifies that every player moves with acknowledged input, terminates the Unity client's socket and checks that the same seat returns with its score. This run exercises Unity's client library under Mono independently of the Editor test.

The [sample match](verification/match.json) contains public snapshots, events and timing. New runs write `.cache/interop.json`. Use these files to inspect observed connections and scores. Use a `.bwr` capture to rerun the server rules. Launch timing, input arrival and reconnect times vary across runs.

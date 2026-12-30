# Reproduce an authoritative simulation

Run these commands from the BloodWire root with Node 22.14 or newer and the project dependencies installed.

```sh
node cli.mjs replay replay/spark-rush.bwr --game template
node cli.mjs replay replay/spark-rush.bwr --game template --json
node --test tests/replay.test.mjs
```

The included capture came from two real local WebSocket clients. Sky and Blaze both dashed. The original rules produce **9 ticks, 2 actions and 2 scoring events**. To see the first mismatch without editing a file, replay it with two points per pickup.

```sh
node --input-type=module -e "import {verifyReplay,formatReport} from './replay/index.mjs'; import {makeRules} from './template/game.mjs'; console.log(formatReport(verifyReplay('replay/spark-rush.bwr',makeRules(2))))"
```

```text
DIVERGED  room 3G94U4N · tick 7 · tick
  field     players[1].score
  expected  1
  actual    2
```

The last item on the first line names the rule hook. The CLI exits with **0** for a match and **1** for a mismatch or invalid capture. An intentional rules change can legitimately change the result. Review the first difference before updating a fixture.

## Record another case

1. Start `node cli.mjs dev template --record rush.bwr`. Use a new filename outside the public directory.
2. Open the printed URL, invite a second player and reproduce the problem. Every room on this development server is recorded.
3. Stop the host with Ctrl+C so the recorder can finish. Run `node cli.mjs replay rush.bwr --game template` against the original code, then against your fix.

For a quick automated recording, `node replay/demo.mjs race.bwr` starts a temporary host and two local players, closes the host and verifies the result. Timing and room IDs can differ across fresh recordings.

## What is checked

The recorder captures public join and slot assignments, roster changes, disconnects observed by the game, input acknowledgements, movement **after** latency, packet loss and timeouts, ordered actions, reset and leave hooks. The verifier runs the selected game's code at 60 Hz. It checks movement, public game state and emitted events including destinations and order. Expected values are only comparison targets. The first changed field stops the run.

Keep rules synchronous and deterministic. Put random state in the world like Spark Rush's `seed`, use `tick` and `dt` for time and keep persistent state in JSON-compatible game data. External requests, wall clocks and hidden process state cannot be reproduced. Verification runs trusted hooks, including their side effects. Use a local test definition with external writes disabled.

This captures the authoritative game logic. Browser rendering, prediction, packet timing and messages that never reached the game are outside its scope.

## API and file handling

- Pass `createRecorder(path).record` as the `record` option to `attachGame`. Retain the recorder and call `recorder.close()` after `await hub.close()`. Check `recorder.error` for write failures.
- Node exports `verifyReplay(path, definition, {onTick})` and `formatReport(result)` from `replay/index.mjs`. The optional callback receives copies of verified tick frames. Browser modules `browser.mjs` and `format.mjs` expose the same runner via `verifyText(text, definition, {onTick})`.
- A `.bwr` file contains newline-delimited JSON with a versioned header and final record count. Files cannot select or import rules. Only pass trusted local code to `--game`. Treat captures as test data that others can edit.
- The recorder has no access to admission credentials, private join tokens or sockets. It refuses common credential-shaped keys. Names, room codes, public game state, action payloads and events, including targeted events, are recorded. Keep secrets out of those fields and review any capture before sharing.
- Limits are 64 MiB per file, 512 KiB per record, 250,000 records, 20 levels of nesting and 256 events per hook. Keep sessions short. Interrupted or failed recordings lack a completion marker and cannot pass verification.

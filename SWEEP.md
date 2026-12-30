# Sweep a game under network faults

A sweep runs your server rules in fresh loopback rooms. The SDK connects real WebSocket clients, cuts one socket, and checks that every participant sees the same players return with fresh input acknowledgements. Use it to catch lost inventory, duplicated rewards, stuck controls and reconnect delays before merging a change.

Use Node.js 22.14 or newer in the DevKit root. Run `npm ci` first for a fresh source checkout. Only run games and scenarios you trust. They execute as local Node.js code.

```sh
node cli.mjs sweep template
node cli.mjs sweep examples/coins/buggy --players 2 --profile wifi --seeds 17
```

The first command should pass six cases. The second intentionally exits with 1. The coin count falls from 1 to 0 on the first disconnected tick. Replace `examples/coins/buggy` with `examples/coins` and rerun the same case to verify that the reward survives.

## Add a CI job

```sh
node cli.mjs sweep my-game --players 2,4 --profile wifi --profile 220,60,12 --seeds 17,41 --report sweep.json --junit sweep.xml
```

This runs eight cases sequentially. Each combination of player count, network profile and seed gets a fresh listener and world. A failed case leaves the remaining cases running. The command exits with **0** if every case passes and **1** for any failure, invalid configuration or output error.

Publish both artifacts from CI even on failure. Use new filenames in an existing directory. Existing files are never overwritten. The JSON includes the profile, seed, stage, checks, per-case duration and measurements. The XML contains one JUnit testcase per combination. Use `--json` to print one JSON report to stdout. Invalid arguments and setup errors go to stderr.

| Option | Default and bounds |
| --- | --- |
| `--players 2,4` | Defaults to 2 and the lesser of 4 and game capacity. Duplicated defaults collapse into one count. Specify 2–16 players within the game capacity. |
| `--profile wifi` | Repeat for each desired preset or custom `RTT,jitter,loss` triple. Omitting this option selects all three presets. |
| `--seeds 17,41` | Default 17. Comma-separated integers from 0 through 4294967295. |
| `--timeout-ms 8000` | Deadline per case, 1000–60000 ms. This includes setup, preparation and recovery. |
| `--max-recovery-ms 2000` | Optional maximum time from socket termination to confirmation by every participant, 1–60000 ms. |
| `--max-gap-ms 750` | Optional maximum time between consecutive snapshots on any uninterrupted peer, 1–60000 ms. |

The maximum is **64 cases** per invocation. Choose timing budgets on your CI runner, leaving margin for host load. For a single failing case, repeat its `--players`, `--profile` and `--seeds` values and the original timing limits.

| Profile | Target round trip | Jitter | Simulated loss |
| --- | ---: | ---: | ---: |
| `clean` | 0 ms | 0 ms | 0% |
| `wifi` | 80 ms | 15 ms | 2% |
| `mobile` | 220 ms | 60 ms | 12% |
| Custom | 0–500 ms | 0–150 ms | 0–50% |

The preset names are shorthand for synthetic conditions. They make no prediction about a specific network. The host applies the selected profile after all participants join. The Blood transport scheduler delays or drops gameplay inputs and snapshots over real, reliable WebSockets. Actions and game events bypass simulated loss. The runner's socket is terminated once in every case, including `clean`.

## Assert your own game rules

The sweep loads your `game.mjs` and optional `playtest.mjs`. The same scenario can run under `node cli.mjs playtest my-game`. With no scenario file, the sweep checks room membership and transport recovery only. An empty or malformed scenario fails validation.

The following `playtest.mjs` works with the included coin game. It checks that collecting the same item twice cannot increase the score, including after a reconnect.

```js
export default {
  async prepare({ player, until }) {
    player.action('collect')
    await until(p => p.coins === 1)
  },
  keep: ['coins'],
  async after({ player, until }) {
    const start = player.latest.tick
    player.action('collect')
    await until((p, frame) => frame.tick >= start + 12)
    if (player.latest.world.coin) throw Error('Claimed coin returned to the world')
  }
}
```

- `prepare` runs after every participant has a snapshot with acknowledged movement. `player` is the runner. `observer` stays connected. Use `player.input(x, y)` for held movement and send zeros on release.
- `keep` names stable public fields on the runner. The sweep saves their pre-cut values and checks them at every server tick through recovery and settling. It also checks the final snapshot from every client. Use `after` for fields expected to change, such as position or cooldown.
- `after` runs once every participant sees the full roster with fresh acknowledgements. Throw a concise error or return `false` from either hook to fail. Await `until((playerState, frame) => condition)`. Its predicate must be synchronous.
- Sweep hooks also receive `peers`, `waitFor(client, predicate)`, `profile`, `seed` and an abort `signal`. The peers array includes the observer at index 0 and runner at index 1. For example, move a third participant with `peers[2].input(1, 0)` and await `waitFor(peers[2], p => p.x > 0)`. Guard these extras when sharing hooks with the two-player playtest.
- Keep state in the room and player objects. The modules are loaded once per command. Give external operations a deadline and honor the abort signal. Blocking code can stall the Node event loop and its timeout. Configure a separate job timeout in CI.

## Read the results

`checks.cutTick` marks socket termination. `offlineTick` is the first disconnected server tick. `returnedTick` is the first tick with a new acknowledgement after reconnect. A dropped snapshot can hide the entire offline interval from an observer, so the test checks server ticks as well as client snapshots. `confirmed` counts clients that saw all original seats connected with newer input acknowledgements.

`metrics.recoveryMs` includes the SDK's reconnect backoff and time until **all** clients confirm recovery. `maxGapMs` measures the largest gap between consecutive snapshots on peers that stayed connected. `inputs` and `snapshots` count attempted deliveries. `dropped` counts simulated and queue drops. `stale` includes reordered messages and work discarded when a socket closes.

Each player and direction has an independent seeded sequence. Repeating a seed reproduces the fault samples in delivery order without changing global randomness. OS scheduling, packet arrival, the number of attempts, tick numbers and game randomness can still vary. To compare the same applied inputs against different game rules, use [deterministic replay](replay/README.md). To assess throughput, see [the benchmark](BENCH.md).

Reports omit room codes, session credentials, game snapshots and action payloads. Changed fields can expose their names and numeric or Boolean values. Custom assertion messages appear in the artifacts. Keep secrets out of assertions, review files before sharing and keep stdout free of game logs when using `--json`.

## Repeat the 48-case Spark Rush run

```sh
node cli.mjs sweep template --players 2,3,4 --profile clean --profile wifi --profile mobile --profile 350,80,20 --seeds 17,41,97,321 --report gauntlet.json --junit gauntlet.xml
```

One Windows loopback run on Node.js 22.14.0 and an Intel Core i7-12800HX passed all 48 cases in 60.4 seconds. The runner earned one point before each cut. All 144 client confirmations across those sequential rooms preserved that point. The median time to confirmation was 503 ms, with a nearest-rank 95th percentile of 713 ms. These are observations from a single machine with simulated network faults.

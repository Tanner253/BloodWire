# Test your game across a server restart

Run a match with two real SDK clients, kill the local game server, then verify that the replacement restores the original players and your selected game state. Use a **trusted** game folder. Both `game.mjs` and `playtest.mjs` run as Node.js code with your permissions.

```sh
bloodwire restart-test my-game
bloodwire restart-test my-game --graceful
bloodwire restart-test my-game --json --timeout-ms 20000
```

From a repository checkout or extracted DevKit, try `node cli.mjs restart-test examples/coins`. Without a folder, `bloodwire restart-test` runs the bundled demonstration.

## Choose what must survive

The project needs an authoritative `game.mjs` with at least two seats and a default scenario in `playtest.mjs`. Reuse your `bloodwire playtest` scenario. The restart check requires at least one public player field in `keep`. A typo, an empty list or a missing scenario fails the run.

For a game with one collectible coin, verify the original balance and attempt a second pickup after restarting.

```js
// my-game/playtest.mjs
export default {
  keep: ['coins'],
  async prepare({ player, until }) {
    player.action('collect')
    await until(p => p.coins === 1)
  },
  async after({ player, until }) {
    const start = player.latest.tick
    player.action('collect')
    await until((p, frame) => frame.tick >= start + 12)
  }
}
```

Both hooks are optional. They receive the two connected clients, `player` and `observer`, plus `until(predicate)`. Await each `until`. Its predicate must be synchronous and receives the runner's public player state and the corresponding frame. A thrown error or a hook returning `false` fails the run. Choose stable fields such as inventory or score. A countdown that normally changes each tick will fail an equality check.

## What a pass proves

The supervisor creates fresh access and recovery keys and a private temporary checkpoint directory. Both hosts use the same loopback port, game rules, keys and directory. The first process receives SIGKILL by default. `--graceful` requests an orderly shutdown using SIGTERM on Unix or a private parent message on Windows. Both clients stay alive through replacement and reconnect using the SDK.

| Phase | What both clients must see |
| --- | --- |
| `before` | Two connected players with acknowledged input after preparation |
| `returned` | The original room and seats on the replacement host, with a later tick and newer acknowledgements for both players |
| `after` | Another shared frame after the optional second action, at least six ticks after return, with fresh acknowledgements for both players |

Both clients must receive matching snapshots. The runner's selected fields must match `before` at each subsequent checkpoint. For example, a coin claim recorded in a module-level variable disappears when the process dies. If the resumed game grants the same coin again, the failure identifies `after`, `coins`, the tick, expected 1 and actual 2. Keep claim ownership in checkpointed world or player state.

## CI and limits

`--json` prints one report with `ok`, `mode`, `phases`, `failures` and, once restored, the room and seat counts in `restored`. A phase includes `tick`, `connected`, `acks.observer`, `acks.player` and `values`. Field differences identify the phase, tick, field, expected value, actual value and whether the field is missing. Setup and hook failures include `error`. Exit codes are 0 for a pass, 1 for a failed run and 2 for invalid arguments.

The default deadline is 15,000 ms. Choose 1,000–120,000 with `--timeout-ms`. Keep hooks cooperative and reserve stdout for the report. Selected fields and error messages can contain game data, so review reports before sharing them.

The harness removes its temporary checkpoints on completion or a handled failure. It exercises process replacement on one machine. Validate your production TLS, persistent volume, credentials and routing separately. The test cannot recover an external database or make an irreversible game action safe to repeat.

# Deploy during a match

BloodWire 0.6 adds opt-in recovery for an authoritative Node game. Use it when a short pause is acceptable and you can replace one process at the same address with the same private disk. Rooms run in memory by default.

Use [confirmed submissions](SUBMIT.md) to bind one pending action receipt to a recovered seat. The saved result prevents a retry from applying the same action twice. Hosts running 0.6 refuse checkpoints containing receipts. Drain before downgrading.

## Prove it locally

Run [`npx bloodwire restart-test my-game`](RESTART-PROJECT.md) to check your own rules and retained fields. The commands below use the bundled game.

After installing the [SDK](INTEGRATION.md), run the following in your project. In the extracted DevKit or a checkout, replace `npx bloodwire` with `node cli.mjs`.

```sh
npx bloodwire restart-test
npx bloodwire restart-test --graceful
```

The first command starts two SDK clients against Spark Rush on loopback. Both players earn a point. A supervisor forcibly ends its own test host, waits 650 ms and launches another process. The second command requests an orderly stop instead. Windows uses IPC for a graceful shutdown and Linux uses SIGTERM. Neither command touches your running game, needs production credentials or publishes a port.

Look for `PASS`, two restored seats and movement on a later tick. Both clients must agree on the last shared state and the first restored state. The check ignores the changed build label and allows input acknowledgements to advance. Then it moves the players in opposite directions and requires fresh acknowledgements and movement on both clients.

## Enable it on your game

Start with a [working TLS host](deployment/README.md). Use a writable private directory on a persistent local disk, outside the web root. Keep its contents and the separate recovery secret private. Use one recovery directory per server. Replace the example paths with your own.

```sh
export BLOODWIRE_JOIN_KEY_FILE=/run/secrets/join
export BLOODWIRE_RECOVERY_KEY_FILE=/run/secrets/recovery
npx bloodwire host my-game --public \
  --cert /run/tls/chain.pem --key /run/tls/key.pem \
  --origin https://localhost:9443 \
  --recovery-dir /var/lib/bloodwire/recovery --game-version spark-v1
```

Generate the recovery key **once** with a secret manager or this command on a trusted machine with a private, writable secret directory. It refuses to overwrite an existing key. For individual accounts, replace the join key with [ticket admission](TICKETS.md).

```sh
node -e "require('node:fs').writeFileSync(process.env.BLOODWIRE_RECOVERY_KEY_FILE,require('node:crypto').randomBytes(32).toString('base64url'),{flag:'wx',mode:0o600})"
```

On Windows set `$env:BLOODWIRE_RECOVERY_KEY_FILE` to a private path and restrict the directory ACL to the server account. On POSIX use owner-only permissions (0700 for the directory and 0600 for files). The [Docker Compose overlay](deployment/README.md#recover-matches-on-the-same-docker-host) uses a project-scoped named volume.

Already running your own HTTP server? Keep your existing admission handler and provide the recovery settings when attaching the game.

```js
import { attachGame } from 'bloodwire/server'
import { readFileSync } from 'node:fs'

const hub = attachGame(server, rules, {
  authorize,
  recovery: {
    directory: '/var/lib/bloodwire/recovery',
    key: readFileSync(process.env.BLOODWIRE_RECOVERY_KEY_FILE, 'utf8').trim(),
    gameVersion: 'spark-v1',
    rejoinMs: 30_000,
    maxAgeMs: 120_000
  }
})
// When replacing this process, await hub.close() before exiting.
```

### Replace one host

1. Keep the same client-facing WSS URL and transport settings. Keep clients running with automatic reconnect and their original credentials. The browser SDK keeps the token in memory. Reloading loses it.
2. Stop the old process with SIGTERM and wait for it to release the writer lock. The default drain delay is zero. A positive `--drain-ms` first waits for active matches to finish. Use a stop-then-start deployment strategy with one writer. Mount the same storage, retain both keys, capacity and admission policy, and reuse the version only for compatible rules.
3. Start the replacement promptly. Active checkpoints older than 120 seconds, future timestamps, corrupt data, a wrong key or a version mismatch stop startup. A version label is your compatibility contract. Drain matches before changing the schema. Keep a protected copy for investigation if recovery fails. Starting with an empty directory abandons active matches.
4. Check `restoredRooms`, `restoredSeats` and `recoveryFailed` via `hub.stats()` or the [host metrics](deployment/README.md). Formerly connected players have 30 seconds by default after startup to return (`--rejoin-ms` accepts 1000–120000). Existing disconnected seats keep their earlier deadlines. Each affected room pauses independently until its missing players return or expire. While paused, allow pings and wait for a fresh frame before enabling gameplay. A welcome alone does not mean the match is moving.
5. A returning player needs the original room, private resume token and valid authorization. With tickets, use the exact original ticket even if its admission deadline passed. Issue new tickets for fresh joins after restart. Held inputs and transport queues start empty. Send current movement again. During recovery, do not use a new join as a fallback for an invalid token.

### What survives

The host saves world and player data, the simulation tick, owner, player IDs, slots, input sequence numbers and admission reservations. Active matches resume without rerunning world or spawn hooks. A planned replacement suspends occupied seats without calling the game's leave hook. Expired reservations still leave normally.

Keep game state in plain JSON trees of objects, dense arrays, strings, booleans, null and finite numbers. Avoid negative zero, cycles, shared object references, accessors and class instances. Store random generator state, remaining cooldowns and inventory explicitly. Timers in closures, external physics engines, account databases and money transfers need application-specific handling. This mode excludes presence, development tools, bots and simultaneous replay recording.

The host commits encrypted state before releasing welcomes, state frames and queued game events. A hard stop can still lose inputs or actions that have not reached a checkpoint. Events already in flight can be missed. Reconcile UI from authoritative frames and make external transactions idempotent.

The checkpoint uses AES-256-GCM, a random nonce, a synced staging file and a same-directory rename. POSIX also syncs the directory. Node's SQLite writer lock may print an experimental warning on Node 22. Never remove a live lock file. An old valid file can still be rolled back within the age window. This feature covers a process replacement on the same disk. Disk loss, cross-machine failover, uninterrupted play and exactly-once external side effects are outside its scope.

Writes are synchronous and include all rooms, with a 16 MiB combined checkpoint limit and the existing 128 KiB snapshot limit per room. Benchmark actual game data on the intended volume. Monitor `checkpoints`, `checkpointMaxMs`, tick delays and player latency. A write failure halts publication, closes clients and makes host health and readiness return 503. Fix the storage fault and restart against the last valid checkpoint.

## Public internet test

[Watch the visualization and scrub the snapshots](https://www.bloodwire.dev/restart/) · [Hard stop data](https://www.bloodwire.dev/restart/run.json) · [Planned stop data](https://github.com/Tanner253/BloodWire/blob/main/verification/restart-planned.json) · [Process logs](https://github.com/Tanner253/BloodWire/blob/main/verification/restart-servers.json)

Two JS SDK clients ran on one Windows machine outside a temporary Vercel Sandbox in iad1. They used public WSS to reach the test server. The supervisor replaced one Linux Node process with another on the same disk. Only the build marker changed between compatible Spark Rush rules. Both players had one point and were stationary at the cut.

| One run each | Last shared tick → first restored | Both welcomed | Both verified new movement |
| --- | --- | ---: | ---: |
| SIGKILL | 207 → 210 | 1490.1 ms | 2139.7 ms |
| SIGTERM | 210 → 213 | 1478.5 ms | 2098.9 ms |

Both timers start at the first observed disconnect. The movement check includes a deliberate wait for seven shared snapshots before sending inputs, then waits for both players to move more than 35 units and acknowledge fresh inputs. These are individual observations under the stated conditions. The test does not measure fleet capacity, regional failover or engine-specific reconnect behavior.

To rerun across machines, use a disposable isolated Linux test host behind a TLS proxy for `/wire`, with Node 22.14+ and the same checkout and dependencies on both machines. Inject the same fresh, random 64-character lowercase hexadecimal `BLOODWIRE_TEST_KEY` privately on each. On the host, run `node tools/restart-check.mjs edge SIGKILL`. It binds port 4000 temporarily. On the client machine set `BLOODWIRE_TEST_URL` to the public `wss://your-test-host.example/wire` and immediately run `node tools/restart-check.mjs client SIGKILL`. The client writes measurement JSON to stdout and the host reports process exits. Repeat with SIGTERM and a new key. Shut down the test endpoint afterwards.

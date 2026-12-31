# Multi-room WebSocket soak

Run a repeatable workload on one machine to catch regressions in room isolation, snapshot delivery, session recovery and resource use. BloodWire starts a fresh loopback server on an ephemeral port. Every player uses an independent WebSocket and the compiled Blood input codec. The test accepts no remote destination and needs no credentials.

From a checkout or the DevKit, run the following command. The installed SDK exposes the same command as `npx bloodwire soak`.

```sh
node cli.mjs soak --rooms 16 --players 4 --seconds 60 --cuts 6 --seed 17
```

That requests 64 clients and 96 forced socket failures over one measured minute. All 16 rooms are active together. Use `--cuts 0` to measure uninterrupted traffic. A quick local run is `node tools/soak.mjs --rooms 2 --players 3 --seconds 3 --cuts 1 --json`.

## What the test does

The host runs a small server-authoritative game at 60 ticks per second and produces 20 snapshots per second for each room. Each client earns a server-owned score once during startup. Measurement starts after every client sees a complete roster, movement, scores and acknowledged input. Joining, warm-up and shutdown are outside the timed interval.

Each client sends a changing direction and button mask in a 12-byte binary input packet, targeting one send every 50 ms. The sender does not burst to catch up after a stall. The achieved rate depends on the OS timer and workload. The runner compares complete same-tick snapshots across clients and checks room identity, roster, retained score, movement counters and acknowledgements.

A cut terminates the selected server socket without a graceful close. The normal SDK reconnect path must resume the original seat. Every other player must observe it offline. Recovery ends when **all players**, including the returning client, observe its retained state, additional movement and an acknowledgement of new input sent after rejoining. A connection handshake alone cannot pass this check.

The seed determines movement phases, which seat goes first and the offset of each room's cuts. Seats then rotate. Each room has one scheduled cut per equal subdivision of the requested duration. A second cut before the previous recovery completes fails the run. No extra recovery time is added at the end. The same seed repeats the plan. Wall-clock timing, actual send counts, memory use and socket scheduling can vary.

## Command options

| Flag | Default | Meaning |
| --- | --- | --- |
| `--rooms` | 4 | 1–64 simultaneous rooms |
| `--players` | 4 | 1–32 clients per room, at most 256 in total |
| `--seconds` | 30 | 1–3600 seconds of measured work, decimals allowed |
| `--cuts` | 0 | Integer cuts per room, at most the whole number of seconds. Requires at least two players when positive. |
| `--seed` | 17 | Integer from 0 through 4294967295 |
| `--max-gap` | unset | Maximum active snapshot interval in ms |
| `--max-ack` | unset | 95th percentile of input-to-acknowledgement time in ms |
| `--max-recovery` | unset | Slowest complete recovery in ms. Requires cuts. |
| `--max-loop` | unset | 99th percentile of the event-loop sampling interval in ms |
| `--max-rss` | unset | Peak sampled process resident memory in MiB |
| `--json` | off | Write one JSON object to standard output |

## Use in CI

Measure a baseline on a dedicated runner before setting budgets. These numbers are illustrative. Redirect output to a fresh path when keeping records.

```sh
node cli.mjs soak --rooms 8 --players 4 --seconds 30 --cuts 3 --seed 17 --max-gap 250 --max-ack 150 --max-recovery 1500 --max-loop 60 --max-rss 512 --json > soak-run.json
```

An exit status of **0** means the checks passed. **1** means a runtime check failed or a budget was exceeded. **2** means the arguments were invalid. Inspect `ok` and `errors`. A setup failure can return a partial report. A budget without measurements cannot pass.

Without budgets, failures still include unexpected disconnects, missing observations, roster or snapshot disagreement, lost state, incomplete recovery and server faults or drops. Each client must receive at least two snapshots, observe an acknowledged input during measurement and have a snapshot within the final second. An input backlog of 128 outstanding sends stops the run. Snapshot comparisons retain at most 16 recent ticks per room.

## Read the JSON

| Field | What it measures |
| --- | --- |
| `rooms`, `players`, `clients`, `seed` | Requested room count, players per room, total clients and seed |
| `seconds`, `durationMs` | Requested seconds and measured elapsed milliseconds |
| `snapshots`, `serverFrames` | Client deliveries and server-produced room frames, respectively. One room frame can reach many clients. |
| `inputs`, `comparisons` | Successful binary sends and matching same-tick snapshot comparisons |
| `plannedCuts`, `completedCuts` | Requested failures and fully witnessed recoveries across all rooms |
| `cuts`, `cutsTruncated` | The first 1,024 attempts in time order. Counts and timing distributions cover the whole run. |
| `gapMs` | Time between consecutive snapshots at one client. The interval spanning its own reconnect is excluded. |
| `ackMs` | Time from sending an input until a snapshot reports that exact sequence. A later acknowledgement can supersede earlier inputs. |
| `recoveryMs` | Time from forced termination until every client in the room confirms recovery |
| `loopMs` | Node's event-loop delay histogram at 10 ms resolution. This includes the sampling interval and OS timer granularity. |
| `payload.bytesIn`, `payload.bytesOut` | Hub payload counters during measurement, including control messages. Transport headers are excluded. |
| `server` | Deltas in hub fault, rejection, malformed message, rate-limit and drop counters |
| `resources` | RSS and JS heap before and after measurement, peak sampled RSS, CPU milliseconds and CPU percentage |

Each cut includes 1-based `room` and `player` indices, elapsed `atMs`, `recoveryMs` or null, `offlineWitnesses` and `confirmedBy`. These indices are local to the run. The trace contains no room codes or session credentials. Each timing distribution has `count`, `p50`, `p95`, `p99` and `max`. Empty distributions use null timings. Percentiles use bounded histograms, and values are rounded to 0.001 ms. Active gaps describe completed intervals. Check `completedCuts` as well as the timing percentiles.

## Interpretation

The server, load generator, WebSocket clients and consistency checks share one Node process. CPU percentage sums user and system CPU over elapsed time and can exceed 100% across threads. RSS is sampled at the beginning, every fourth input round and at the end. Brief spikes can be missed. Heap changes can reflect garbage collection.

This workload measures local transport and a small game simulation. It cannot establish production capacity, internet latency, TLS overhead, a game's actual simulation cost or the absence of a memory leak. Compare runs with matching Node versions, machine load, seeds, duration and client counts. For testing your own game's retained fields under simulated latency and packet loss, see [sweep](SWEEP.md). For single-room round trips, see [bench](BENCH.md).

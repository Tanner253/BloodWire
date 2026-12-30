# Multiplayer regression checks

Run a short loopback test from the BloodWire folder with Node 22.14 or newer.

```sh
node tools/bench.mjs
node tools/bench.mjs --clients 8 --seconds 10 --max-rtt 40 --max-gap 120 --json
node tools/bench.mjs --url ws://127.0.0.1:8791/wire --clients 4 --seconds 5
```

The default starts a private shared-state hub, joins four WebSocket clients to one room, measures for five seconds, then shuts down. `--clients` clamps to 1–32. `--seconds` accepts 0.25–300. Use a longer run when evaluating tail latency.

With `--url`, use a development server on this machine. Only 127.0.0.1, [::1] and localhost are allowed. Localhost resolves to 127.0.0.1. Add `--room ABCDEFG` to join a specific test room and inherit its network settings. Otherwise the first client creates a fresh room. In the starter these players can collect pickups and fill open seats. Use a disposable room.

## Read the report

Statistics combine all joined clients over the measurement window. A timing with no samples is null in JSON. The tool sends one update every 50 ms after identifying each client in a snapshot. It uses `sync` for shared state and directional `input` for the arena.

- **RTT** measures application ping to matching pong. Each client sends an additional probe every 250 ms. `--max-rtt` checks the pooled 95th percentile in milliseconds.
- **Snapshot gap** measures elapsed time between consecutive received frames on each client. `--max-gap` checks the longest complete interval in milliseconds.
- **Update to ack** measures the time from sending a sequence number to first receiving that exact acknowledgement in a snapshot. A newer state can supersede an earlier update, so fewer acknowledgements than updates is normal.
- **Payload** counts total application message bytes and aggregate bytes per second in both directions, excluding initial joins and network headers.

The command exits with 0 for success, 1 for connection, measurement or threshold failures, and 2 for invalid arguments. Each joined client must receive two snapshots, a matching pong and an acknowledgement. Custom game adapters need to include `players[].id` and `players[].ack`. Compare runs with the same game, machine, player count and duration.

## Compare binary inputs with JSON

```sh
node tools/input-size.mjs
```

The harness sends the same 3,600 inputs twice using BloodWire's JS WebSocket client and a local receiver with compression disabled. It cycles through idle, four cardinal directions and four diagonals, holding each for 20 updates. A button is down for three of every 60 updates. The receiver checks every sequence number, X and Y axis and button mask against the source.

In the reference run, the compact JSON path used **184,893 bytes** and the Blood path used **43,200 bytes**. The 76.64% reduction describes uncompressed input message bodies for this trace. It excludes headers, snapshots, events, handshakes and control packets. Analog values use signed 8-bit quantization and need not round-trip exactly. The comparison uses digital inputs where the axes are identical after decoding. It is a size comparison, not a speed test.

## Five-minute local run

```sh
node cli.mjs bench --clients 32 --seconds 300 --json
```

On Windows x64 with Node 22.14.0, all 32 clients joined a single shared-state room. The receiver counted 192,000 frames across clients with no reported errors. Pooled application ping p95 was 7.66 ms and the maximum snapshot gap was 90.72 ms. This measures one local process on one machine with a synthetic workload. Shared-state messages use JSON. Do not use these numbers to size an internet service or predict a particular game's frame times.

Raw [payload results](https://github.com/Tanner253/BloodWire/blob/main/verification/input-size.json) and [local run](https://github.com/Tanner253/BloodWire/blob/main/verification/loopback.json) are available in the source repository.

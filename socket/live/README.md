# Reproduce the public WebSocket Close trial

[Interactive replay](https://www.bloodwire.dev/close/) · [Internet observations](https://www.bloodwire.dev/close/internet.json) · [Separate simulated results](https://www.bloodwire.dev/close/sim.json)

We ran the [native Blood 0.0.28 client](../sample/live.blood) on one Windows machine. Three temporary Linux Vercel Sandboxes ran [the server](host.mjs) with Node.js 24.24.0 and ws 8.23.4. Each used a public WSS route through the provider's TLS proxy. Each row represents a fresh connection. The Frankfurt and Tokyo sessions ran concurrently. The table shows medians rounded to whole milliseconds.

| Server region | Connections | Ping to Pong | Close to end | Early snapshots | Finished snapshots |
| --- | ---: | ---: | ---: | ---: | ---: |
| iad1 | 24 | 82 ms | 81 ms | 0/12 | 12/12 |
| fra1 | 24 | 168 ms | 168 ms | 0/12 | 12/12 |
| hnd1 | 24 | 123 ms | 124 ms | 0/12 | 12/12 |

For each of 12 internal splits of a synthetic 1,024-byte binary message, the server sends the first fragment followed by a Ping carrying `tick`. It waits for the matching Pong. In the early case it sends Close 1001 immediately. In the control it sends the final continuation first. Both carry the reason `deploy`. This is an intentional protocol Close. No server restarts or player traffic are involved.

The client checks the Ping, message count, all delivered bytes, clean Close status and reason, and absence of further events. The server checks the Pong and records the returned Close code and reason length. The [verifier](verify.mjs) joins the two observations in order, including the expected split and mode. A mismatch, missing reply, timeout or extra case fails the run.

The server's monotonic clock measures from sending Ping to its Pong callback and from calling `close` to the WebSocket close event. Both measurements include scheduling and proxy overhead. These are observations along three paths from one machine. They cannot establish latency guarantees, game state persistence or capacity.

## Run on your own infrastructure

1. Prepare an isolated disposable host and a separate client machine. Use Node.js 22.14+ on both. From the unpacked kit root on the client, with the Blood 0.0.28 native toolchain installed, run the following. On Windows use `live-check.exe` as the output name.

```sh
blood pkg fetch
blood build receipt.live.main --dev -o live-check
```

2. Set `BLOODWIRE_TEST_KEY` privately on both machines to the same fresh 32 random bytes encoded as 64 lowercase hex characters. Use this one-time test key only. The client uses system roots and the Blood `tls.Unaudited` provider. Use synthetic payloads and an endpoint you control.

3. Put the host's port 4000 behind a TLS proxy that forwards WebSocket upgrades under `/wire/` and GET requests to `/report` including the `X-BloodWire-Test` header. Keep the raw port private. Copy `host.mjs` into an empty directory on the host and run the commands below. The fixture accepts up to 24 unique cases and exits after four minutes.

```sh
npm install --no-save --ignore-scripts ws@8.23.4
node host.mjs
```

4. On the client, set `BLOODWIRE_TEST_URL` to your own public `wss://your-test-host.example/wire` URL. From the kit root, run the command below with your host label and binary path. The verifier fetches the matching HTTPS report and prints JSON only after checking both ends.

```sh
node live/verify.mjs my-region ./live-check
```

5. Stop the host and discard the key after the test. Use a fresh process and key for another sweep. The public replay is static and makes no requests to the retired test servers.

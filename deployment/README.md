# Host a private playtest

Run one trusted game on one Node.js process. Choose [individual join tickets](../TICKETS.md) if you have an account backend. Your backend can authorize one room or allow creation, then give the client a short-lived credential. The host accepts one authentication mode at a time.

The shared-key example below fits a small invited group. Each participant needs the join key and HTTPS address. Give players the key separately from the room link. Anyone with the key can create rooms and join known room codes. The host supports optional [restart recovery](#recover-matches-on-the-same-docker-host). Account storage, revocation and cross-server matchmaking remain application responsibilities.

## Start on loopback

Use the DevKit root, Node 22.14 or newer and a PEM certificate chain with its corresponding unencrypted PEM key. Choose a certificate valid for the address players actually visit and trusted by their devices. Keep credential files outside the project, public assets and build context. Grant only the server account read access. Never disable certificate verification on player devices.

This PowerShell example assumes `C:\PlaytestSecrets` is a private directory containing an existing certificate valid for `localhost`. The Node command creates a new random join key once. It refuses to overwrite an existing file and prints no secret.

```powershell
$env:BLOODWIRE_JOIN_KEY_FILE = 'C:\PlaytestSecrets\join-key'
node -e "require('node:fs').writeFileSync(process.env.BLOODWIRE_JOIN_KEY_FILE,require('node:crypto').randomBytes(32).toString('base64url'),{flag:'wx', mode:0o600})"
node cli.mjs host template --public --origin https://localhost:9443 --cert C:\PlaytestSecrets\chain.pem --key C:\PlaytestSecrets\server.key
```

Visit `https://localhost:9443/`, supply the join key and create a room. The second player opens the invite and enters the same key. If the certificate is valid only for a private DNS name, configure that name with `--origin` and use the matching HTTPS address. Without `--public`, only the WebSocket service and operational endpoints are available.

The default listener is `127.0.0.1:9443`. To invite another device, choose a **specific private interface**, permit that port only from the intended network and use the exact external HTTPS origin without a path or trailing slash. A non-loopback bind requires `--origin`. For example, if private DNS points `play.example.org` at `192.168.10.20` and your certificate covers that name, add `--bind 192.168.10.20 --origin https://play.example.org:9443` in place of the loopback origin. Verify the host header and origin survive any intermediary. The host itself always expects TLS.

### Join from a custom client

The browser SDK sends the credential in the encrypted join message. Use a runtime prompt or another secure source. Do not embed it in a build, URL, log, analytics event or recording.

```js
import { connectGame } from 'bloodwire'

export function join(room, keyEnteredByPlayer) {
  return connectGame({
    url: 'wss://play.example.org:9443/wire',
    auth: keyEnteredByPlayer,
    room,
  })
}
```

Browser origins must match the host exactly. Native clients may omit Origin. Their first WebSocket text message must contain `type: "join"`, a string `auth`, a player `name`, and `room` (empty string creates a new room). Include the key on reconnect along with the in-memory resume token. The key is checked before creating or joining a room.

For a private transform relay, replace `template --public` with `--presence`. The relay loads no game or web page. Browser clients need a same-origin frontend that forwards `/wire` over TLS. A native client can use the WSS endpoint directly. Both modes support [per-player tickets](../TICKETS.md).

### What the server exposes

- TLS 1.2 or later is required. `BLOODWIRE_JOIN_KEY_FILE` or `BLOODWIRE_JOIN_KEY` supplies a 32–256 character printable ASCII string without spaces. Use only one source. File input permits one final newline. Use a generated token, preferably through a protected file.
- `--public` makes **all supported assets in public/** readable before login, including browser code and shared movement rules. Review the directory. Serve only files intended for participants and visitors. The host also serves the five browser SDK assets and `/bloodwire/host.json`. It does not register pin, recording, inspector or game administration endpoints. Server-side `game.mjs` stays outside the served tree.
- Assets are preloaded at startup. There are limits of 16 MiB per file, 64 MiB total, 1,024 files including the SDK and eight nested directories. Use ordinary files and simple ASCII filenames. Keep symlinks, hardlinks, secrets, data exports and backups out of public assets.
- Game rules are trusted Node.js code with the permissions of the process. Validate all game actions. The game also decides what player and world data is replicated. Keep personal or administrative information out of snapshots.

## Operating limits

The defaults are eight rooms and 32 simultaneous WebSocket clients. Override with `--max-rooms` (1–64) and `--max-clients` (1–256). Each game defines its own room capacity. Maximum settings are ceilings, not performance guarantees. The host limits WebSocket upgrades to a burst of twice the client limit (minimum 32) followed by 10 per second across the process. Initial joins expire after five seconds. The hub bounds message size, message rate and queues. A busy game can still block the simulation clock. Restrict network access and monitor the host.

| Request | Result |
| --- | --- |
| `GET /health` | 200 while the host is healthy, 503 after a checkpoint write failure |
| `GET /ready` | 200 with free WebSocket capacity, 503 at the client cap, during drain or after a checkpoint failure. A specific room may still be full or waiting for returning players. |
| `GET /metrics` | Disabled by default. Set a **different** `BLOODWIRE_METRICS_KEY_FILE` or `BLOODWIRE_METRICS_KEY` and supply it as a bearer token over TLS. Returns numeric counters only. |

Monitor clients, reserved seats, rejected connections, auth denials, faults, dropped frames and buffered bytes. Keep request headers and WebSocket payloads out of external logs. Restart to rotate keys, renew certificates or replace assets.

## Let active matches finish before a restart

Add `--drain-ms 30000` to either `host` command for a 30-second window. The setting accepts whole milliseconds from 0 to 3600000. The CLI default of 0 starts shutdown immediately. The Compose example enables 30 seconds and allows 40 seconds before forced termination. When changing either value, leave at least five seconds beyond the window for socket cleanup.

1. Send SIGTERM to the Node process on Unix or press Ctrl+C in its terminal. A second signal ends the wait early. There is no HTTP shutdown route.
2. While matches remain, `/ready` returns 503 and `/health` stays at 200. Use `/ready` for new traffic and `/health` for liveness. Authenticated metrics show `draining: 1` and `drainRemainingMs`. Keep existing WebSocket connections open.
3. Existing players continue to send inputs and receive snapshots. The host checks admission on the join message, including sockets opened before the signal. It rejects new rooms, fresh seats in existing rooms and attempts to displace a connected seat. A disconnected player can reclaim a held seat with the original credentials, room and resume token within the usual 4.5-second grace period and before the deadline. Reconnects still need spare connection capacity and a route to the original process. A proxy that drops all routes on failed readiness will prevent them.
4. The host shuts down once all human players and reservations are gone. Bots and sockets awaiting a join cannot prolong the wait. At the deadline it closes remaining WebSockets with code 1001, even mid-match. A room stays active while humans remain connected, regardless of in-game victory conditions. Without recovery enabled, in-memory matches end at restart.

When embedding `attachGame`, call `await hub.drain(30000)` before closing your own HTTP(S) server. The hub default is 30 seconds. Calls share the first deadline and `hub.close()` ends the wait early. The private `startHost({..., drainMs: 30000})` wrapper exposes `await app.drain()` to close both the hub and its listener. Its default window matches the CLI. Calling `app.close()` starts immediate shutdown.

## Container example

Run these commands from the DevKit root with Docker Compose v2 using Linux containers. The example builds the bundled template. The Dockerfile and its companion ignore file explicitly select runtime code. Update both lists together if you change the game or add assets.

The supplied Compose configuration uses the shared key. For ticket mode, replace `BLOODWIRE_JOIN_KEY_FILE` with `BLOODWIRE_TICKET_KEY_FILE` in the service environment and point the mounted secret at a dedicated ticket signing key. Never distribute that key to players.

```powershell
$env:PLAY_CERT = 'C:\PlaytestSecrets\chain.pem'
$env:PLAY_TLS_KEY = 'C:\PlaytestSecrets\server.key'
$env:PLAY_JOIN_KEY_FILE = 'C:\PlaytestSecrets\join-key'
docker compose -f deployment/compose.yaml config --quiet
docker compose -f deployment/compose.yaml up --build
```

The private key and join key are mounted as files at runtime. Ensure the unprivileged `node` user can read them in the container. On Linux, check the bind-mounted file permissions for the container UID. Resolve permission errors without making secrets world-readable. The service uses a read-only root filesystem, drops Linux capabilities and limits memory, CPU and process count.

The container listens on its own network. Docker publishes the port to **host loopback only** by default. Set `PLAY_BIND_IP` to a private host interface and `PLAY_ORIGIN` to its certificate-covered HTTPS origin to share within a trusted network. The local default is `https://localhost:9443`. Stop with `docker compose -f deployment/compose.yaml down`.

## Recover matches on the same Docker host

For the authoritative template, use the recovery overlay **instead of the base launch**. Keep the three `PLAY_*` file settings above and create a separate server-only key once. Store it outside the repository with the other secrets. The command refuses to replace an existing key.

```powershell
$env:PLAY_RECOVERY_KEY_FILE = 'C:\PlaytestSecrets\recovery-key'
node -e "require('node:fs').writeFileSync(process.env.PLAY_RECOVERY_KEY_FILE,require('node:crypto').randomBytes(32).toString('base64url'),{flag:'wx',mode:0o600})"
```

Use the same Docker host, project name, endpoint, secret files and compatible game version on every restart. The overlay keeps the read-only root filesystem and unprivileged `node` user. A local named volume called `matches` holds the owner-only recovery directory. Keep one writer per volume and avoid `down -v`, which deletes it.

```powershell
$env:PLAY_GAME_VERSION = 'template-v1'
$play = @('-p','bloodwire-playtest','-f','deployment/compose.yaml','-f','deployment/recovery.yaml')
docker compose @play config --quiet
docker compose @play up -d --build --wait
docker compose @play exec -T playtest node deployment/health.mjs
docker compose @play exec -T playtest id -u
```

Verify the UID is nonzero. Join with two clients, earn a point, and keep both tabs open. Run `docker compose @play restart playtest` and check `docker compose @play ps`. Both clients should reconnect with the same seats and score. Reloading a tab discards its in-memory resume token. Before a long shutdown, close all game tabs and let their 4.5-second reservations expire so the host clears the finished match. Then run `docker compose @play down` to keep the volume.

The overlay sets the drain window to zero so a planned restart saves and stops immediately. Active seats get 30 seconds to return by default (`PLAY_REJOIN_MS`, 1000–120000). A restored room pauses until its pending seats return or expire. Existing disconnected reservations keep their earlier deadlines. The host may report ready while a particular room waits.

Encrypted checkpoints use synchronous local disk writes and have a 16 MiB limit. An active checkpoint older than two minutes, an incompatible version, a wrong key or corruption blocks startup. Preserve the volume and inspect `docker compose @play logs playtest` before retrying. A failed write makes both probes return 503 and stops gameplay. The overlay retries nonzero process exits up to three times. An unhealthy process that is still running needs operator attention. Recovery cannot replace a lost disk or detect rollback to an older valid checkpoint.

## Verify

Run `node --test tests/host.test.mjs tests/drain.test.mjs tests/recovery-store.test.mjs tests/restart.test.mjs`. TLS tests use a temporary loopback-only certificate and verify real WebSocket admission, movement, isolation, readiness, reconnects and shutdown. Unix runs send SIGTERM to a child host. Windows runs invoke the same handlers inside the child. Provide OpenSSL 1.1.1+ on PATH or set `OPENSSL` to its executable. Git for Windows’ bundled OpenSSL is also detected. Check for skipped tests if OpenSSL is missing. The staging test runs the Dockerfile’s file set directly with Node. Verify image build, secret permissions and container health separately on your deployment machine.

Further reading covers [WebSocket origin and credential handling](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html), [Node.js HTTPS](https://nodejs.org/docs/latest-v22.x/api/https.html), and [Compose secret mounts](https://docs.docker.com/compose/how-tos/use-secrets/).

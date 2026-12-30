# Host a private playtest

Run one trusted game on one Node.js process. Choose [individual join tickets](../TICKETS.md) if you have an account backend. Your backend can authorize one room or allow creation, then give the client a short-lived credential. The host accepts one authentication mode at a time.

The shared-key example below fits a small invited group. Each participant needs the join key and HTTPS address. Give players the key separately from the room link. Anyone with the key can create rooms and join known room codes. Neither mode supplies an account database, revocation list, persistence or cross-server matchmaking.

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
| `GET /health` | 200 when the HTTPS listener responds |
| `GET /ready` | 200 with free WebSocket capacity, 503 at the client cap. A specific room may still be full. |
| `GET /metrics` | Disabled by default. Set a **different** `BLOODWIRE_METRICS_KEY_FILE` or `BLOODWIRE_METRICS_KEY` and supply it as a bearer token over TLS. Returns numeric counters only. |

Monitor clients, reserved seats, rejected connections, auth denials, faults, dropped frames and buffered bytes. The host does not save matches. Keep request headers and WebSocket payloads out of external logs. Ctrl+C or SIGTERM stops admissions and closes sockets. Allow at least five seconds before a forced stop. Restart to rotate keys, renew certificates or replace assets. In-memory matches end at restart.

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

### Verify

Run `node --test tests/host.test.mjs`. TLS tests use a temporary loopback-only certificate and verify real WebSocket admission, movement, isolation and shutdown. Provide OpenSSL 1.1.1+ on PATH or set `OPENSSL` to its executable. Git for Windows’ bundled OpenSSL is also detected. Check for skipped tests if OpenSSL is missing. The staging test runs the Dockerfile’s file set directly with Node. Verify image build, secret permissions and container health separately on your deployment machine.

Further reading covers [WebSocket origin and credential handling](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html), [Node.js HTTPS](https://nodejs.org/docs/latest-v22.x/api/https.html), and [Compose secret mounts](https://docs.docker.com/compose/how-tos/use-secrets/).

# Issue one ticket per player

Use ticket mode when your account service already authenticates users. Your backend authorizes one account to **create one room** or **join one existing room**. The game accepts the resulting ticket in the existing WebSocket `auth` field. Players never need the signing key. For a group sharing a single invitation key, the [shared-key setup](deployment/README.md) still works.

## Configure the two trusted services

Use a separate random signing key for each host. Provision the same key to the game host and its trusted account backend. Allow only their service accounts to read it. Keep it outside the project, public assets, browser builds and container image. Use a secret manager or a protected file. The host accepts 32–256 printable ASCII characters without spaces and permits one final newline in the file.

This PowerShell example requires a private directory and a valid TLS certificate as described in the [deployment guide](deployment/README.md). The generation command refuses to overwrite an existing key. Run it once.

```powershell
$env:BLOODWIRE_TICKET_KEY_FILE = 'C:\PlaytestSecrets\ticket-key'
node -e "require('node:fs').writeFileSync(process.env.BLOODWIRE_TICKET_KEY_FILE,require('node:crypto').randomBytes(32).toString('base64url'),{flag:'wx',mode:0o600})"
node cli.mjs host template --public --origin https://localhost:9443 --cert C:\PlaytestSecrets\chain.pem --key C:\PlaytestSecrets\server.key
```

Alternatively set `BLOODWIRE_TICKET_KEY` directly in the process environment. Choose a single source. The host refuses to start if a shared `BLOODWIRE_JOIN_KEY` or its file variant is also configured. Give monitoring a separate key.

Start the game host **before** issuing tickets. Synchronize service clocks. The host rejects issue timestamps earlier than its current verifier start or more than two seconds into the future.

## Issue after login

This Node.js helper belongs in your account backend. The example expects your authenticated session to supply a stable internal string ID. Your matchmaking or access policy must independently authorize room creation or membership. Never accept the account ID or permission decision from the request body.

```js
import { readFile } from 'node:fs/promises'
import { createTicketIssuer } from 'bloodwire/tickets'

const secret = (await readFile(process.env.BLOODWIRE_TICKET_KEY_FILE, 'utf8'))
  .replace(/\r?\n$/, '')
const issue = createTicketIssuer({ secret })

export async function playerTicket(session, room, canEnter) {
  if (!session?.userId || await canEnter(session.userId, room) !== true) {
    throw Error('Access denied')
  }
  return issue({ userId: session.userId, room, ttlSeconds: 60 })
}
```

| Field | Value |
| --- | --- |
| `userId` | Nonempty, stable account ID of at most 256 UTF-8 bytes. No leading or trailing whitespace. |
| `room` | Pass `''` explicitly for permission to create. To join, pass the exact uppercase seven-character code issued by the host. |
| `ttlSeconds` | Integer from 1 through 300, default 60. Applies to initial admission. |

Return the string to that user through your authenticated HTTPS API with `Cache-Control: no-store`. Enforce your normal authorization, rate limits and CSRF protections. BloodWire exposes no public ticket issuance route. Anyone who obtains an unused ticket can present it first. Keep it out of logs and links. [OWASP WebSocket guidance](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html)

## Join with the normal SDK

Pass only the ticket and the matching room decision. The default browser URL uses the current host. To create, pass `''` as the room. Once created, give other players the room code. Each must obtain their own ticket for that code.

```js
import { connectGame } from 'bloodwire'

export async function enter(room, ticket) {
  return connectGame({ room, auth: ticket })
}
```

The hosted starter's key prompt also accepts the individual ticket. A custom client sends it as `auth` in its first join message over WSS. Keep the ticket and returned seat token in memory. If your game uses `host --presence`, the same policy applies to `connectPresence`. Native clients can connect directly. Browsers require an exact matching HTTPS origin. The presence host serves no pages, so a browser deployment needs a same-origin frontend that forwards `/wire` over TLS and preserves the Host and Origin headers.

## Session behavior and limits

- A successful join consumes the ticket. A full or unavailable room does not. Each account may hold one live or reserved seat per host across all rooms. The server sends a generic denial on credential failure.
- On disconnect the host reserves the seat for 4.5 seconds. The existing SDK sends the original ticket and private seat token back to the same room. Both are required, even if the initial admission deadline has passed. A second connection cannot take over a live seat. If the original connection is still considered live, the resume can fail. After reservation expiry obtain a new ticket and start a fresh client.
- Signing uses [Node.js HMAC-SHA-256](https://nodejs.org/docs/latest-v22.x/api/crypto.html). The ticket contains a stable pseudonymous account tag, random nonce, scope and timing. Anyone with the ticket can read these fields and link tickets under the same key. The raw account ID stays on the account backend. The game receives ordinary player IDs and display names. Never use client-selected names for permissions.
- One host process tracks at most 4,096 unexpired consumed tickets in RAM. At that limit new admissions fail closed until entries expire. The host never evicts an unexpired entry to make space. Multiple independent replicas do not share reservations or replay state. Never reuse the key across replicas or between a game and a presence host.
- Ticket expiry leaves established sessions running. The host has no account logout callback or immediate per-user revocation. With [restart recovery](RESTART.md), the host checkpoints occupied permits and spent tickets alongside the match. Keep the signing key stable across compatible restarts. To invalidate all credentials, stop both services, retire the old checkpoint and rotate the signing key. This ends the matches. Use your own session infrastructure if you need distributed admission or live revocation.

## Verify

Run `node --test tests/tickets.test.mjs tests/host.test.mjs` from a source checkout or DevKit with dependencies installed. The TLS tests require OpenSSL 1.1.1 or later and use ephemeral loopback listeners. They exercise valid admissions, duplicate and expired tickets, wrong-room requests, concurrent reuse, seat recovery and reservation expiry.

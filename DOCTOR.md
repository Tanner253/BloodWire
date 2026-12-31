# Check your BloodWire installation

Use `doctor` before starting a game or when two local players cannot connect. It runs on Node 22.14.0 or later using the compiled Blood core included with the package. No browser, Blood compiler or account is required.

| Where you are | Command |
| --- | --- |
| Repository or extracted DevKit root | `node cli.mjs doctor` |
| Project with a local npm installation | `node node_modules/bloodwire/cli.mjs doctor` |
| Shell with the CLI on PATH | `bloodwire doctor` |

A successful run ends with **Ready for local multiplayer.** To check the file layout of a web game as well, add its directory.

```sh
bloodwire doctor my-game
bloodwire doctor my-game --json
```

The optional directory check looks for nonempty `game.mjs` and `public/index.html` files. It also reports whether `playtest.mjs` exists. It only checks metadata. It never imports files from the selected directory. For a native-only game without a web frontend, omit the directory. To exercise your own trusted game rules, use `bloodwire playtest my-game` separately.

## What runs

- Load the installed package metadata and `ws` server dependency. Check the starter and SDK files, then encode and decode a 12-byte input with `web/wirecore.wasm`.
- Run the **bundled starter** on a temporary port at `127.0.0.1`. Two web SDK clients join the same room over real WebSockets, send binary inputs and observe a server-awarded point.
- Disconnect the scoring player. The other player must see the seat go offline. The first client reconnects automatically to the same seat. Both clients must see the point and a fresh input acknowledgment.

The check closes its clients and server when done. It ignores `PORT`, keeps LAN access, development controls and pin routes disabled, and writes no project files or recordings. It does not test a fixed port, a remote deployment, TLS certificates, graphics or engine integrations.

## Fix a failed check

| Check | Next step |
| --- | --- |
| `runtime` | Check `node --version` in the same shell. Use Node 22.14.0 or later with WebSocket and WebAssembly enabled. |
| `package`, `transport`, `core`, `starter` | Extract the complete DevKit including `node_modules`, or reinstall the same npm package. In a source checkout restore missing tracked files and use `npm ci` for dependencies. |
| `project` | Select the web project root containing `game.mjs` and `public/`. For a fresh starter run `bloodwire init my-game` in a parent directory. |
| `loopback`, `players` | Check whether Node can bind and connect to a local ephemeral port. Verify that the bundled starter game and SDK came from the same release. |
| `reconnect` | Retry without debugger pauses or sleep. If the failure repeats, check the original starter with `bloodwire playtest template` from the DevKit or repository root. |

## Automation

`--json` writes one JSON object to stdout. A diagnostic run includes `ok`, `version`, `node` and `checks`. Each check has an `id`, a `status` of `pass`, `fail` or `skip`, and a human-readable `message`. Failures include `fix`. A broken installation can skip dependent network checks. A web project layout error still lets the installation test finish.

Exit code 0 means success, 1 means a failed check, and 2 means invalid arguments. For argument errors the JSON contains `ok: false` and `error`. Reports omit absolute paths, credentials, room codes and resume tokens.

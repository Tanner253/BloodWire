# Native Blood client

The [bloodwire package](client/client.blood) connects directly to the same room as browser and engine clients. Movement uses the [12-byte wirecore v1 format](../../wirecore/PROTOCOL.md) when the host advertises `binaryInput: true` in its welcome message. A missing, false or unrecognized flag keeps movement in JSON. Joins, actions and server messages always use JSON. The [sample pilot](sample/main.blood) is a separate package, so a native game can import the client without including the demo.

## Run the pilot

Use [the native build prerequisites](../../BUILD.md) and Blood 0.0.28. The build script resolves the compiler using BloodWire's existing toolchain configuration. Run from the BloodWire root.

```powershell
node adapters/blood/build.mjs
node adapters/blood/smoke.mjs
```

The first command fetches the locked packages, checks source, runs the linter and native tests, then builds `adapters/blood/bloodwire.exe` on Windows or `adapters/blood/bloodwire` elsewhere. The second starts a temporary loopback server using the template game. Four native processes create and join one room. The test prints their first four-player roster and checks that the server received binary movement from every client. It verifies movement acknowledgments, a scoring event and JSON fallback against a separate local legacy host.

Blood 0.0.28 requires workspace members inside the workspace directory. The build script copies the canonical package from [wirecore](../../wirecore) to `.cache/wirecore` under this directory before invoking Blood. Run it once before calling `blood check` directly, and again when wirecore changes. Edit only the original source. Both native and Wasm clients use the same `wirecore.encode` function.

To create a room on a running local game server, then join it from another terminal, replace `ABCD234` with the code printed on the first line.

```powershell
.\adapters\blood\bloodwire.exe - 8791 Amber 1200
.\adapters\blood\bloodwire.exe ABCD234 8791 Blue 120
```

All four arguments are optional. Defaults are create a room, port 8791, name Blood, and 80 snapshots. At the template's 20 snapshots per second, 1200 snapshots last about a minute. The pilot sends a dash, changes direction every 30 fresh snapshots and stops on the final snapshot. A larger roster prints every player's public identity, position and score at one shared tick.

## Use the package in your game

Use this directory as a workspace, keeping the `client` member. Copy `sample/package.blood` into your own member and change the package name and entry point. Add that member to `workspace.blood`. The dependency list and workspace grants provide the capabilities required by Blood's HTTP package. The included sample already demonstrates this arrangement.

The following function can replace the pilot's update loop. It waits for one welcome and then sends rightward input each time a snapshot arrives. The caller owns the connection.

```blood
namespace pilot

priv fn follow(mut client: bloodwire.Client, room: str)
    needs { std.sys.Net, std.sys.Poll, std.sys.Clock, std.sys.Random }
    fails { bloodwire.Error } {
    client.join(room, "Nova")?
    loop {
        let message = client.receive(2000)?
        if message is .Welcome { .. } {
            client.action("dash")?
        } else if message is .Snapshot(frame) {
            client.input(1.0, 0.0, 0)?
            if frame.tick > 600 { break }
        } else if message is .Closed || message is .Timeout || message is .Rejected(_) {
            break
        }
    }
}
```

Open with `bloodwire.connect("ws://127.0.0.1:8791/wire")`. Always consume the linear client with `client.close()`, including after the loop fails. The [pilot main function](sample/main.blood) shows how to catch failures before close.

| Operation | Behavior |
| --- | --- |
| `client.create(name)` | Ask the server to allocate a room. |
| `client.join(room, name)` | Join by room code. An empty code creates a room. |
| `client.join_with(room, name, auth)` | Send an application-defined JSON value to the server's authorize callback. |
| `client.uses_binary()` | Return whether the welcome enabled wirecore v1 movement. |
| `client.input(x, y, buttons)` | Send finite axes in [−1, 1], a 16-bit button mask and a sequence number. Return the sequence number after a successful write. Binary movement rounds axes to the nearest 1/127. |
| `client.action(name)` | Send a reliable action with an empty object. |
| `client.action_with(name, data)` | Send a typed payload implementing `std.Json`. Use `@derive(std.Json)` on a struct. |
| `client.receive(timeout_ms)` | Wait for the next message, returning `.Timeout` when the deadline passes. |
| `client.close()` | Send a normal close and release the socket. |

Use `.Welcome { room, id, owner }` to identify the local player. Ignore earlier snapshots when network simulation reorders ticks. The frame in `.Snapshot(frame)` has `tick`, `players` and the complete `json` for custom world data. Every player has `id`, `name`, `x`, `y`, `score`, `ack` and `connected`. Missing numeric game fields default to zero. For `.Event { name, data, tick }`, `data` is the original JSON value as text. Decode custom data with `std.json.Cursor.new(data)`. Handle `.Rejected(reason)`, `.Timeout`, and `.Closed` separately. Unrecognized notifications yield `.Other`.

The client uses blocking calls with deadlines. Run receives in a networking task if your render loop must stay responsive. Send periodic input while a control is held and send zeroes when released. The server expires old held input.

This client uses numeric IP addresses and plaintext `ws://` for local or trusted LAN testing. Keep credentials off this transport. It does not reconnect automatically or persist session tokens. Open a fresh connection to join again.

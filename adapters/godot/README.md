# BloodWire for Godot 4

Use **BloodWirePresence** to show other players in your existing 3D scene. Use **BloodWire.gd** directly for an authoritative game like Spark Rush. Both are plain Godot nodes with no addon dependencies. Run commands from the BloodWire DevKit root with Node.js 22.14 or newer. Run `npm ci` first for a [source checkout](https://github.com/Tanner253/BloodWire/tree/main).

## Share an existing 3D player

1. Start `node cli.mjs presence`. Open [the local transform inspector](http://127.0.0.1:8792/) and keep that tab open. Copy the room code shown above the sliders.
2. Copy `BloodWire.gd` and `BloodWirePresence.gd` into the same folder in your project. Add a plain **Node** child to your existing **Node3D** player. Attach `BloodWirePresence.gd` to the child. Keep your existing controller on the player.
3. In the Inspector, set **Room** to the code, **Player Name** to your display name and **Server Url** to `ws://127.0.0.1:8792/wire`. The parent supplies the transform unless you assign **Local Player** explicitly.
4. Run the scene. Drag **x** in the browser to move the remote block away from the origin. Move your existing player and check its coordinates under **Other Players**. Leave **Room** empty to create a new room and read its code in Output.
5. Optionally drag a visual-only `.tscn` onto **Remote Scene**. Use a Node3D root facing local −Z. Leave out scripts, cameras, collision and input handling. Adjust **Send Hz** and **Smoothing** to tune updates. Higher smoothing values follow targets faster.

The component publishes global position and yaw at up to 20 Hz by default. Remote views interpolate to new transforms and disappear on disconnect. The wire format uses metres, +Y up, +Z forward and degrees toward +X. The adapter converts Godot’s Z and yaw automatically. With the browser set to `z = 3` and `yaw = 45`, expect the block at Godot Z −3 with Y rotation −45°.

This alpha relay trusts client positions. Scale, pitch, roll, animation, physics and scoring stay in your game. Use authoritative server rules for hit detection and rewards.

## Play Spark Rush

![Four players sharing the Spark Rush arena in Godot](spark-rush.png)

Run `node cli.mjs dev template`. Visit [Spark Rush](http://127.0.0.1:8791/) and replace `ABCD234` below with your browser room code. Use your Godot executable in place of `godot` as needed. Keep the double dash before the game arguments.

```powershell
godot --path adapters/godot -- --room ABCD234 --port 8791 --name Blue
```

Opening `project.godot` in Godot 4.5.1 and running the scene creates a new room. You can also omit `--room` to create one. The default host is `127.0.0.1`. Supply `--host 192.168.1.10` for a server started with `--lan` on a trusted private network.

Use WASD, arrows or drag to move. Press **Space** or click **Dash** to boost. Collect 12 sparks to win. Space starts another round. The server decides movement and scoring. The sample renders server snapshots.

Press **F9** during a local development match, type a note and press **Enter**. Escape cancels. Run `node tools/pins.mjs` at the DevKit root for the template, or in a project created by `bloodwire init`. Open the printed link for a frozen frame. To verify server rules across multiple ticks, start the match with `node cli.mjs dev template --record round.bwr`, stop with Ctrl+C and run `node cli.mjs replay round.bwr --game template`.

## Join a private host

Follow [private deployment](../../deployment/README.md). For a private 3D relay, choose `host --presence`, set **Server Url** to the trusted `wss://` endpoint and enable **Use Environment Key**. Leave that option off for local development. For a hosted Spark Rush game, supply `--tls --host play.example.org --port 9443` after the double dash. In both cases provide `BLOODWIRE_JOIN_KEY` in the Godot process environment at launch. Use a trusted endpoint with a certificate covering its hostname. Keep the key out of source, arguments and URLs. The local inspector and F9 storage are unavailable on the private host.

## Use the adapter directly

```gdscript
extends Node

var wire := preload("res://BloodWire.gd").new()

func _ready() -> void:
    add_child(wire)
    wire.welcome.connect(func(msg): print("Room ", msg.room))
    wire.frame.connect(func(msg): print(msg.tick, " ", msg.players.size()))
    wire.event.connect(func(msg): print(msg.name, " ", msg.data))
    wire.error.connect(func(message): push_warning(message))
    wire.join("ws://127.0.0.1:8791/wire", "", "Blue")
```

- Call `wire.send_input(x, y, buttons)` about 30 times a second while playing. Axes range from −1 to 1. Send zeros on release. Use `wire.action("dash")` for a discrete command.
- For a presence connection, call `wire.sync({"x":x, "y":y, "z":z, "yaw":yaw})` in wire coordinates. Each call replaces the whole state. Both movement and sync calls return an increasing sequence number, or zero if unsent. The corresponding snapshot field is `ack`.
- Pass an optional fourth argument to `wire.join` for a private join key over WSS. Read `wire.id`, `wire.room`, `wire.is_host` and `wire.status` or listen to `status_changed`. The client retains its reconnect token in memory and strips it from the welcome signal. Server rejections stop retries. Call `wire.leave()` to disconnect.

## Headless check

For a 3D relay check, run `node adapters/godot/presence-check.mjs` with a licensed Unity Editor and Godot installed. See [verification](../../VERIFY.md) for the executable settings.

For a Spark Rush game, run the following command against its local server.

```powershell
godot --headless --path adapters/godot -- --smoke --room ABCD234 --port 8791
```

This test targets the Spark Rush server. In about nine seconds it joins, moves, dashes, checks input acknowledgements and verifies the cooldown. It prints one `ROSTER` line per player at each new peak player count and returns a nonzero exit code on failure. Join a room with three connected players for the four-player check.

# BloodWire for Unity

Use **BloodWirePresence** to share a player in your existing 3D scene, or import **Arena** for a server-controlled Spark Rush match. This local UPM package targets Unity desktop. Run commands from the BloodWire DevKit root with Node.js 22.14 or newer. Run `npm ci` first for a [source checkout](https://github.com/Tanner253/BloodWire/tree/main).

In Unity Package Manager, choose **Install package from disk** or **Add package from disk**. Select `adapters/unity/package.json`. Unity resolves its official Newtonsoft JSON package from the registry or cache.

## Share an existing 3D player

1. Run `node cli.mjs presence`. Open [the local transform inspector](http://127.0.0.1:8792/), leave it running and copy the room code above the sliders.
2. Select your existing player and choose **Add Component → Blood Wire Presence**. Search for `BloodWirePresence` if needed. Keep the existing movement controller. The component reads this GameObject’s transform unless you assign **Local Player**.
3. Set **Room** to the code, **Player Name** to your display name and **Server Url** to `ws://127.0.0.1:8792/wire`. Enter Play Mode. Drag **x** in the browser to move the remote block away from the origin. Move the local player and check **Other Players** in the inspector page.
4. Optionally drag a visual-only prefab asset onto **Remote Prefab**. The model should face local +Z. Omit scripts, cameras and physics. Without a prefab the component creates a simple block. Adjust **Send Hz** and **Smoothing** to tune updates. Higher smoothing values follow targets faster.

To create a room from Unity, leave **Room** blank. The new code appears in the Console and Inspector during Play Mode. Give that code to a second client on the same relay.

The component publishes world position and yaw at up to 20 Hz by default. Wire coordinates use metres, +Y up, +Z forward and yaw in degrees toward +X. Godot converts Z and yaw automatically. Remote visuals interpolate and disappear on disconnect. The relay trusts client positions. Scale, pitch, roll, animation and physics stay local. Use server rules for hit detection and rewards.

## Play Spark Rush

1. Run `node cli.mjs dev template`. Open [Spark Rush](http://127.0.0.1:8791/) to get a room code.
2. In Package Manager, open **BloodWire Client → Samples** and import **Arena**. Add **BloodWireArena** to an empty GameObject. No prefab, Canvas, input asset or camera script is required.
3. Set **Server Url** to `ws://127.0.0.1:8791/wire`. Enter the browser code in **Room** or leave the field blank to create a new room. Enter Play Mode with the Game view focused.
4. Move with WASD or arrows, press **Space** to dash and click **Copy** to share the code. **Leave** lets you switch rooms. The sample renders server snapshots.

On a loopback development server, press **F9**, type a note and press **Enter**. The sample saves a picture and displayed frame while the game continues. Run `node tools/pins.mjs` in the DevKit root for the template, or in your generated game folder. To replay server logic, start with `node cli.mjs dev template --record round.bwr`, play, stop with Ctrl+C and run `node cli.mjs replay round.bwr --game template`.

## Join a private host

Follow [private deployment](../../deployment/README.md). Use `host --presence` for the 3D component or `host template` for Arena. Set **Server Url** to the trusted WSS endpoint, such as `wss://play.example.org:9443/wire`. Supply `BLOODWIRE_JOIN_KEY` in the Unity process environment before launching the Editor or player. On **BloodWirePresence**, enable **Use Environment Key** only for that trusted relay. It defaults to off. Arena reads the key when its URL uses WSS. Keep keys out of scenes, prefabs, URLs and logs. The private host offers neither the local inspector nor F9 storage.

## Use the client directly

Call `Pump()` once per Update. It advances socket work and dispatches events on that thread. A client belongs to one thread. In projects with an assembly definition, reference `BloodWire.Client` and ensure `Newtonsoft.Json.dll` is available.

```csharp
using BloodWire;
using UnityEngine;

public sealed class GameLink : MonoBehaviour
{
    readonly WireClient client = new WireClient();

    void Start()
    {
        client.Welcome += message => Debug.Log("Room " + client.Room);
        client.Frame += state => Debug.Log("Tick " + state["tick"]);
        client.Error += message => Debug.LogError(message);
        client.Connect("ws://127.0.0.1:8791/wire", "", "Unity");
    }

    void Update() => client.Pump();
    void OnDestroy() => client.Dispose();
}
```

- Call `client.Input(x, y, buttons)` at 30–60 Hz for server movement. Axes are clamped to −1 through 1. The optional button mask is 16 bits. Use `client.Action("dash")` for a discrete request with an optional `JObject` payload.
- For a presence connection, send `client.Sync(new JObject { ["x"] = x, ["y"] = y, ["z"] = z, ["yaw"] = yaw })`. This replaces your complete state. `Input` and `Sync` return the queued sequence or zero if unsent. The corresponding snapshot field is `ack`.
- `Welcome`, `Frame` and `GameEvent` expose JSON objects. `Status` and `Error` expose strings. Read `Online`, `Room`, `Id` and `Owner` for session state.
- An optional fourth argument to `Connect` carries the join key over WSS. Reconnect preserves the room and private in-memory token while the server holds the seat. An expired reservation may produce a new player ID. `Close()` stops retries and discards the session. Server rejections stop retries.

## Verification and limits

The package targets Unity 2022.3+ with .NET Standard 2.1 on desktop. **Unity Editor 6000.6.4f1** passed a headless Play Mode test using `node tools/unity-playmode.mjs`. The script creates a separate project, imports the package and Arena source, starts a real loopback server and checks movement, acknowledgements and scoring inside Play Mode. Set `UNITY_EDITOR` to the licensed Editor executable for a nondefault installation. Interactive UI, exported players, mobile, consoles and IL2CPP are outside that check. WebGL requires a browser transport.

Run `node adapters/godot/presence-check.mjs` with Godot 4.5.1 and Unity Editor 6000.6.4f1 for a separate [3D presence check](../../VERIFY.md). It verifies movement, smoothing, heading and remote despawn across both engines.

The separate Windows Mono harness compiles the client and Arena against Unity's libraries. For a standard Unity Hub installation, run these PowerShell commands with the local Spark Rush server running.

```powershell
$unity = Join-Path $env:ProgramFiles 'Unity\Hub\Editor\6000.6.4f1\Editor\Data'
& '.\adapters\unity\Smoke~\build.ps1' -UnityData $unity
& "$unity\MonoBleedingEdge\bin\mono.exe" .cache\unity-smoke\Smoke.exe --url ws://127.0.0.1:8791/wire --seconds 4
```

Append `--room CODE` to join an existing room. The compiled harness also participates in the [four-client interoperability test](../../VERIFY.md).

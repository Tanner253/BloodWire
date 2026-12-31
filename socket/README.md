# BloodWire WS 0.2.0

Test how your Blood client handles a reply that arrives late or stops halfway. The `wiretest` package pairs Blood's `http.WsConn` with a peer you control on `std.sim.SimNet`. It works without a listening port, a hosted service, wall-clock sleeps or the BloodWire game SDK.

[Replay a snapshot](https://www.bloodwire.dev/socket/) · [Download the 2,046 results](https://www.bloodwire.dev/socket/fragments.json) · [Replay a save reply](https://www.bloodwire.dev/socket/receipt.html)

## Run the example

Use [Blood 0.0.28](https://github.com/anomalyco/blood/releases/tag/v0.0.28) with a working native toolchain. From the directory containing `workspace.blood`, run

```sh
blood pkg fetch
blood test --engine native
blood run --dev receipt.fragments.main
blood run --dev receipt.main
```

The first command fetches five locked dependencies. Once cached, the tests can run offline. The two run commands print JSON for the snapshot sweep and the original 28 save replies respectively. The save report retains its 0.1.0 format. Both sweeps also run in the native test suite.

## Test your own game snapshot

A Pong confirms the client handled a Ping. The game may still be waiting for the rest of a message. In [sample/custom_tests.blood](sample/custom_tests.blood), replace the eight example bytes with a serialized player update. The helper in [sample/fragments.blood](sample/fragments.blood) tries each chosen split with your bytes. For large payloads, start with a handful of splits near field boundaries. Running every split sends a quadratic total number of bytes.

The built-in sweep uses a synthetic 1,024-byte payload. It opens a fresh connection for each of 1,023 internal splits in two modes. The peer sends one non-final binary frame and a Ping, then verifies the masked Pong before continuing.

| What the peer does next | What the client must deliver |
| --- | --- |
| End the stream | No snapshot and one abnormal close |
| Wait for a 100 ms virtual read timeout, send the final continuation and end the stream | Exactly one byte-for-byte match followed by one abnormal close |

To reproduce a single split, open the [interactive replay](https://www.bloodwire.dev/socket/?cut=768&mode=pause). Use **Copy case link** for a bug report or **Show this case in Blood** to copy a test into a new `sample/*_tests.blood` file. Run `blood test --engine native` again. To check your own game logic, pass the resulting message through your real decoder and assert the expected player state. The sample itself checks transport delivery.

## Test an interrupted save reply

Start with [sample/save_tests.blood](sample/save_tests.blood). Replace the call to `client.send_text` with the send function in your application. Pass it the supplied `http.WsConn` and drive the receive path under the same `wiretest.Network` layer. Verify the request before injecting a fault. This distinguishes a lost reply from a request that never left the client.

```blood
peer.expect_text("save")?
peer.text("receipt ✓", .Some(12))?
assert (try client.next_event(wiretest.after(100))) is .Err(.Transport(.Timeout))
peer.resume()?
assert client.next_event(wiretest.after(100))? == .Some(.Message(.Text("receipt ✓")))
```

To simulate a lost reply, call `peer.disconnect()?` in place of waiting and resuming. A partial message should yield a single abnormal close. The application still needs a way to decide whether the save succeeded.

### Bring the library into a workspace

Copy the `wiretest` directory into the workspace and add its path to the members in `workspace.blood`. Merge the two grants shown in this workspace if needed. Copy the dependency entries in `sample/package.blood` into a dedicated test member with a unique name. Keep any dependencies your own client needs. Use `blood pkg lock` and `blood pkg fetch` in the destination workspace. Keep your game's own lockfile. The sample member imports the library exactly this way.

## API and limits

- `wiretest.open()?` creates a pair under `provide { wiretest.Network }`. Always defer both `client.abort()` and `peer.close()` inside that block. Each pair has its own queues. Pairs in one block share virtual time.
- `peer.read()?` consumes one complete masked client frame. `peer.expect_text(s)?` consumes and checks one. A mismatch consumes the frame. `NoRequest` means no complete frame is available. `peer.requests()` counts consumed frames, including control frames. `peer.has_request()?` detects any unread bytes.
- `peer.text(s)?` and `peer.binary(bytes)?` send complete frames by default. An optional `.Some(n)` sends the first **n encoded bytes**, including the header. Zero withholds the whole frame. At full length there is nothing left to resume. Larger positions fail before writing.
- `peer.begin_text(s, split)?` and `peer.begin_binary(bytes, split)?` send the first of two frames. The split counts **payload bytes only** and must be strictly between zero and the payload length. It can fall inside a UTF-8 character. Invalid boundaries return `InvalidSplit` without writing.
- `peer.ping(bytes)?` sends up to 125 bytes between complete frames, including between fragments. It refuses to interrupt a raw byte cut. Drive the client with `next_event` before calling `peer.expect_pong(bytes)?`, which consumes one masked frame and checks the opcode and echoed bytes.
- `peer.resume()?` completes a paused reply. A second reply is refused while one is pending. `peer.disconnect()?` ends the peer's write stream without a WebSocket Close and discards any saved suffix. Use a fresh pair to model a reconnect.
- `wiretest.after(ms)` returns an absolute virtual deadline. Recompute it after a timeout. The 100 ms example represents simulated time.
- This alpha sends one or two frames per server message, up to 65,535 payload bytes total. It reads single-frame client messages on a simulated cleartext connection with a fixed test handshake. Live network timing, TLS and database durability are outside its scope. Keep both endpoints inside the test layer.

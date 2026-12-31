# BloodWire WS 0.1.0

Test how your Blood client handles a reply that arrives late or stops halfway. The `wiretest` package pairs Blood's `http.WsConn` with a peer you control on `std.sim.SimNet`. It works without a listening port, a hosted service, wall-clock sleeps or the BloodWire game SDK.

[Interactive replay and recorded data](https://www.bloodwire.dev/socket/)

## Run the example

Use [Blood 0.0.28](https://github.com/anomalyco/blood/releases/tag/v0.0.28) with a working native toolchain. From the directory containing `workspace.blood`, run

```sh
blood pkg fetch
blood test --engine native
blood run --dev receipt.main
```

The first command fetches five locked dependencies. Once cached, the tests can run offline. The last command prints one JSON report for all 28 outcomes. A failed assertion stops the program. The same sweep runs inside the test suite.

## Test your code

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
- `peer.resume()?` completes a paused reply. A second reply is refused while one is pending. `peer.disconnect()?` ends the peer's write stream without a WebSocket Close and discards any saved suffix. Use a fresh pair to model a reconnect.
- `wiretest.after(ms)` returns an absolute virtual deadline. Recompute it after a timeout. The 100 ms example represents simulated time.
- This alpha covers single-frame messages up to 65,535 payload bytes, on a simulated cleartext connection with a fixed test handshake. Fragmented client messages, live network timing, TLS and database durability are outside its scope. Keep both endpoints inside the test layer.

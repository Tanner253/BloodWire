# Confirm a game action after a lost reply

A player clicks Brew. The game spends two leaves and one amber. The socket closes before the player sees the result. Sending a second ordinary action can spend the ingredients twice.

[Watch the test, compare retries and inspect ten public WSS runs](https://www.bloodwire.dev/forge/)

## Run it

Install the [JavaScript SDK](INTEGRATION.md), run `npx bloodwire forge`, open the printed URL and choose **Brew & drop receipt**. In the extracted DevKit or a checkout use `node cli.mjs forge`. The development server disconnects your socket after the recipe runs and before its receipt goes out. One potion should cost exactly two leaves and one amber. Press F9 to pin a note with a picture.

## Use it

```js
// Disable the button until the request settles. Reconcile inventory from frames.
try {
  const receipt = await game.submit('brew', {}, {timeoutMs: 10000})
  if (receipt.status === 'rejected') showInvalidRecipe()
} catch (error) {
  if (error.code === 'UNKNOWN') showInventoryCheck()
  else throw error
}
```

The JS SDK calls your existing synchronous `action` hook. An optional `validateAction(name, data)` must return exactly true. Let the server enforce price, stock, cooldowns and ownership on every path. A client can still intentionally send two distinct orders.

| Result | Meaning |
| --- | --- |
| `processed` | The hook ran. It may have declined the request. Use authoritative frames to decide what the player received. |
| `rejected` | The validator refused the request or failed. The action hook did not run. |
| `BUSY` | This client already has an outstanding submission. Wait for it to settle. |
| `UNAVAILABLE` | Offline, unsupported, missing randomness or no sequence space. Nothing was sent. |
| `UNKNOWN` | The outcome is uncertain. Check the authoritative state before making a new request. |

A receipt also contains the original `seq` and server `tick`. Rejections of the Promise carry an error code for the three uppercase outcomes. Invalid local arguments cause TypeError or RangeError. The timeout covers disconnection and reconnection. Set it long enough for your restart window if needed.

Use `submit` for occasional decisions where retrying the same request matters. Keep `input` for held controls. `action` retains its existing behavior for actions that should never be retried automatically. The confirmed API is available on the web and Node JS client. Other engine adapters retain their existing action APIs.

## Scope and protocol

* One pending request per client. On the same seat, the SDK retries a frozen copy every 400 ms while online and on reconnect. It stops on a receipt, a changed seat, closure or timeout. Refreshing the page loses the pending request and its credentials.
* Hosts with action support advertise `submitSeq` in the welcome. The client sends `{type:'submit',seq,key,name,data}`. The independent positive uint32 sequence can advance by up to 4096. The request key is 16 random bytes in lowercase hexadecimal. The data must be a plain JSON tree up to 2 KiB. The existing action rate limit applies to both methods together.
* Each seat keeps one result and a digest of the serialized name and data. The [Blood core](https://github.com/Tanner253/BloodWire/blob/main/wirecore/main.blood) decides whether to run the hook, return the last result, or refuse a stale or conflicting sequence. A retry must reuse the same sequence, key and payload. Older requests never run again on this seat. A new `submit()` call creates a new order.
* A private `receipt` echoes the sequence and key with `tick` and `status`. A conflict yields `UNKNOWN`. Receipts are absent from public snapshots. Hub counters include `submitsProcessed`, `submitsRejected`, `receiptReplays` and `submitConflicts`.
* With [restart recovery](RESTART.md), the host commits the receipt and room together before sending the reply. A replacement needs the original disk, keys, compatible rules and the same client session. Hosts running 0.6 refuse checkpoints containing the new receipt format. Drain matches before downgrading.
* Without recovery the receipt lives only in the current process. Events, writes to external systems and purchases are outside this guarantee. Use separate idempotency keys and transactions for durable external operations. A timeout never proves that nothing happened.

## Verify an ambiguous crash

Run `node tools/receipt-crash.mjs` from the checkout or DevKit. Two clients connect to a temporary server. The fixture intercepts the first receipt at the socket write, after the encrypted checkpoint. The supervisor kills that child, replaces it on the same disk and checks that the second process replayed a receipt without running the recipe. The two clients must agree on inventory and the original receipt tick must match.

The [public runs](https://www.bloodwire.dev/forge/runs.json) use the same fixture with the two clients on a separate Windows machine. Each run used a new match in a temporary Linux sandbox with a public WSS endpoint. To repeat it, follow the [isolated WSS setup](RESTART.md#public-internet-test), replacing the commands with `node tools/receipt-crash.mjs edge` on the test host and `node tools/receipt-crash.mjs client` on the client machine. Verify the server's PASS line and client output together. The measurements describe these trials only.

To check your own game state after a replacement, run [`npx bloodwire restart-test my-game`](RESTART-PROJECT.md). For a dev-only socket cut, call `game.interruptReceipt()` before `submit` and check that it returned true. The switch affects only the next receipt on the calling socket. Production hosts ignore it.

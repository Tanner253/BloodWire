# Spark Rush

Run `bloodwire dev` from this game directory if the CLI is installed. From the extracted kit, run `node cli.mjs dev my-game` with this folder's name instead of `my-game`.

Open the printed URL, click **Open player 2** and press Space to dash. Collect 12 sparks first. Select the room code to switch rooms. Open **BloodWire tools** to simulate packet loss or interrupt one connection. F9 saves a local picture and note. Run `node tools/pins.mjs` inside a generated project to list them.

Edit `game.mjs` for scores, spawn points and rules. Share deterministic movement through `public/move.js`. Keep server-only logic out of `public/`. Restart the host after changing server code.

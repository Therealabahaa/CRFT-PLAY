# crft host: the lounge in the cloud (play.crft.live)

`host.js` runs each lounge's cloud copy as the full crft Play app (the "twin", see `../twin.js`). The owner can then work from anywhere, even with the lounge PC off.

- **Allowed in the cloud:** menu, prices, stock, expenses, staff, payroll, reports and settings.
- **Not allowed in the cloud:** selling, shifts and the drawer. These stay on the lounge PC.
- **How changes get to the lounge:** each change made in the cloud goes to the lounge PC through crft.live's locked change queue. The PC applies it, or refuses it if the same rows changed at the lounge meanwhile. The cloud copy then reloads from the PC's newer copy, so the PC's data always wins.

## Always on: the lounge's main copy here

The owner may switch on **Always on** (Settings → Cloud & branches), in the Max plan only: this server asks crft.live for the plan before it takes a lounge. The lounge's main copy then runs here all the time (`mains.js`), and the lounge PC works as a till of it.

- **Tablets** start rooms and sell with a link and no app. The owner makes the link in Settings. It works once, within 30 minutes, and the tablet stays connected until it is removed.
- **The online menu, booking and phone orders** go on with the lounge PC off. Phone orders are taken while a shift is open.
- **No internet at the lounge:** the PC goes on selling by itself. When the internet is back, its work joins the main copy (`../backend/sync/merge.js`).
- **A room used in both places while the internet was out** (`../backend/sync/rooms.js`): one clock stays in the room and no time is lost. The same clock stopped on both sides is one bill. Two clocks started for the same time are both kept, and the owner is told, because only the lounge knows if it was one group or two.
- **Printing** goes through the lounge PC. When it is off, nothing prints.
- **PlayStations** are switched only by the lounge PC, because nothing else reaches them. It follows the clocks of the main copy, or its own with no internet. While it is off the clocks go on, nothing is switched, and the tablets say so.
- **Data:** `host-data/lounges/<copy>/main/`, with a daily backup in `data/backups` (30 days), and a locked copy on crft.live every few minutes. A lounge that goes back to its PC leaves its last data here for 30 days.

### A lounge with no PC

`start.js` and `start.html`: the owner opens `play.crft.live` on a tablet and signs in with their crft account (Max). They start a new lounge there, or open one that is already here on another tablet. The same page sets a new owner password when it was forgotten.

- crft.live checks the username and password each time. They are not kept on this server.
- The lounge takes one place on the account, like a PC. A second lounge has to be paid for.
- Receipts and reports print from the tablet's own print window.
- When a PC signs in later and chooses this lounge, it becomes its till and the tablets go on.
- When less than 400 MB of memory is free (`HOST_MIN_FREE_MB`), no more lounges are taken.

Each such lounge uses about 100 MB of memory all the time, so count them when choosing the server.

## How a lounge gets connected

1. On the lounge PC, the owner switches on **Settings → Cloud & branches**.
2. After each successful upload, the PC hands its key to this server once (`POST /host/api/register`, signed with its crft account). crft.live confirms that this PC owns that copy (`GET /api/cloud/vault/<id>/owner`).
3. The owner opens **🖥 Open the full system** for a branch on crft.live/owner. The link is `https://play.crft.live/open/<copy>#w=<write token>`.
4. They sign in with their usual crft Play password.

The server keeps the lounges' keys (in `host-data/host.db`), so **it can read the lounges' data**. This was decided on purpose, as with any cloud POS. Keep the server and its backups private.

Each branch is a separate copy with its own key. The account, the list of branches and the reports of all branches come from crft.live, so they work without this server. Only the full system in a browser needs it.

## The server

It runs on crft's server beside crft Café's (`cafe.crft.live`, port 8090) and crft Store's (`shop.crft.live`, port 8091), with its own user (`crftplay`), folder (`/opt/crft-play`), port (8092) and Caddy file. Node 24 and Caddy are there already. No npm packages. Each open lounge uses about 60–80 MB, and an idle cloud copy is stopped after 20 minutes.

1. **DNS.** In Cloudflare, add an A record `play` pointing to the server's IP, set to **DNS only** (grey cloud).
2. **The code.** From this repo on your own PC, send the release's tag straight to the server, so the server needs no access to GitHub:
   - once: `ssh root@<server> git init --bare -b main /opt/crft-play/repo.git`
   - for each release: `git push ssh://root@<server>/opt/crft-play/repo.git v<version>`
3. **Setup**, once, on the server: `git clone -b v<version> /opt/crft-play/repo.git /tmp/play-setup`, then `bash /tmp/play-setup/cloud-host/deploy/setup.sh v<version>`. Take the scripts from there, not from a Windows folder: Git may have changed their line ends. It changes nothing of the other two.
4. **Check.** `https://play.crft.live/healthz` should answer `{"ok":true,…}`.

After every crft Play release, send its tag (step 2), then run `bash /opt/crft-play/app/cloud-host/deploy/update.sh v<version>`. If the new version does not answer, the one before is put back. The cloud runs one version. A lounge PC that has not updated yet is asked to update before its cloud copy opens, because changes are only exchanged between the same versions.

Logs: `journalctl -u crft-play -f`.

## Settings (environment)

| Variable | Default | Meaning |
|---|---|---|
| HOST_PORT / HOST_ADDR | 8090 / 127.0.0.1 (8092 on the server) | Where Caddy reaches it |
| HOST_URL | https://play.crft.live | What the tablets' links say |
| HOST_MIN_FREE_MB | 400 | With less free memory than this, no more lounges are taken |
| HOST_DATA | `./host-data` | Keys, each lounge's copy and its change journal |
| HOST_SECURE | (off) | `1` behind HTTPS (secure cookie) |
| CRFT_CLOUD_URL | https://crft.live | |
| HOST_IDLE_MS | 1 200 000 | Stop a lounge nobody used for this long |
| HOST_LOOP_MS | 20 000 | How often changes are sent and answers read |
| HOST_KEEP_MS | 15 000 | How often a main copy that stopped is started again |
| HOST_RENEW_MS | 3 600 000 | How often the sign-in of each main copy is renewed at crft.live |
| HOST_CLEAN_MS | 43 200 000 | How often lounges whose copy is gone from crft.live are forgotten, with their key and files |

On the lounge PC, `CRFT_HOST_URL` (default `https://play.crft.live`, or `off`) says where the key is handed over.

Tests: `tests/hybrid.js` runs this server, a lounge PC and a stand-in crft.live together. `tests/main-copy*.js` do the same for a main copy: `main-copy-storm.js` cuts the line, stops programs in the middle of a sale, and changes the same bills on both sides (`STORM_SEED`, `STORM_ROUNDS`). `main-copy-rooms*.js` do it with rooms and bookings, and `main-copy-consoles.js` with pretend PlayStations. crft.live's own `tests/play.test.mjs` runs all of it with the real crft.live code.

# streamDaddy: Connect Twitch button, build report (2026-12-14)

The dashboard now has a working **Connect Twitch** button that uses Twitch's Device Code Grant Flow with no client secret and no server of ours. It is built and tested against a local fake of Twitch only. **Nothing in this change has run against the real Twitch**, because there is no Twitch client ID yet. Nothing is committed.

## What was built

- **`TWITCH_CLIENT_ID`** in `.env` and `.env.example`. With it empty, the button is greyed out and says "Twitch sign-in is not set up yet. Add TWITCH_CLIENT_ID to the .env file and restart." The rest of the game works as before.
- **Dashboard, "Twitch sign-in" section.** Connect Twitch shows the code and a link to Twitch's page, then "Connected as name", with a Disconnect button. While waiting the button becomes Cancel. A reloaded dashboard offers "Show the code again".
- **Messages in plain words** for: code ran out, sign-in refused, Twitch unreachable (at start and while waiting), wrong client ID, sign-in revoked, the 30-day expiry (asks to connect again), a damaged token file, and a token file that could not be written.
- **Token renewal with no restart** (`src/twitch-auth.js`, `src/adapters/twitch.js`). The adapter checks the token with Twitch at start and every hour, as Twitch's docs require. It renews the token when Twitch answers 401, and also when the hourly check shows the token would run out before the next check. The refresh token is one-time use, so simultaneous requests share one refresh, and the new pair is written to disk before the new access token is used anywhere.
- **Own channel by default.** Once connected, the adapter reads the signed-in streamer's channel unless `TWITCH_CHANNEL` is set. Only the `user:read:chat` scope is requested.
- **Token storage.** One file, `.twitch-tokens.json`, mode 0600, git-ignored, written to a temporary file and renamed into place. Tokens are not in the state sent to the views, the pages, the API answers, logs or error messages (every message is fixed text). The sign-in code goes only to the dashboard, in the answer to its own request, not into the state the full view and overlay receive.
- **Control protection.** Connect and Disconnect are ordinary control actions: they need the dashboard's control token, and the Host and Origin checks apply unchanged.
- **`TWITCH_ACCESS_TOKEN` still works.** If it is set it wins: it is used, and the button is switched off with a note saying why. The README says so.
- **Network trouble no longer kills the Twitch adapter.** Before, any failed request stopped it for good. Now only things the streamer must fix stop it; the rest are retried.
- **README:** how to register the app (name, redirect URL `http://localhost:3000`, category Game Integration, client type Public, and that this flow does not use the redirect URL), the button, a table of what expires and when, which route wins.
- **`dev/fake-twitch.js`** and `npm run fake-twitch`: a local stand-in for Twitch's device, token, validate, revoke, users and subscription endpoints and its chat socket. The tests use it, and it lets anyone try the button by hand.

## Test results, as run

- `npm test`: **74 tests, 74 pass, 0 fail** (Node 24.16, no packages). It was 45 before; 29 are new: 21 for sign-in (`test/twitch-auth.test.js`), 6 for the adapter, 2 for the server.
- Line coverage 94.5% overall; `src/twitch-auth.js` 100%, `src/adapters/twitch.js` 97.5%. Uncovered: start-up code in `server.js` and two retry timers.
- Order of work: the sign-in tests and the server tests were written first and seen failing. The six new adapter tests were written after the adapter change, not before.
- **Real browser (Chrome through Playwright), against the fake Twitch:**
  - No client ID: button greyed out, message names `TWITCH_CLIENT_ID`, Open joining still works.
  - Connect: code `FAKE0001` and the link shown; after a reload, "Show the code again" brought back the same code.
  - Approve: "Connected as fakestreamer", chat row "connected #fakestreamer", token file mode 600 and not seen by git.
  - Two `!join` messages sent through the fake Twitch chat became players; a 10-player round ran to the end and a Twitch player won.
  - Sign-in revoked (fake restarted, so it no longer knew the saved sign-in): dashboard showed "Twitch no longer accepts this sign-in… Press Connect Twitch to sign in again." and the token file was deleted.
  - Refused: "The sign-in was refused on Twitch." Code expired: "The code ran out before it was used." Cancel and Disconnect both returned to "Not connected."
  - The page source and both servers' output contained no token.
- Screenshots: `docs/dashboard-winner.png` replaced (the dashboard has a new section); `docs/dashboard-twitch-code.png` added.

## YouTube API key

**It works.** One `videos.list` read of one public video returned HTTP 200 with one item, so the key is valid and the YouTube Data API v3 is switched on for its project. Cost: 1 quota unit. No live chat was read or posted to. The key was not printed, logged or written anywhere.

## What is untested

- **Everything against the real Twitch.** The fake follows the shapes in Twitch's docs, but it is my reading of them.
- **Twitch's answer to a refused sign-in or an expired code.** The docs show only `authorization_pending` and `invalid device code`. The code treats any message containing "denied" as refused, and "expired" or "invalid device code" as an expired code; anything else gives "Twitch gave an answer this app did not understand."
- **Request encoding.** Twitch's examples send form fields with `curl --form`. The code sends ordinary URL-encoded form fields, which is the usual OAuth way. Likely fine, not proven.
- **What happens to the chat subscription when the access token it was made with expires** (about 4 hours in). The docs do not say. If Twitch revokes it, the adapter checks the sign-in and subscribes again; this path is tested only against the fake. The first live test should run longer than 4 hours.
- **The hourly check and the 4-hour renewal over real time.** Tested with fake clocks and fake answers, never by waiting.
- **Whether revoking the access token on Disconnect also cancels the refresh token at Twitch.** The file is deleted either way; the README tells streamers to also remove the app in their Twitch settings to be sure.
- **Windows.** Mode 0600 means nothing there, and the atomic rename was run on macOS only.
- **OBS**, as before.

## Steps for Fontez to try it

Without a Twitch application (works today):

1. In `~/streamDaddy`, run `npm run fake-twitch`.
2. Open `http://127.0.0.1:4748/dashboard` and press **Connect Twitch**. A code appears.
3. Open the "Approve sign-in" address the terminal printed. Within 5 seconds the dashboard says "Connected as fakestreamer".
4. Press **Open joining**, open the "Send !join" address from the terminal, and see Viewer1 in Players.
5. Try the other printed addresses (refuse, expire the code, revoke) and **Disconnect**.
6. Stop it with Ctrl+C.

With the real Twitch (about 10 minutes):

1. Go to <https://dev.twitch.tv/console/apps>, **Register Your Application**: any unused name, redirect URL `http://localhost:3000`, category Game Integration, client type **Public**.
2. Copy the Client ID into `~/streamDaddy/.env` on the line `TWITCH_CLIENT_ID=`. Make sure `TWITCH_ACCESS_TOKEN=` is empty, or it will win.
3. Run `npm start`, open `http://127.0.0.1:4747/dashboard`, press **Connect Twitch**, open the link, check the code, approve.
4. The dashboard should say "Connected as (your name)". Press **Open joining** and type `!join` in your own Twitch chat.
5. Tell a worker what happened, especially any message that says Twitch gave an answer the app did not understand.

## Open questions

Where each one stands (2026-12-14):

- **A:** asked on [this card](https://app.todoist.com/app/task/6j9RXPJ2qVqr2GJW).
- **B:** asked on [this card](https://app.todoist.com/app/task/6j9Rfj52XJWMffrW).
- **C:** decided, option 1, as built.
- **D:** decided, option 1, to be done before the game goes to other streamers.
- **E:** asked on [this card](https://app.todoist.com/app/task/6j9Rfj7qhxj57Xf4).

### A. Who registers the Twitch application, and under which Twitch account?

Nothing can run against the real Twitch until an application exists. Whoever registers it owns it: Twitch shows that account's app name on the approval screen every streamer sees, and only that account can change or delete it.

- **Option 1 (recommended):** Fontez registers it now under the Twitch account appDaddyStudios will keep, with the name streamers should see. Then a worker runs the live test, including one run longer than 4 hours.
- **Option 2:** Fontez registers a throwaway test application under a personal account now, and the real one later. Faster to start, but every streamer who connected through the test application must connect again after the switch.
- **Option 3:** Wait. The button stays tested against the fake only.

### B. Should the client ID be built into the game, so other streamers do not edit `.env` at all?

Today the client ID is read from `.env`. That is right for Fontez, but another streamer would have to be given the client ID and told to paste it into a file, which is close to the pasting the button was meant to remove. A client ID is public, so it is safe to ship.

- **Option 1 (recommended):** Once the real application exists, put its client ID in the code as the default, and keep `TWITCH_CLIENT_ID` as an override. Other streamers then only press the button. A one-line change.
- **Option 2:** Keep it in `.env` and put the client ID in the instructions given to streamers.
- **Option 3:** Have every streamer register their own Twitch application. No shared application to look after, but it is ten minutes of developer-console work per streamer.

### C. When both `TWITCH_ACCESS_TOKEN` and a Connect Twitch sign-in exist, which should win?

I chose: `TWITCH_ACCESS_TOKEN` wins, and the button is switched off with a note.

- **Option 1 (recommended, built):** The pasted token wins. A line in `.env` is a deliberate act, and it keeps the old behaviour exactly.
- **Option 2:** The button wins once someone has connected, and the pasted token is the fallback. Friendlier if a streamer forgets an old line in `.env`, but then a stale saved sign-in can override a token someone just pasted.
- **Option 3:** Remove `TWITCH_ACCESS_TOKEN` once the button has been proven live. Less to explain. The task said to keep it, so I did.

### D. Where should the saved sign-in live on Windows, where most streamers are?

On macOS and Linux the file is readable only by the user (mode 0600). Windows ignores that setting; there the file is as protected as the folder the game was unzipped into, which is usually inside the user's own folder but need not be.

- **Option 1 (recommended before giving the game to others):** Keep one file, but put it in the user's own settings folder (`%APPDATA%\streamDaddy` on Windows, `~/Library/Application Support/streamDaddy` on macOS), which other accounts on the computer cannot read. Small change, no packages.
- **Option 2:** Leave it in the game's folder, as built. Fine for Fontez's Mac.
- **Option 3:** Use the system's password store (Windows Credential Manager, macOS Keychain). Strongest, but it needs a package or a helper program per system, which breaks the no-packages rule.

### E. Should the full view and overlay ever show that Twitch is disconnected?

If the sign-in is revoked or runs out mid-stream, only the dashboard says so. Viewers typing `!join` would see nothing happen.

- **Option 1 (recommended):** Leave it. The dashboard is where the streamer looks, and the views should not show errors on stream.
- **Option 2:** Add a sound or a browser notification on the dashboard when a connected chat drops, so the streamer notices without looking.

---

# Earlier report: streamDaddy version 1 (2026-12-14)

Some points below are now out of date: Twitch has token renewal, and question 2 was answered (Fontez chose the Connect Twitch button).

Version 1 is built and plays a full round locally with the simulator. The Twitch and YouTube adapters are built and tested against documented messages, but neither has connected to a real channel. Nothing is committed.

## What works, with evidence

- **Tests:** `npm test` runs 45 tests, 45 pass, 0 fail (Node 24.16, no dependencies). Line coverage is 93.8% (`node --test --experimental-test-coverage`); the uncovered lines are the start-up code in `server.js` and the retry/keepalive timers in the Twitch adapter.
  - Round engine and join rules: 21 tests (`test/game.test.js`).
  - Adapter parsing and connection flow: 12 tests (`test/adapters.test.js`).
  - Dashboard-control protection and the server: 12 tests (`test/server.test.js`).
- **One command starts it:** `npm start`, then open `http://127.0.0.1:4747/dashboard`.
- **Played in a real browser (Chrome, driven by Playwright) with the simulator:** two full rounds, 9 players (60 seconds) and 20 players (90 seconds). Open joining, joins, start, drops and the winner all showed on the dashboard, the full view and the overlay at 400×300. Screenshots are in `docs/`: `dashboard-winner.png`, `full-view-running.png`, `full-view-winner.png`, `overlay-running.png`, `overlay-winner.png`.
- **Untrusted names:** a fake chatter named `<img src=x onerror=alert(1)>` joined, was cut to 24 characters, rendered as plain text on all three pages (0 `img` elements created), and won the first round.
- **Repeat join:** the same chatter sent `!join` twice; the count stayed at 9.
- **Reconnect:** I stopped the server and started it again. The dashboard showed "Connection lost. Reconnecting…", then went back to "Live", reloaded itself to pick up the new control token, and its Open joining button worked. The overlay reconnected and showed the new state.
- **Overlay transparency:** the overlay page's computed background is `rgba(0, 0, 0, 0)` and the panel is 380 px wide inside a 400×300 viewport with no scrolling.

## What was not run live

- **Twitch adapter.** Tested only against the notification, welcome and reconnect messages shown in Twitch's docs, with a fake socket and fake HTTP. Never connected to Twitch. It needs a registered Twitch application and a user access token.
- **YouTube adapter.** Tested only against the `LiveChatMessage` shape in Google's docs, with fake HTTP. Never called the YouTube API. It needs a Google Cloud API key and a live stream.
- **OBS.** The pages were checked in desktop Chrome only, not inside an OBS browser source.
- **Scale.** The largest round played on screen had 20 players. The 50-player cap is covered by tests, not by eye.

## Things to know

- One browser-tool oddity during checking: the first screenshot taken after a long wait showed an old frame of the full view, while the page itself had the current state (I read the page's text and animation clock directly, and a second screenshot was current). I believe this is the screenshot tool and not the page, but OBS is the real test.
- The browser console shows one 404 for `/favicon.ico`. It is harmless and I left it.
- State lives in memory. A server restart forgets the round in progress and the last winner.
- Twitch has no token refresh: when the token expires the dashboard shows an error.
- The project rules ask for reviewer subagents after writing code. The dispatch said no subagents, so I reviewed the code myself instead.

## Docs checked today (not from memory)

- Twitch: `dev.twitch.tv/docs/chat/`, `/docs/chat/authenticating/`, `/docs/chat/send-receive-messages/`, `/docs/eventsub/handling-websocket-events/`, `/docs/authentication/validate-tokens/`. Twitch calls EventSub plus the API "the preferred method" and IRC historical. Reading chat over WebSocket needs a user access token with `user:read:chat`. Tokens must be validated hourly.
- YouTube: `liveChatMessages.list`, `liveChatMessages.streamList`, the `LiveChatMessage` resource and the quota table. Public live chats can be read with an API key. `list` costs 5 units a call against 10,000 a day.
- Kick: `docs.kick.com/events/introduction` and `/events/event-types`. Chat arrives only as webhooks, and "Localhost URLs … won't work unless you expose them".

## Defaults I chose

1. **Stack:** Node.js with no dependencies. `node:http` for the server, server-sent events for live updates (browsers reconnect on their own), `node:test` for tests, plain HTML/CSS/JS pages.
2. **Round type:** "Trapdoors", a last-one-standing drop-out. Reasons are in the README.
3. **Second platform: YouTube, not Kick.** Kick's official chat feed needs a public webhook address, which a 127.0.0.1-only server cannot offer. YouTube reads public chat with an API key.
4. **Twitch route:** EventSub over WebSocket, as Twitch recommends, not IRC.
5. **YouTube reads chat only while joining is open,** to stay inside the daily quota. Messages sent before joining opened are ignored.
6. **Round length:** 30 seconds plus 3 seconds per player, held between 1 and 3 minutes. One event about every 3.5 seconds.
7. **Players:** cap 50 (`MAX_PLAYERS`), minimum 2 to start.
8. **Join command:** `!join`, any letter case, extra words after it allowed (`!join me`). `!joining` does not count.
9. **Names:** control and invisible characters removed, cut to 24 characters, "anon" if empty. Chat text is cut to 200 characters before it is read.
10. **End round** clears the board in any phase. A round stopped early has no winner; the last winner is kept.
11. **Open joining** clears the previous round's players and is refused while a round is running.
12. **Control protection:** a random token per server start that only the dashboard page carries, plus an Origin check, plus a Host check against DNS rebinding, plus JSON-only requests and a no-framing header.
13. **Port 4747.** The simulator's fake chatters are on the "sim" platform.
14. **The overlay shows nothing when no round is open.** After a round it keeps the winner up until End round or the next Open joining.
15. **The random seed** is new for every round unless `SEED` is set. Each round's seed is in the state the server sends, so a round can be replayed.

## Questions only Fontez can answer

### 1. Who registers the Twitch application and supplies a test channel, so the Twitch adapter can be run live?

The adapter cannot be tried without a Twitch developer application (for a client id) and a user access token with the `user:read:chat` scope for a channel we are allowed to test on. I was told not to sign up for accounts or connect to a real channel.

- **Option A (recommended):** Fontez registers one application at dev.twitch.tv under the account appDaddyStudios will use, creates a token with the Twitch CLI, and puts it in `~/streamDaddy/.env`. A worker then runs a live round on Fontez's own channel and fixes whatever shows up. About 15 minutes of Fontez's time.
- **Option B:** Leave Twitch untested until more of the game is built. Cheaper now, but the first real stream becomes the test.

The same question applies to YouTube: a Google Cloud API key and one live (can be unlisted) stream. I recommend doing both in the same sitting.

### 2. How should streamers sign in to Twitch once this is given to other people?

Version 1 has the streamer paste a token into a file, and the token expires with no refresh. That is fine for Fontez and not for other streamers.

- **Option A (recommended):** Add a "Connect Twitch" button on the dashboard that uses an OAuth flow made for apps with no secret (Twitch documents a device code flow; I did not check its current details today). The game stays fully local and needs no server of ours.
- **Option B:** Run a small hosted sign-in service under appDaddyStudios that holds the client secret and refreshes tokens. Smoother, and it is also the place Kick webhooks and any later payments would land, but it means deployment and running costs, which version 1 leaves out.
- **Option C:** Keep the pasted token. No work, but only technical streamers will manage it.

### 3. Do we want Kick, given that it needs a public address?

Kick's official API sends chat only to a public webhook address.

- **Option A (recommended):** Leave Kick out until there is a hosted service (question 2, option B), then add it there.
- **Option B:** Add Kick now and tell streamers to run a tunnel (Cloudflare Tunnel or ngrok). That opens the local server to the internet, which goes against the 127.0.0.1-only rule and is fiddly for streamers.
- **Option C:** Use Kick's unofficial chat socket. It works without a public address but is undocumented and could break or be blocked; I do not recommend it.

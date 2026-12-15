# streamDaddy

Chat games a streamer runs on their own stream. An appDaddyStudios project; "streamDaddy" is a working name.

This repo is a home for several games. Each game has its own folder under `games/`, and what every game needs (the server, the chat connections, the Twitch sign-in, the simulator) is in `shared/`. See [Layout](#layout).

| Game | State |
|---|---|
| **Trapdoors** | Built. It is the game that runs today, and everything below describes it. |
| **Rock paper scissors**, Twitch chat against YouTube chat, or one chat against the streamer | The rules, the full view and the overlay are built. A match can be played with fake chatters, and with one real chat against the streamer. Votes from real YouTube chat are not built. See [Rock paper scissors](#rock-paper-scissors) and the [spec](docs/specs/rock-paper-scissors.md). |

In Trapdoors the streamer presses **Open round**, viewers type `!join` while a countdown runs, the round starts and plays itself, and one winner is announced.

This is the first version. It runs on the streamer's own computer only: no accounts, no payments, no database, nothing deployed.

| Full view | Overlay | Dashboard |
|---|---|---|
| ![Full view during the join countdown](docs/full-view-countdown.png) | ![Overlay during the join countdown](docs/overlay-countdown.png) | ![Dashboard during the join countdown](docs/dashboard-countdown.png) |
| ![Full view mid-round](docs/full-view-running.png) | ![Overlay mid-round](docs/overlay-running.png) | ![Dashboard after a round, auto on](docs/dashboard-winner.png) |
| ![Full view winner](docs/full-view-winner.png) | ![Overlay winner](docs/overlay-winner.png) | |

(The pictures use a 15-second countdown and auto rounds, with fake chatters.)

## Run it

Needs Node.js 22.4 or newer. There is nothing to install.

```sh
npm start
```

Run it from the top folder of the repo, as before. The `.env` file and the saved settings are read from there.

It prints three addresses:

- `http://127.0.0.1:4747/dashboard` — the streamer's controls. Open it in a normal browser.
- `http://127.0.0.1:4747/full` — full-screen view, for a main scene.
- `http://127.0.0.1:4747/overlay` — small transparent overlay, for a Just Chatting scene.

To try it with no accounts: open the dashboard, press **Open round**, press **Add fake chatters**, and watch `/full` or `/overlay` in another tab. The round starts when the countdown ends; **Start now** skips the wait.

Run the tests with `npm test`.

### Rock paper scissors

Trapdoors is the game that runs unless you choose the other one. Rock paper scissors' page is built with React, so it needs [bun](https://bun.sh) and two commands first, once, in the top folder of the repo:

```sh
bun install
bun run build
```

Then `npm start` as usual and open `http://127.0.0.1:4747/rps`. To play a match with no accounts:

1. Press **Switch to rock paper scissors**. The choice is saved.
2. Open `http://127.0.0.1:4747/full` or `http://127.0.0.1:4747/overlay` in another tab. These are the same two addresses as for Trapdoors: they show whichever game is selected.
3. Press **Open match**, then **Add 5 to Twitch chat** and **Add 5 to YouTube chat**. A match needs at least one player on each side.
4. Wait for the countdown or press **Start now**. During the vote press **Fake votes**: every fake chatter types a hand.
5. Viewers see a purple fist and a red fist with a clock. When the clock ends the fists pump three times with no number, then both hands open with the verdict. A draw is replayed.

| | Full view, 1920×1080 | Overlay, 400×300 |
|---|---|---|
| The vote | ![Full view during a vote: two fists and a clock](docs/rps-full-view-vote.png) | ![Overlay during a vote](docs/rps-overlay-vote.png) |
| The reveal | ![Full view at the reveal: scissors cut paper](docs/rps-full-view-reveal.png) | ![Overlay at the reveal](docs/rps-overlay-reveal.png) |
| A draw | ![Full view at a draw](docs/rps-full-view-draw.png) | ![Overlay at a draw](docs/rps-overlay-draw.png) |
| Match over | ![Full view, Twitch chat wins](docs/rps-full-view-winner.png) | ![Overlay, Twitch chat wins](docs/rps-overlay-winner.png) |

(The pictures use fake chatters and the default times.)

**Votes are private until the reveal.** Only the stages and the voter counts are sent to the pages before then, so the full view and the overlay cannot show what was voted: both hands are the same fist with the same pump, whatever the chats typed. The spec explains [the rule](docs/specs/rock-paper-scissors.md#votes-are-private-until-the-reveal).

#### One chat against you

With only one chat connected when you press **Open match**, the match is that chat against you. The chat keeps its place and colour, and your side is named "The streamer" in teal. With both chats connected nothing changes: Twitch chat plays YouTube chat.

| The vote | No pick in time | The dashboard after a pick |
|---|---|---|
| ![Full view during a vote against the streamer](docs/rps-full-view-streamer-vote.png) | ![Full view at the reveal: the house picked](docs/rps-full-view-house.png) | ![The dashboard says Picked and not which hand](docs/rps-dashboard-picked.png) |

**A first test match with your real Twitch chat**, step by step:

1. Get the new pages: in the top folder of the repo run `bun install`, then `bun run build`. The pages changed, so the build is needed again.
2. Run `npm start`. Your saved Twitch sign-in connects by itself. If you have never pressed **Connect Twitch**, do it now on `http://127.0.0.1:4747/dashboard`, while Trapdoors is still the selected game: the rock paper scissors page has no sign-in button.
3. Open `http://127.0.0.1:4747/rps` and press **Switch to rock paper scissors** if it asks.
4. Read the line under the match buttons. It must say **Connected chats: Twitch chat.** If it says "none", Twitch is not connected yet: wait a few seconds, or go back to step 2. If it also names YouTube chat, the match will be the two chats against each other: set **Kind of match** to **One chat against you**.
5. In OBS nothing changes: `/full` and `/overlay` are the same two sources. Keep the dashboard off the stream.
6. Press **Open match**. The match text says "This match is Twitch chat against you". Viewers have 30 seconds to type `!join`. One is enough. **Start now** skips the rest of the wait.
7. The vote opens for 20 seconds. Viewers type `!rock`, `!paper` or `!scissors`. Under **Your pick**, click a hand. The page says "Picked" and never which hand. You may click another hand to change it.
8. When the clock ends the fists pump for 8 more seconds. Late votes still count, and so does a late pick or a change.
9. The reveal: both hands open, with the verdict and the chat's split. Then the winner is named. A draw is replayed with a 10-second clock.
10. Press **Rematch** for another one.

What to know before you try it:

- **If you do not pick in time, the house picks at random for you.** After the reveal your side is named "The house", and the full view says "No pick in time: the house picked".
- **Nothing on stream says whether you have picked.** Your side shows "Picks in secret" for the whole vote. The pick is as private as the votes.
- **Your mouse can give the pick away.** The page shows nothing after the click, but a viewer who sees the dashboard sees where you click. Keep the dashboard off the stream while you pick.
- **You can read your own chat.** The chat's votes are ordinary chat messages, and so is the split behind **Show the split**. To play fair, pick before you look.
- **If you pick and nobody in chat votes, you take the point.** If you do not pick and nobody votes, the round does not count and is played again; the second such round in a row ends the match.
- **The kind of match is fixed when it opens.** If a chat connects or drops during a match, the match stays what it was. The next **Open match** or **Rematch** decides again. Auto rematch plays the same kind again.
- **Only Twitch chat can play you for now.** YouTube chat is read only while joining is open, so YouTube viewers can join but not vote until real YouTube votes are built.
- **To try it with no chat at all:** set **Kind of match** to **One chat against you**, press **Open match**, then **Add 5 to Twitch chat** and **Fake votes**. **Two chats** in the same list plays fake chatters against each other while your real Twitch chat is connected.

The dashboard at `/rps` shows the overlay as viewers see it, and the stages as text. Its **Show the split** button shows the votes per hand while a vote is on. It asks the server only after the click, with the dashboard's control token, and it is not saved: every load of the dashboard starts with the split hidden. Leave it hidden if the dashboard can be seen on stream, and hide any chat box on stream while a vote is open.

While rock paper scissors is selected, Trapdoors is switched off and its dashboard offers **Switch to Trapdoors**. The game can only be changed while no round or match is on. Without `bun install` and `bun run build`, Trapdoors works as before, `/rps` says what to run, and with rock paper scissors selected the full view and the overlay show nothing.

Rock paper scissors' settings (on its page): join countdown 30 seconds (5 to 600), vote time 20 seconds (10 to 60), grace for stream delay 8 seconds (0 to 30), auto rematch off. They are kept in the same saved settings file as Trapdoors'.

Settings go in a `.env` file (copy `.env.example`) or in real environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `4747` | Port on 127.0.0.1. |
| `MAX_PLAYERS` | `50` | Starting value of the player limit. `0` means no limit. Once settings are saved on the dashboard, the saved value is used instead. |
| `SEED` | random each round | A fixed number makes every round repeatable. Testing only. |
| `TWITCH_CLIENT_ID` | the built-in streamDaddy app | Only for using your own Twitch application instead of the built-in one. See Twitch below. |
| `TWITCH_ACCESS_TOKEN`, `TWITCH_CHANNEL` | unset | The manual Twitch route. See Twitch below. |
| `YOUTUBE_API_KEY`, `YOUTUBE_VIDEO_ID` | unset | See YouTube below. |

## Add it to OBS

The server must be running on the same computer as OBS.

1. In OBS, add a source: **Browser**.
2. For a main scene: URL `http://127.0.0.1:4747/full`, width 1920, height 1080.
3. For a Just Chatting scene: URL `http://127.0.0.1:4747/overlay`, width 400, height 300. Move it to a corner. The page background is transparent; leave OBS's default custom CSS in place. The overlay shows nothing between rounds.
4. Keep the dashboard open in your own browser, not in OBS. It is the only page that can control the game.

**Both games use these two sources.** `/full` and `/overlay` show whichever game is selected, so nothing in OBS changes when you switch: the page in each source loads the other game by itself. Rock paper scissors needs the two build commands [above](#rock-paper-scissors) first, and its dashboard is `http://127.0.0.1:4747/rps`. Its full view has the same dark background as Trapdoors' and its overlay the same transparent one.

Both views reconnect by themselves if the server restarts, and show the current state when they do. A restart forgets the round in progress and the last winner.

Any streaming software with a browser source should work the same way. Only a desktop browser was used to check the pages; they have not been loaded inside OBS yet.

## The round: Trapdoors

Every player stands on a trapdoor. Every few seconds one trapdoor either rattles (a near miss) or opens and drops its player. The last player standing wins.

- Viewers join with `!join` while joining is open. Nothing else in chat does anything, and `!join` does nothing at any other time.
- A second `!join` from the same player does nothing. A player is a platform plus a user id, so "Sam" on Twitch and "Sam" on YouTube are two players.
- **Open round** opens joining and starts the join countdown, 1 minute unless changed. Nothing counts down before the streamer presses it. At zero the round starts by itself. **Start now** starts it sooner.
- The player limit (50 unless changed) is a maximum, not a number to wait for. If it is reached before the countdown ends, the round starts at once. `0` means no limit.
- A round needs 2 players. If the countdown ends with fewer, joining stays open and the countdown starts again; the views and the dashboard say how many more players are needed. After 5 countdowns in a row with fewer than 2 players, joining closes by itself, exactly as **End round** does: the screen clears, auto is switched off, and the dashboard says why. A round that starts sets the count back to zero. Press **Open round** to start over.
- The 5 is fixed in the code (`MAX_EMPTY_COUNTDOWNS` in `games/trapdoors/game.js`); it is not a dashboard setting.
- A round lasts 30 seconds plus 3 seconds per player, never less than 1 minute and never more than the longest round set on the dashboard (5 minutes unless changed). With that default: 2 players take 1 minute, 10 take 1 minute, 50 take 3 minutes, 90 or more take 5 minutes. There is always a winner by the end.
- The overlay and the full view show the join countdown, then the round's time left. They count from the server's time, so a page that loads or reconnects midway, or a computer with a wrong clock, still shows the right time.
- **End round** stops the countdown or the round and clears the screen, with no winner. It also switches auto off.
- Every player has the same chance. The server shuffles the players with a seeded random source when the round starts; the shuffle is the drop order and the last name is the winner. The pages only ever receive what has already happened.

### Round settings

On the dashboard, under **Round settings**:

| Setting | Default | Allowed | Applies |
|---|---|---|---|
| Join countdown | 60 seconds | 5 to 600 | From the next countdown. |
| Longest round | 300 seconds | 10 to 3600 | From the next round. |
| Player limit | 50 | 0 (no limit), or 2 to 1000 | At once. If that many are already in, the round starts. |
| Auto | off | on or off | At once. |

With **Auto** on, a finished round shows its winner for 10 seconds, then joining reopens with its countdown, and so on until **End round**. Auto never starts anything by itself before the first **Open round**.

The server checks every value and refuses ones outside the table. Saved settings are kept in `.streamdaddy-settings.json` in the top folder of the repo (git-ignored) and used again after a restart. Delete that file to go back to the defaults.

Why this design: it needs no steering, so it works for viewers who only watch. Each viewer has one thing to look for, their own name, and the count going down builds to a single moment. It reads at overlay size, where the whole game is a number, one line of text and, near the end, the last few names. And it is not a marble race or anyone else's game.

## Connect a chat platform

Chat platforms sit behind one small interface (`shared/adapters/`): each adapter hands the game `{platform, userId, displayName, text}` and knows nothing about the rules. The dashboard lists each platform and whether it is connected.

### Simulator (works now)

Always on. The dashboard's Simulator section adds fake chatters or sends any message as a named chatter. On the rock paper scissors page a fake chatter is put on a side, Twitch chat or YouTube chat, and **Fake votes** makes the newest 100 fake chatters each type a random hand.

### Twitch

Reads chat the way Twitch recommends: EventSub over WebSocket, subscribing to `channel.chat.message`. There are two ways to sign in. Use the button unless you have a reason not to.

The streamDaddy Twitch application's client ID is built into the game, so a streamer only presses **Connect Twitch**. Nothing goes in `.env`. A client ID is public, not a secret: it only names the app on Twitch's sign-in page.

Fontez connected the real Twitch on his own channel and a `!join` registered. Everything else below has been tested only against a local fake of Twitch (`shared/dev/fake-twitch.js`).

#### Using your own Twitch application (optional)

Only needed if you do not want to use the built-in one.

1. Go to <https://dev.twitch.tv/console/apps> and press **Register Your Application**.
2. **Name:** any name nobody else has used, for example `streamDaddy`.
3. **OAuth Redirect URLs:** `http://localhost:3000`. Twitch insists on one; this sign-in never uses it.
4. **Category:** Game Integration.
5. **Client Type:** **Public**. This matters: a Public application has no client secret, which is what lets the game sign in from the streamer's own computer.
6. Create it, open it, and copy the **Client ID**.
7. Put it in `.env` and restart:
   ```
   TWITCH_CLIENT_ID=the-client-id
   ```

A value in `TWITCH_CLIENT_ID` wins over the built-in client ID. A sign-in saved under one client ID is not used with another: press **Connect Twitch** again after changing it.

#### The Connect Twitch button

![The dashboard showing the sign-in code](docs/dashboard-twitch-code.png)

(The picture is from the local fake Twitch.)

1. Open the dashboard and press **Connect Twitch**.
2. The dashboard shows a short code and a link to Twitch's own sign-in page. Open the link, sign in as the streamer, check that Twitch shows the same code, and approve. The game asks for one permission only: reading chat (`user:read:chat`).
3. Within a few seconds the dashboard says **Connected as _your-name_** and the game starts reading your own channel's chat. Set `TWITCH_CHANNEL` only if you want it to read a different channel.
4. **Disconnect** signs out: the saved sign-in is deleted from this computer and Twitch is told to cancel the token. To be sure nothing is left on Twitch's side, also remove the app at <https://www.twitch.tv/settings/connections>.

No restart is needed for any of this.

What runs out, and when:

| Thing | Lasts | What happens |
|---|---|---|
| The code on the dashboard | About 30 minutes (Twitch decides) | The dashboard says the code ran out. Press **Connect Twitch** for a new one. |
| The access token | About 4 hours | Nothing to do. The game renews it by itself while it runs, and checks it with Twitch at start and every hour, as Twitch requires. |
| The saved sign-in (refresh token) | 30 days from the last time the game used it | Run the game at least once every 30 days and it never runs out. If it does, the dashboard asks you to press **Connect Twitch** again. |
| Any of it, if you disconnect the app in your Twitch settings or change your Twitch password | Ends at once | The dashboard says Twitch no longer accepts the sign-in and asks you to connect again. |

Where the sign-in is kept: one file, `twitch-tokens.json`, in your own settings folder, outside the repo:

| System | Folder |
|---|---|
| Windows | `%APPDATA%\streamDaddy` |
| macOS | `~/Library/Application Support/streamDaddy` |
| Linux | `$XDG_CONFIG_HOME/streamDaddy`, or `~/.config/streamDaddy` |

It is readable only by your user account (folder mode 0700 and file mode 0600 on macOS and Linux; on Windows the folder is inside your own profile, which other ordinary accounts cannot read). It is replaced in one step so a crash cannot leave half a file. Older versions kept it as `.twitch-tokens.json` in the top folder of the repo: the first start of this version moves that file to the new place, keeps you signed in, and removes the old copy. If the new folder cannot be written, the old file stays where it is and keeps working. The tokens never go to any page, log or error message. Treat the file like a password: do not share or upload it.

#### The manual route: `TWITCH_ACCESS_TOKEN`

For people who already have a token. Get a **user access token** with the `user:read:chat` scope (with the Twitch CLI: `twitch token --user-token --scopes "user:read:chat"`) and put it in `.env`:

```
TWITCH_ACCESS_TOKEN=your-token
TWITCH_CHANNEL=channel-login
```

Leave `TWITCH_CHANNEL` empty to read the token owner's own channel. A pasted token cannot be renewed: when it expires the dashboard shows an error and you need a new one.

**Which one wins:** if `TWITCH_ACCESS_TOKEN` is set, it is used and the **Connect Twitch** button is switched off, with a note saying why. Remove that line and restart to use the button.

#### Try the button against a fake Twitch

```sh
npm run fake-twitch
```

This starts the game on port 4748 wired to the local fake and prints links that stand in for Twitch: approve the sign-in, refuse it, let the code run out, send a `!join`, expire the token, revoke the sign-in.

### YouTube (built, not run live)

Uses the YouTube Data API v3 `liveChatMessages.list`, which can read a public live chat with only an API key.

1. In Google Cloud, create a project, enable **YouTube Data API v3**, and create an API key.
2. Start your live stream and copy its video id (the part after `v=` in the watch address).
3. Put both in `.env`:
   ```
   YOUTUBE_API_KEY=your-key
   YOUTUBE_VIDEO_ID=the-video-id
   ```
4. Restart after the stream is live. The video id changes for every stream.

Known limits: each read of chat costs 5 of the default 10,000 quota units a day, so the adapter only reads chat while joining is open (about 60 units for a one-minute join window if YouTube asks for a 5-second wait between reads). It works for public chats only; members-only chats need OAuth, which is not built.

How long the 10,000 units last depends on how much of the time joining is open:

| Use | Joining is open | Lasts about |
|---|---|---|
| Auto on, 1-minute countdown, 5-minute rounds (90 or more players) | 1 minute in every 6 | 17 hours |
| Auto on, 1-minute countdown, 3-minute rounds (50 players) | 1 minute in every 4 | 11.5 hours |
| Auto on, 1-minute countdown, 1-minute rounds (up to 10 players) | 1 minute in every 2 | 6 hours |

When auto is on, YouTube is set up, and the small-round figure is under 8 hours, the dashboard shows a warning with these numbers. When the units run out, YouTube viewers cannot join until the quota resets (midnight Pacific time). If nobody joins, joining closes by itself after 5 countdowns (5 minutes with the default countdown, about 300 units), so a forgotten open round no longer uses up the day. A round kept open with at least 2 players starting each time is the cases in the table.

### Kick (not built)

Kick's official API delivers chat messages only as webhooks to a public internet address. This server listens on 127.0.0.1 only, so Kick cannot reach it without a tunnel or a hosted relay. That is a later decision, not a version 1 feature.

## Safety

- The server listens on 127.0.0.1 only and refuses requests addressed to any other host name.
- Control actions (open, start, end, settings, simulator, Connect Twitch, Disconnect) need a secret token that only the dashboard page carries, a new one each time the server starts. A request that names another website as its origin is refused even with the token. Pages cannot be put in a frame.
- Chat names and text are treated as untrusted. Names are cut to 24 characters with control characters removed, text to 200 characters, and the pages write them as plain text, never as HTML.
- Secrets are read from the environment. `.env` is in `.gitignore`. The only Twitch value in the code is the public client ID.
- The Twitch sign-in is kept in one private file in your own settings folder and never sent to a page. The sign-in code is given only to the dashboard, not to the full view or the overlay.

## What has and has not been run live

Run, in a real browser, with the simulator:

- Timed rounds with short settings: a 10-second countdown and a 6-player round that started by itself, an auto round after it, and **End round** during the third countdown, on the dashboard, the full view and the overlay at 400×300. The overlay's computer clock was set an hour wrong and it showed the same countdown as the others.
- A 20-player round with a 15-second countdown, for the pictures above.
- A chatter named `<img src=x onerror=alert(1)>` joined, showed as plain text on all three pages, and happened to win.
- A repeated `!join` from the same chatter was ignored.
- The server was stopped and started again; the views reconnected and the dashboard's controls worked without a manual reload.

- Rock paper scissors' full view at 1920×1080 and overlay at 400×300, one match with 5 fake chatters a side and the default times: joining, a vote, the lock, a draw, its replay, a round Twitch chat won and match over. In the lock both fists had the same three-beat pump on both pages, and neither page showed a clock. The dashboard asked for the split only after **Show the split** was clicked and stopped when it was hidden again. With reduced motion switched on in the browser, the dashboard's copy of the overlay did not move. The game was switched to Trapdoors and back with both pages open: each loaded the other game by itself, and a Trapdoors round showed on the same two addresses.
- From a fresh copy of the repo with nothing installed and nothing built: the tests passed, a Trapdoors round was played, and `/rps` said what to run. This was done again after chat against the streamer was built.
- Rock paper scissors, one chat against the streamer, with fake chatters and short times, on the dashboard, the full view and the overlay: a match with a pick, changed during the lock; a match where nobody picked and the house did; and a match where the streamer picked and the chat did not vote. After a click on a hand the three pick buttons were the same, mark for mark, whichever hand was clicked, the focus was on the status line and not on a button, and a reload of the dashboard said "Picked" and nothing more. Then one round of two chats, which looked as before.
- Rock paper scissors' pages in the cases not looked at before: a side that did not vote, a round nobody voted in and its replay, and a match with no winner after three draws.
- Rock paper scissors, one match with 5 fake chatters a side and the default times, on its page at `/rps`: joining, a vote, a draw, its replay, a round nobody voted in, and a round Twitch chat won. The public event stream was recorded from start to finish: none of the 27 messages sent during a vote or a lock named a hand or held a result. Then back to Trapdoors on its own dashboard, where a round opened, started and ended as before.

Not run live:

- **Rock paper scissors with real chat.** Only fake chatters have played it, in both kinds of match. Twitch chat reaches the game during a vote; YouTube chat is still read only while joining is open, so YouTube viewers cannot vote yet. A match against the streamer with a real connected chat has run in the tests only, with a stand-in for the chat connection.
- **Twitch.** Fontez connected his own channel with the button and one `!join` registered. Token renewal, the 4-hour and 30-day expiries and every failure message have run against the local fake of Twitch only. No timed or auto round has run with real Twitch chat.
- **YouTube adapter.** Tested only against messages copied from YouTube's documentation and fake connections. It has never read a real live chat, and the quota figures above are arithmetic, not measurements.
- **The sign-in move.** Run against made-up files only, on macOS. Not run on Windows or Linux.
- **Full-length rounds.** The 1-minute countdown and 5-minute rounds were run with a fake clock in the tests, not by waiting.
- **Rock paper scissors' pages with a wrong computer clock.** The pages count from the server's time in the same way as Trapdoors', but this was not looked at.
- **OBS.** The pages have not been loaded in an OBS browser source. Rock paper scissors' pages use only plain styles so that an older browser inside OBS can draw them, but that has not been tried.
- **A real crowd.** Nothing has been tried with real chat speed or more than 20 players on screen. The full view has not been looked at with 50 or more names.

## Layout

```
package.json                 start and test commands; the workspaces list
.env, .streamdaddy-settings.json   yours, git-ignored, read from this top folder

shared/                      what every game uses
  server.js                  HTTP server, live updates, control protection, saved settings, start-up
  adapters/                  simulator, Twitch, YouTube
  twitch-auth.js             Connect Twitch: sign-in, token renewal, the private token file and where it lives
  rng.js                     seedable random source
  rules.js                   what every game's rules use: name cleaning, the chat message check, the settings check
  dev/fake-twitch.js         a local stand-in for Twitch, for tests and for trying the button
  test/                      node:test suites for the above

games/
  trapdoors/
    game.js                  join rules, countdowns, settings and the round engine
    public/                  dashboard, full view, overlay (one script, one stylesheet)
    test/                    node:test suite for the game
  rock-paper-scissors/
    rps.js                   the rules: sides, votes, lock, reveal, replays, settings
    web/                     its React pages (Vite, TypeScript): the dashboard, and one page that is the full view and the overlay; `bun run build` writes web/dist/, git-ignored
    test/                    node:test suites: the rules, what the pages work out from the public state, and the proof that votes stay private until the reveal
```

`npm test` in the top folder runs every suite in `shared/` and in every game.

### Where a new game goes

1. Make a folder `games/<name>/` with its own `package.json` (copy `games/trapdoors/package.json` and change the name). The top `package.json` already lists `games/*` as workspaces.
2. Put the rules and their tests there. Take what you need from `shared/` by relative path, the way `games/trapdoors/game.js` takes `../../shared/rng.js`.
3. Have `shared/server.js` import the game. There is no plugin system: the server names each game it runs.
4. New web pages are React, never plain HTML, in a `web/` folder inside the game. The Trapdoors pages are plain HTML and stay that way.
5. If something is needed by a second game, move it to `shared/` then, not before.

### Node, bun and installing

- Trapdoors and the server run on Node and have no dependencies, so `npm start` and `npm test` need no install step. Folders import each other by relative path, not by package name, to keep it that way.
- The `workspaces` list in `package.json` is the plain kind that bun and npm both read. No monorepo tool is used.
- New work that needs packages uses bun: add the dependency to that game's `package.json` and run `bun install` in the top folder. Rock paper scissors' page is the first, so there is a `bun.lock`. `bun run build` in the top folder builds the page.

The live updates are server-sent events, which browsers reconnect on their own.

## How we work

- `main` on GitHub is the source of truth. Nobody pushes to it directly.
- Every change gets its own branch (`feat/...`, `fix/...`, `docs/...`) and a pull request.
- Fontez reviews and merges the pull request.
- After a merge, update local `main`: `git switch main && git pull`.

# streamDaddy

A chat game a streamer runs on their own stream. Viewers type `!join`, the streamer presses **Start round**, the round plays itself and one winner is announced. An appDaddyStudios project; "streamDaddy" is a working name.

This is the first version. It runs on the streamer's own computer only: no accounts, no payments, no database, nothing deployed.

| Full view | Overlay | Dashboard |
|---|---|---|
| ![Full view mid-round](docs/full-view-running.png) | ![Overlay mid-round](docs/overlay-running.png) | ![Dashboard after a round](docs/dashboard-winner.png) |
| ![Full view winner](docs/full-view-winner.png) | ![Overlay winner](docs/overlay-winner.png) | |

## Run it

Needs Node.js 22.4 or newer. There is nothing to install.

```sh
npm start
```

It prints three addresses:

- `http://127.0.0.1:4747/dashboard` — the streamer's controls. Open it in a normal browser.
- `http://127.0.0.1:4747/full` — full-screen view, for a main scene.
- `http://127.0.0.1:4747/overlay` — small transparent overlay, for a Just Chatting scene.

To try it with no accounts: open the dashboard, press **Open joining**, press **Add fake chatters**, press **Start round**, and watch `/full` or `/overlay` in another tab.

Run the tests with `npm test`.

Settings go in a `.env` file (copy `.env.example`) or in real environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `4747` | Port on 127.0.0.1. |
| `MAX_PLAYERS` | `50` | Player cap per round. |
| `SEED` | random each round | A fixed number makes every round repeatable. Testing only. |
| `TWITCH_CLIENT_ID` | unset | Switches on the **Connect Twitch** button. See Twitch below. |
| `TWITCH_ACCESS_TOKEN`, `TWITCH_CHANNEL` | unset | The manual Twitch route. See Twitch below. |
| `YOUTUBE_API_KEY`, `YOUTUBE_VIDEO_ID` | unset | See YouTube below. |

## Add it to OBS

The server must be running on the same computer as OBS.

1. In OBS, add a source: **Browser**.
2. For a main scene: URL `http://127.0.0.1:4747/full`, width 1920, height 1080.
3. For a Just Chatting scene: URL `http://127.0.0.1:4747/overlay`, width 400, height 300. Move it to a corner. The page background is transparent; leave OBS's default custom CSS in place. The overlay shows nothing between rounds.
4. Keep the dashboard open in your own browser, not in OBS. It is the only page that can control the game.

Both views reconnect by themselves if the server restarts, and show the current state when they do. A restart forgets the round in progress and the last winner.

Any streaming software with a browser source should work the same way. Only a desktop browser was used to check the pages; they have not been loaded inside OBS yet.

## The round: Trapdoors

Every player stands on a trapdoor. Every few seconds one trapdoor either rattles (a near miss) or opens and drops its player. The last player standing wins.

- Viewers join with `!join` while joining is open. Nothing else in chat does anything, and `!join` does nothing at any other time.
- A second `!join` from the same player does nothing. A player is a platform plus a user id, so "Sam" on Twitch and "Sam" on YouTube are two players.
- At most 50 players per round (`MAX_PLAYERS`). A round needs at least 2.
- A round lasts 30 seconds plus 3 seconds per player, never less than 1 minute or more than 3. Nine players take 1 minute, 20 take 1.5 minutes, 50 take 3.
- **End round** stops everything and clears the screen. A round stopped early has no winner.
- Every player has the same chance. The server shuffles the players with a seeded random source when the round starts; the shuffle is the drop order and the last name is the winner. The pages only ever receive what has already happened.

Why this design: it needs no steering, so it works for viewers who only watch. Each viewer has one thing to look for, their own name, and the count going down builds to a single moment. It reads at overlay size, where the whole game is a number, one line of text and, near the end, the last few names. And it is not a marble race or anyone else's game.

## Connect a chat platform

Chat platforms sit behind one small interface (`src/adapters/`): each adapter hands the game `{platform, userId, displayName, text}` and knows nothing about the rules. The dashboard lists each platform and whether it is connected.

### Simulator (works now)

Always on. The dashboard's Simulator section adds fake chatters or sends any message as a named chatter.

### Twitch (built, not run against the real Twitch)

Reads chat the way Twitch recommends: EventSub over WebSocket, subscribing to `channel.chat.message`. There are two ways to sign in. Use the button unless you have a reason not to.

Everything below has been tested only against a local fake of Twitch (`dev/fake-twitch.js`). It has never talked to the real Twitch, because no Twitch application is registered yet.

#### Register the application (once, by whoever publishes the game)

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

A client ID is public, not a secret. One client ID serves every streamer who uses the game.

#### The Connect Twitch button

![The dashboard showing the sign-in code](docs/dashboard-twitch-code.png)

(The picture is from the local fake Twitch.)

1. Open the dashboard and press **Connect Twitch**.
2. The dashboard shows a short code and a link to Twitch's own sign-in page. Open the link, sign in as the streamer, check that Twitch shows the same code, and approve. The game asks for one permission only: reading chat (`user:read:chat`).
3. Within a few seconds the dashboard says **Connected as _your-name_** and the game starts reading your own channel's chat. Set `TWITCH_CHANNEL` only if you want it to read a different channel.
4. **Disconnect** signs out: the saved sign-in is deleted from this computer and Twitch is told to cancel the token. To be sure nothing is left on Twitch's side, also remove the app at <https://www.twitch.tv/settings/connections>.

No restart is needed for any of this. If there is no `TWITCH_CLIENT_ID`, the button is greyed out and says so; the rest of the game works as before.

What runs out, and when:

| Thing | Lasts | What happens |
|---|---|---|
| The code on the dashboard | About 30 minutes (Twitch decides) | The dashboard says the code ran out. Press **Connect Twitch** for a new one. |
| The access token | About 4 hours | Nothing to do. The game renews it by itself while it runs, and checks it with Twitch at start and every hour, as Twitch requires. |
| The saved sign-in (refresh token) | 30 days from the last time the game used it | Run the game at least once every 30 days and it never runs out. If it does, the dashboard asks you to press **Connect Twitch** again. |
| Any of it, if you disconnect the app in your Twitch settings or change your Twitch password | Ends at once | The dashboard says Twitch no longer accepts the sign-in and asks you to connect again. |

Where the sign-in is kept: one file, `.twitch-tokens.json`, in the game's folder. It is readable only by your user account (mode 0600 on macOS and Linux; on Windows it relies on your user folder's normal protection), it is in `.gitignore`, and it is replaced in one step so a crash cannot leave half a file. The tokens never go to any page, log or error message. Treat the file like a password: do not share or upload it.

#### The manual route: `TWITCH_ACCESS_TOKEN`

For people who already have a token. Get a **user access token** with the `user:read:chat` scope (with the Twitch CLI: `twitch token --user-token --scopes "user:read:chat"`) and put it in `.env`:

```
TWITCH_ACCESS_TOKEN=your-token
TWITCH_CHANNEL=channel-login
```

Leave `TWITCH_CHANNEL` empty to read the token owner's own channel. A pasted token cannot be renewed: when it expires the dashboard shows an error and you need a new one.

**Which one wins:** if `TWITCH_ACCESS_TOKEN` is set, it is used and the **Connect Twitch** button is switched off, with a note saying why. Remove that line and restart to use the button.

#### Try the button without a Twitch application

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

### Kick (not built)

Kick's official API delivers chat messages only as webhooks to a public internet address. This server listens on 127.0.0.1 only, so Kick cannot reach it without a tunnel or a hosted relay. That is a later decision, not a version 1 feature.

## Safety

- The server listens on 127.0.0.1 only and refuses requests addressed to any other host name.
- Control actions (open, start, end, simulator, Connect Twitch, Disconnect) need a secret token that only the dashboard page carries, a new one each time the server starts. A request that names another website as its origin is refused even with the token. Pages cannot be put in a frame.
- Chat names and text are treated as untrusted. Names are cut to 24 characters with control characters removed, text to 200 characters, and the pages write them as plain text, never as HTML.
- Secrets are read from the environment. `.env` is in `.gitignore`.
- The Twitch sign-in is kept in one private, git-ignored file and never sent to a page. The sign-in code is given only to the dashboard, not to the full view or the overlay.

## What has and has not been run live

Run, in a real browser, with the simulator:

- Two full rounds, 9 players and 20 players: open joining, joins, start, drops, winner, on the dashboard, the full view and the overlay at 400×300.
- A chatter named `<img src=x onerror=alert(1)>` joined, showed as plain text on all three pages, and happened to win.
- A repeated `!join` from the same chatter was ignored.
- The server was stopped and started again; the views reconnected and the dashboard's controls worked without a manual reload.

Not run live:

- **Twitch and YouTube adapters.** They are tested only against messages copied from the platforms' documentation and against fake connections. They have never connected to a real channel, because that needs an app registration and credentials.
- **Connect Twitch.** The button, the token renewal and every failure message were run in a real browser, but against the local fake of Twitch only. Nothing has run against the real Twitch.
- **OBS.** The pages have not been loaded in an OBS browser source.
- **A real crowd.** Nothing has been tried with real chat speed or more than 20 players on screen.

## Layout

```
server.js               HTTP server, live updates, control protection, start-up
src/game.js             join rules and the round engine
src/rng.js              seedable random source
src/adapters/           simulator, Twitch, YouTube
src/twitch-auth.js      Connect Twitch: sign-in, token renewal, the private token file
dev/fake-twitch.js      a local stand-in for Twitch, for tests and for trying the button
public/                 dashboard, full view, overlay (one script, one stylesheet)
test/                   node:test suites
```

No dependencies. The live updates are server-sent events, which browsers reconnect on their own.

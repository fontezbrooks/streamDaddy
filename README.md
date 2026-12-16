# streamDaddy

Chat games a streamer runs on their own stream, for Twitch chat and YouTube chat. An appDaddy Studios project; "streamDaddy" is a working name.

| Game | How it plays |
|---|---|
| **Trapdoors** | Viewers type `!join`, the trapdoors open one by one, and the last one standing wins. |
| **Rock paper scissors** | Chat votes `!rock`, `!paper` or `!scissors`: Twitch chat against YouTube chat, or one chat against you. |

![A Trapdoors round with 8 players left: BeanCounter's trapdoor rattles, but SnackGoblin is the one who falls. 7 are left, and MoonYeti's trapdoor starts to rattle.](docs/trapdoors.gif)

Trapdoors in the middle of a round. The players are fake chatters.

It runs on the streamer's own computer only: no accounts of ours, no payments, no database, nothing deployed.

![The home page: a card for each game, and the chats](docs/home.png)

## Start

Needs [Node.js](https://nodejs.org) 22.4 or newer, and [bun](https://bun.sh) 1.4 or newer (`bun upgrade` updates an older one).

```sh
git clone https://github.com/fontezbrooks/streamDaddy.git
cd streamDaddy
bun run start
```

From then on the last line is all you type, also after every `git pull`. It installs and builds what is missing or out of date, then starts. Only a start that has something to install needs the internet. (`npm start` does the same, also without bun.)

1. Open <http://127.0.0.1:4747/>.
2. **Choose a game.** It opens the game's dashboard. **All games** leads back. If a round or match is on in the other game, the page asks before it ends it.
3. Under **Your chats** press **Connect Twitch**, open the link and approve the code. You do this once: the sign-in is saved.
4. Go live on YouTube, then **paste the link of the stream** and press **Use this stream**. You do this once per stream. The first time, YouTube also needs [an API key](#youtube).

**Your chats** is the same on the home page and on both dashboards, and stays connected when you change the game. The line under the **Open** button says which real chats are in the round or match, and says so when there are none.

To try a game with no accounts, use **For testing: fake chatters** at the bottom of its dashboard.

## Add it to OBS

The server must be running on the same computer as OBS.

1. In OBS, add a source: **Browser**.
2. For a main scene: URL `http://127.0.0.1:4747/full`, width 1920, height 1080.
3. For a Just Chatting scene: URL `http://127.0.0.1:4747/overlay`, width 400, height 300. Its background is transparent; leave OBS's default custom CSS in place. It shows nothing between rounds. The full view then says that the next round or match is coming, and who won last.
4. Keep the dashboard in your own browser, not in OBS and not on stream.

Both games use these two sources: they show whichever game is selected, so nothing in OBS changes. They reconnect by themselves if the server restarts. A restart forgets the round in progress.

| | Full view | Overlay |
|---|---|---|
| Trapdoors | ![Trapdoors, full view mid-round](docs/full-view-running.png) | ![Trapdoors, overlay mid-round](docs/overlay-running.png) |
| Rock paper scissors | ![Rock paper scissors, full view during a vote](docs/rps-full-view-vote.png) | ![Rock paper scissors, overlay during a vote](docs/rps-overlay-vote.png) |

## The dashboards

| Trapdoors | Rock paper scissors |
|---|---|
| ![The Trapdoors dashboard while joining is open](docs/trapdoors-dashboard.png) | ![The rock paper scissors dashboard during a vote](docs/rps-dashboard.png) |

Open as many tabs as you like: one you are not looking at disconnects, and is up to date again when you come back to it. If a button gets no answer from the server, the page says so after 5 seconds.

(The pictures are from the local stand-ins for Twitch and YouTube.) The addresses are `/trapdoors` and `/rps`; `/` and `/dashboard` are the home page.

## Your chats

### Twitch

Press **Connect Twitch**. The page shows a short code and a link to Twitch's own sign-in page. Sign in as the streamer, check that Twitch shows the same code, and approve. The game asks for one permission: reading chat (`user:read:chat`). It reads your own channel unless `TWITCH_CHANNEL` names another one. **Disconnect Twitch** deletes the saved sign-in and tells Twitch to cancel it.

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

Two other ways, both optional:

<details><summary>Use your own Twitch application</summary>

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
</details>

<details><summary>Paste a token: <code>TWITCH_ACCESS_TOKEN</code></summary>

Get a **user access token** with the `user:read:chat` scope (with the Twitch CLI: `twitch token --user-token --scopes "user:read:chat"`) and put it in `.env` as `TWITCH_ACCESS_TOKEN`. It wins over the button, which is then not shown. It cannot be renewed: when it expires the page shows an error and you need a new one.
</details>

### YouTube

**Once: an API key.** In [Google Cloud](https://console.cloud.google.com/apis/library/youtube.googleapis.com) create a project, switch on **YouTube Data API v3** and create an API key. It is free. Put it in `.env` and restart:

```
YOUTUBE_API_KEY=your-key
```

**Per stream: the link.** Go live, copy the link of the stream and paste it under **Your chats**. Links from the watch page, the Share button (`youtu.be`), `youtube.com/live/` and YouTube Studio's live page all work, and so does the bare video id. A link to a channel, such as `youtube.com/@name/live`, does not: it does not say which stream. The link takes effect at once, a new one replaces the old one, and it is saved, so a restart during the stream keeps it. When the stream has ended, the page says so and asks for the new link. **Try again** asks YouTube again, for example when you pasted the link before you were live.

The stream must be public, with live chat on. Members-only and private chats cannot be read with an API key.

**The daily allowance.** Google gives each project 10,000 units a day. The game is connected to YouTube chat only while messages count, and each connection of about 10 seconds costs 5 units. A Trapdoors round costs about 30 with the one-minute join countdown, so about 333 rounds a day, or 150 when the countdown runs 5 times because too few players join. A rock paper scissors match of one round costs about 35, so about 285 matches a day, or 125 with two draw replays and 5 countdowns; a best of three 55 to 75, or up to 225. The game counts what it uses (YouTube does not tell). Both dashboards show the count, what a round or match uses and how many more that leaves today, and warn before it runs out. Then YouTube viewers cannot play until midnight Pacific time; Twitch is not affected. The figures are arithmetic and have not been measured on a real stream.

If YouTube refuses to push its chat, the game reads it every few seconds instead, by itself, and the page says so. That costs about twice as much.

### Kick (not built)

Kick delivers chat only to a public internet address, and this server listens on your own computer only.

## Trapdoors

- Viewers join with `!join` while joining is open. Nothing else in chat does anything, and `!join` does nothing at any other time.
- A second `!join` from the same player does nothing. A player is a platform plus a user id, so "Sam" on Twitch and "Sam" on YouTube are two players.
- **Open round** opens joining and starts the join countdown, 1 minute unless changed. Nothing counts down before the streamer presses it. At zero the round starts by itself. **Start now** starts it sooner.
- The player limit (50 unless changed) is a maximum, not a number to wait for. If it is reached before the countdown ends, the round starts at once. `0` means no limit.
- A round needs 2 players. If the countdown ends with fewer, joining stays open and the countdown starts again; the views and the dashboard say how many more players are needed. After 5 countdowns in a row with fewer than 2 players, joining closes by itself, exactly as **End round** does: the screen clears, auto is switched off, and the dashboard says why. A round that starts sets the count back to zero. Press **Open round** to start over.
- The 5 is fixed in the code (`MAX_EMPTY_COUNTDOWNS` in `games/trapdoors/game.js`); it is not a dashboard setting.
- A round lasts 30 seconds plus 3 seconds per player, never less than 1 minute and never more than the longest round set on the dashboard (5 minutes unless changed). With that default: 2 players take 1 minute, 10 take 1 minute, 50 take 3 minutes, 90 or more take 5 minutes. There is always a winner by the end.
- The overlay and the full view show the join countdown, then the round's time left. They count from the server's time, so a page that loads or reconnects midway, or a computer with a wrong clock, still shows the right time.
- Nothing opens by itself unless you tick **Auto rounds**, under the buttons.
- **End round** stops everything, also a round that auto is about to open, with no winner, and clears the screen. It also switches auto off. **Open round** works again at once.
- Every player has the same chance. The server shuffles the players with a seeded random source when the round starts; the shuffle is the drop order and the last name is the winner. The pages only ever receive what has already happened.

| Setting | Default | Allowed | Applies |
|---|---|---|---|
| Join countdown | 60 seconds | 5 to 600 | From the next countdown. |
| Longest round | 300 seconds | 10 to 3600 | From the next round. |
| Player limit | 50 | 0 (no limit), or 2 to 1000 | At once. |
| Auto rounds | off, at every start | on or off | At once. A winner stays up for 10 seconds, then joining reopens, until **End round**. |

## Rock paper scissors

1. Press **Open match**. With one chat connected, that chat plays against you. With both, Twitch chat plays YouTube chat. The kind is fixed when the match opens; **Kind of match** can set it, to test with fake chatters.
2. Viewers type `!join`. The vote needs one player on each side.
3. They vote with `!rock`, `!paper` or `!scissors`, as often as they like; the last one counts. Against a chat, click your hand under **Your pick**. If you do not, the house picks at random.
4. When the clock ends, votes still count for a few seconds, for viewers who see the stream late. Then both hands open. A draw is replayed, twice at most.
5. **Rematch** plays another one. Nothing opens by itself unless you tick **Auto rematch**, under the buttons. The rounds of a best of three or five do follow on by themselves.

**End match** stops everything, also a rematch that auto is about to open, and switches auto off. **Open match** works again at once.

**Votes are private until the reveal.** Nothing sent to the pages before then shows a vote or your pick, and the dashboard never shows which hand you picked. What it cannot hide is your mouse, and **Show the split**, so keep the dashboard off the stream.

**If a chat drops** with no votes in, the round is played again, once; if it is still down then, the match ends with no winner. Votes already in stand.

| Setting | Default | Allowed |
|---|---|---|
| Join countdown | 30 seconds | 5 to 600 |
| Vote time | 20 seconds | 10 to 60 |
| Grace for stream delay | 8 seconds | 0 to 30. Raise it if your viewers see the stream later than that. |
| Points to win | 1 | 1, 2 (best of three) or 3 (best of five) |
| Auto rematch | off, at every start | on or off, at once. A winner stays up for 10 seconds, then joining reopens, until **End match**. |

YouTube votes count by the time they were typed, compared with this computer's clock, so the clock should be right. All the rules and why they are so: the [spec](docs/specs/rock-paper-scissors.md).

## Settings files

Settings from the dashboards (all but **Auto rounds** and **Auto rematch**, which are off at every start) and the YouTube stream are kept in `.streamdaddy-settings.json`, and the count of YouTube units in `.streamdaddy-youtube-quota.json`, both in the top folder and git-ignored. Delete the first to go back to the defaults.

These go in a `.env` file in the top folder (copy `.env.example`). All are optional:

| Variable | Default | Meaning |
|---|---|---|
| `YOUTUBE_API_KEY` | unset | Needed for YouTube chat. See [YouTube](#youtube). |
| `PORT` | `4747` | Port on 127.0.0.1. |
| `MAX_PLAYERS` | `50` | Trapdoors' player limit until one is saved on its dashboard. |
| `SEED` | random | A fixed number makes every round repeatable. Testing only. |
| `TWITCH_CLIENT_ID`, `TWITCH_ACCESS_TOKEN`, `TWITCH_CHANNEL` | unset | See [Twitch](#twitch). |

## Safety

- The server listens on 127.0.0.1 only and refuses requests addressed to any other host name.
- Control actions need a secret token that only the home page and the dashboards carry, a new one each time the server starts. A request that names another website as its origin is refused even with the token. Pages cannot be put in a frame.
- Chat names and text are untrusted: cut to length, control characters removed, and written as plain text, never as HTML.
- The YouTube API key goes to YouTube and nowhere else: never to a page, a log or an error message. The Twitch sign-in is kept in one private file and never sent to a page.

## What has not been run live

On 15 December 2026 a rock paper scissors match was played with the real Twitch and YouTube chats at once, and the votes counted. On the real Twitch, one `!join` in Trapdoors has worked too. Everything else has been played in a real browser with fake chatters and with local stand-ins for Twitch and YouTube. What nobody has seen or measured yet:

- **The rest of YouTube chat on a real stream:** how long a connection lasts, what happens when the stream ends, and the unit figures. These are built from Google's documentation.
- **A whole Trapdoors round with real viewers**, and YouTube viewers in Trapdoors.
- **OBS itself.** The pages have only been opened in a desktop browser.
- **A real crowd**, and Windows or Linux.

## For developers

```sh
npm test                 # every test; needs no install and no build
bun run build            # the React pages, into dist/
bun run check            # the type check
npm run fake-twitch      # the game on port 4748 with a local stand-in for Twitch
npm run fake-youtube     # the game on port 4749 with a local stand-in for YouTube
```

The stand-ins print links that act as Twitch, YouTube and the viewers: approve a sign-in, type in chat, end the stream, cut the network. `USED=9950 npm run fake-youtube` starts with 9,950 units counted, to see the warning.

**A start uses the Twitch sign-in saved in your home folder and reads that chat.** To start the game without it, give it an empty home: `HOME=$(mktemp -d) bun run start`.

```
shared/
  start.js, prepare.js       `bun run start`: install and build what is out of date, then start
  server.js, pages.js        HTTP server, live updates, control protection, saved settings; which address shows which page
  adapters/, twitch-auth.js  simulator, Twitch, YouTube; Connect Twitch
  youtube-link.js            finds the video id in a pasted link
  rules.js, rng.js           what every game's rules use
  ui/                        the design library: tokens.css (the look), ui.css and the React components, the chats panel;
                             stream.js and requests.js, how every page talks to the server
  home/                      the home page
  dev/, test/                the stand-ins; tests
games/
  trapdoors/                 game.js (rules), web/ (dashboard, React), public/ (full view and overlay, plain files), test/
  rock-paper-scissors/       rps.js (rules), web/ (dashboard, and one page that is the full view and the overlay), test/
```

- **To change the look** edit `shared/ui/tokens.css`. The home page, both dashboards and the pages on stream take their colours from it.
- **A new game** gets a folder in `games/` with its rules, tests and a React page in `web/` built from `shared/ui`. Name it in `shared/server.js`, `shared/pages.js`, `shared/prepare.js`, `shared/ui/games.ts` and `vite.config.ts`. There is no plugin system.
- The server runs on Node with no packages. React, Vite and TypeScript are for the pages only.

<details><summary>A one-off test: can Twitch keep votes out of chat?</summary>

A one-off test to run on your own channel. Twitch can hold back a message that contains a blocked term, show it only to you and your moderators, and still send it to this app. If that works for `!rock`, `!paper` and `!scissors`, viewers can vote without anyone reading it. So far this has only been tried against the local fake of Twitch.

**Before you start**

- A second Twitch account that is a plain viewer on your channel, signed in on your phone or in a private browser window. Its messages must be able to appear in your chat, so check follower-only or verified-phone settings.
- You do not need to be live, and offline is better: while the test runs, anyone's message with one of the words is held too.
- Stop streamDaddy if it is running.

**Run it**

1. In the top folder of the repo: `npm run test-hidden-votes`, then press Enter.
2. Open the link it prints in the browser where you are signed in as the streamer, check the code and approve.
3. Answer `y` if it names your streaming channel.
4. Type what it tells you, from the account it names, and answer its questions. It prints where every message went. For two parts you give the second account the VIP and then the moderator role and take it away again; type `s` to skip a part.
5. Copy the result at the end. It holds no account names or ids, but read your own words in line 6 before you paste it.

It takes about 10 minutes. **Ctrl+C** stops it at any time and cleans up.

**The permissions it asks for**, for this test only:

| Permission | Why |
|---|---|
| `user:read:chat` | To see whether a vote shows up in normal chat |
| `moderator:manage:automod` | To receive the held messages, and to clear the test's own without publishing them |
| `moderator:manage:blocked_terms` | To add the three words and remove them again |

The game itself still asks only for `user:read:chat`. The test does not read or change the game's saved sign-in. Its own token is never written to disk and is cancelled at the end.

**What it changes on your channel:** it adds the three words to your blocked terms, and one or two other spellings of `!rock` if a plain "rock" gets caught. It removes them at the end, on Ctrl+C, when a question stays unanswered for 10 minutes, and at the next start after a crash. A word that was already on your list stays. It posts nothing in chat and changes no AutoMod setting. If the clean-up cannot reach Twitch, it names the words that are left: start the test again, or remove them in Creator Dashboard, Settings, Moderation, Blocked terms and phrases.
</details>

## How we work

- `main` on GitHub is the source of truth. Nobody pushes to it directly.
- Every change gets its own branch (`feat/...`, `fix/...`, `docs/...`) and a pull request.
- Fontez reviews and merges the pull request.
- After a merge, update local `main`: `git switch main && git pull`.

## Licence

[MIT](LICENSE)

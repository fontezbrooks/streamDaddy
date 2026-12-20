<h1 align="center">
  <img src="docs/banner.svg" alt="streamDaddy" width="560">
</h1>

<h4 align="center">Chat games a streamer runs on their own stream, for Twitch and YouTube chat. Part of appDaddy Studios.</h4>

<p align="center">
  <img src="https://img.shields.io/github/last-commit/fontezbrooks/streamDaddy?style=flat-square" alt="Last commit">
  <img src="https://img.shields.io/github/license/fontezbrooks/streamDaddy?style=flat-square&amp;label=licence&amp;color=blue" alt="Licence: MIT">
  <img src="https://img.shields.io/badge/runs%20on-your%20own%20computer-555?style=flat-square" alt="Runs on your own computer">
</p>

<p align="center">
  <a href="#status">Status</a>&nbsp;•
  <a href="#start">Start</a>&nbsp;•
  <a href="#the-games">The games</a>&nbsp;•
  <a href="#add-it-to-obs">Add it to OBS</a>&nbsp;•
  <a href="#your-chats">Your chats</a>&nbsp;•
  <a href="#what-has-not-been-run-live">Not run live yet</a>&nbsp;•
  <a href="#how-it-is-built">How it is built</a>&nbsp;•
  <a href="#tests">Tests</a>&nbsp;•
  <a href="#docs">Docs</a>&nbsp;•
  <a href="#licence">Licence</a>
</p>

---

<table><tr><td>

**streamDaddy** runs chat games on the streamer's own computer only: no accounts of ours, no payments, no database, nothing deployed. Viewers play by typing in Twitch chat or YouTube chat. "streamDaddy" is a working name.

<img src="docs/trapdoors.gif" width="100%" alt="A Trapdoors round with 8 players left: BeanCounter's trapdoor rattles, but SnackGoblin is the one who falls. 7 are left, and MoonYeti's trapdoor starts to rattle.">
<p align="right"><sub>Trapdoors in the middle of a round. The players are fake chatters.</sub></p>

</td></tr></table>

## Status

**Working, not released.** There is no package and no download: you run it from a copy of this repository. On 15 December 2026 a rock paper scissors match was played with the real Twitch and YouTube chats at once. Nearly everything else has only been played with fake chatters and local stand-ins: see [what has not been run live](#what-has-not-been-run-live).

## Start

1. Install [Node.js](https://nodejs.org) 22.18 or newer, and [bun](https://bun.sh) 1.4 or newer (`bun upgrade` updates an older one).
2. Get the code and start it:

   ```sh
   git clone https://github.com/fontezbrooks/streamDaddy.git
   cd streamDaddy
   bun run start
   ```

   From then on the last line is all you type, also after every `git pull`. It installs and builds what is missing or out of date, then starts. Only a start that has something to install needs the internet. (`npm start` does the same, also without bun.)
3. Open <http://127.0.0.1:4747/> and **choose a game**. It opens the game's dashboard. **All games** leads back. If a round or match is on in the other game, the page asks before it ends it.
4. Under **Your chats** press **Connect Twitch**, open the link and approve the code. You do this once: the sign-in is saved.
5. Go live on YouTube, then **paste the link of the stream** and press **Use this stream**. You do this once per stream.

> [!NOTE]
> The first time, YouTube also needs a free API key. [How to get one](#youtube).

To try a game with no accounts, use **For testing: fake chatters** at the bottom of its dashboard.

![The home page: a card for each game, and the chats](docs/home.png)

## The games

| Game | How it plays |
|---|---|
| **Trapdoors** | Viewers type `!join`, the trapdoors open one by one, and the last one standing wins. |
| **Rock paper scissors** | Chat votes `!rock`, `!paper` or `!scissors`: Twitch chat against YouTube chat, or one chat against you. |

All the rules, and what each setting does: [docs/games.md](docs/games.md).

### The dashboards

| Trapdoors | Rock paper scissors |
|---|---|
| ![The Trapdoors dashboard while joining is open](docs/trapdoors-dashboard.png) | ![The rock paper scissors dashboard during a vote](docs/rps-dashboard.png) |

Open as many tabs as you like: one you are not looking at disconnects, and is up to date again when you come back to it. If a button gets no answer from the server, the page says so after 5 seconds.

(The pictures are from the local stand-ins for Twitch and YouTube.) The addresses are `/trapdoors` and `/rps`; `/` and `/dashboard` are the home page.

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

## Your chats

**Your chats** is the same on the home page and on both dashboards, and stays connected when you change the game. The line under the **Open** button says which real chats are in the round or match, and says so when there are none.

### Twitch

Press **Connect Twitch**. The page shows a short code and a link to Twitch's own sign-in page. Sign in as the streamer, check that Twitch shows the same code, and approve. The game asks for one permission: reading chat (`user:read:chat`).

### YouTube

**Once: an API key.** In [Google Cloud](https://console.cloud.google.com/apis/library/youtube.googleapis.com) create a project, switch on **YouTube Data API v3** and create an API key. It is free. Put it in a `.env` file in the top folder (copy `.env.example`) and restart:

```
YOUTUBE_API_KEY=your-key
```

**Per stream: the link.** Go live, copy the link of the stream and paste it under **Your chats**. The stream must be public, with live chat on. Members-only and private chats cannot be read with an API key.

Google's free daily allowance limits how many rounds or matches YouTube viewers can play in a day. Both dashboards show how many are left.

Kick is not built. How long a sign-in lasts, where it is kept, the allowance and every setting: [docs/chats-and-settings.md](docs/chats-and-settings.md).

## What has not been run live

On 15 December 2026 a rock paper scissors match was played with the real Twitch and YouTube chats at once, and the votes counted. On the real Twitch, one `!join` in Trapdoors has worked too. Everything else has been played in a real browser with fake chatters and with local stand-ins for Twitch and YouTube. What nobody has seen or measured yet:

- **The rest of YouTube chat on a real stream:** how long a connection lasts, what happens when the stream ends, and the unit figures. These are built from Google's documentation.
- **A whole Trapdoors round with real viewers**, and YouTube viewers in Trapdoors.
- **OBS itself.** The pages have only been opened in a desktop browser.
- **A real crowd**, and Windows or Linux.

## How it is built

The server runs on Node with no packages. Node runs its TypeScript files as they are, with no build; that is why it has to be 22.18 or newer. React, Vite and the TypeScript package are only for the pages and the type check.

```
shared/
  start.ts, prepare.ts       `bun run start`: install and build what is out of date, then start
  server.ts, pages.ts        HTTP server, live updates, control protection, saved settings; which address shows which page
  adapters/, twitch-auth.ts  simulator, Twitch, YouTube; Connect Twitch
  request-limit.ts           how long a request to Twitch or YouTube may take
  youtube-link.ts            finds the video id in a pasted link
  rules.ts, rng.ts           what every game's rules use
  types.ts, read.ts          the types the modules share; reading data from outside, which could be anything
  messages.ts                the types of what goes between the server and the pages
  ui/                        the design library: tokens.css (the look), ui.css and the React components, the chats panel;
                             stream.ts and requests.ts, how every page talks to the server
  home/                      the home page
  dev/, test/                the stand-ins; tests
games/
  trapdoors/                 game.ts (rules), web/ (dashboard, React; full view and overlay, with no React), test/
  rock-paper-scissors/       rps.ts (rules), web/ (dashboard, and one page that is the full view and the overlay), test/
```

- **To change the look** edit `shared/ui/tokens.css`. The home page, both dashboards and the pages on stream take their colours from it.
- **A new game** gets a folder in `games/` with its rules, tests and a React page in `web/` built from `shared/ui`. Name it in `shared/server.ts`, `shared/pages.ts`, `shared/prepare.ts`, `shared/ui/games.ts` and `vite.config.ts`. There is no plugin system.

### Safety

- The server listens on 127.0.0.1 only and refuses requests addressed to any other host name.
- Control actions need a secret token that only the home page and the dashboards carry, a new one each time the server starts. A request that names another website as its origin is refused even with the token. Pages cannot be put in a frame.
- Chat names and text are untrusted: cut to length, control characters removed, and written as plain text, never as HTML.
- The YouTube API key goes to YouTube and nowhere else: never to a page, a log or an error message. The Twitch sign-in is kept in one private file and never sent to a page.

## Tests

```sh
npm test                 # the tests of the game and the server; needs no install and no build
bun run build            # the pages, into dist/
bun run check            # the type check, and a test that nothing goes around it
bun run test:pages       # the built pages in Google Chrome, and a real first start; needs the internet
bun run verify           # all of these, one after the other
npm run fake-twitch      # the game on port 4748 with a local stand-in for Twitch
npm run fake-youtube     # the game on port 4749 with a local stand-in for YouTube
```

GitHub runs the same on every pull request, on Node 22.18 and on Node 26. `npm test` fails when less of the code is covered than the limits in `package.json`.

What the server sends and what the pages on stream look like is recorded in `shared/test/fixtures/`, and the tests compare with it. When a change is meant to show there, `shared/test/recorded.ts` says how to record again.

The stand-ins print links that act as Twitch, YouTube and the viewers: approve a sign-in, type in chat, end the stream, cut the network. `USED=9950 npm run fake-youtube` starts with 9,950 units counted, to see the warning.

**A start uses the Twitch sign-in saved in your home folder and reads that chat.** To start the game without it, give it an empty home: `HOME=$(mktemp -d) bun run start`.

To test whether Twitch can keep votes out of chat, on your own channel: [docs/hidden-votes-test.md](docs/hidden-votes-test.md).

## Docs

- [Chats and settings](docs/chats-and-settings.md): what runs out and when, your own Twitch application, YouTube's daily allowance, the settings files.
- [The games](docs/games.md): the rules and settings of both games.
- [The rock paper scissors spec](docs/specs/rock-paper-scissors.md): all its rules and why they are so.
- [The hidden votes test](docs/hidden-votes-test.md): can Twitch keep votes out of chat?
- [How we work](CONTRIBUTING.md): branches, pull requests and merging.

## Licence

[MIT](LICENSE)

Part of [appDaddy Studios](https://www.appdaddystudios.com)

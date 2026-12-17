# streamDaddy: timed rounds, auto rounds and the built-in Twitch app (2026-12-14)

Rounds now run on timers. **Open round** starts a 1-minute join countdown, the round starts by itself, and it lasts at most 5 minutes. The player limit is a maximum that starts the round early, not a number the game waits for. Auto rounds, the dashboard settings, the built-in Twitch client ID and the move of the saved sign-in are all built. `npm test` passes, 100 of 100. Nothing here has run against the real Twitch or YouTube, and nothing is committed.

## How long rounds take

The pacing is unchanged: 30 seconds plus 3 seconds a player, at least 1 minute unless the longest round is set shorter. The longest round set on the dashboard (5 minutes by default) is now the cap, where 3 minutes used to be.

| Players | Round length |
|---|---|
| 2 | 1 minute |
| 10 | 1 minute |
| 50 | 3 minutes |
| 100 | 5 minutes (5.5 by the formula, cut to the cap) |

Rounds reach the 5-minute cap at 90 players. Above that the drops come faster so there is still a winner at 5 minutes.

## What changed

1. **Join countdown.** Open round (the old "Open joining" button) opens joining and starts the countdown, 60 seconds by default. At zero the round starts. Nothing counts down before the button is pressed. **Start now** (the old "Start round") still starts early.
2. **Player limit.** 50 by default. Reaching it starts the round at once. 0 means no limit. The views say "20 players in", never "2 of 50". The dashboard says "(20 in, the round starts at 50)".
3. **Too few players.** If the countdown ends with fewer than 2 players, joining stays open and the countdown starts again. The views say "1 in. Need 1 more player" and the dashboard says "Need 1 more player before a round can start; the countdown restarts until then."
4. **Countdowns on screen.** Overlay, full view and dashboard show "Starts in 0:42", then "0:42 left", then with auto on "Next round in 0:08". Every update from the server carries the server's time, and the page counts on from there with its own stopwatch, not its clock. A page that loads or reconnects midway shows the right time.
5. **Auto rounds.** A switch on the dashboard, off by default. A finished round shows its winner for 10 seconds, then joining reopens with its countdown.
6. **End round** stops the countdown or the round with no winner, and switches auto off.
7. **Round settings on the dashboard:** join countdown (5 to 600 seconds), longest round (10 to 3600 seconds), player limit (0, or 2 to 1000), auto. The server checks them and refuses bad values with a plain reason; the old values stay. Auto and the limit apply at once. The countdown and round length apply from the next countdown and round. They are kept in `.streamdaddy-settings.json` in the game's folder (git-ignored). `MAX_PLAYERS` in `.env` is the starting value until settings are saved once.
8. **Built-in Twitch app.** The client ID from `.env` is now the default in `server.js`. `TWITCH_CLIENT_ID` in the environment still wins. Before putting it in the code I checked, without printing any value, that it has the shape of a client ID, that it is the client ID the working sign-in was made with, and that it is not equal to or part of any token or key in `.env` or the sign-in file. No token, secret or API key is in the code.
9. **Saved sign-in moved.** It now lives in the user's settings folder: `~/Library/Application Support/streamDaddy/twitch-tokens.json` on macOS, `%APPDATA%\streamDaddy` on Windows, `~/.config/streamDaddy` on Linux. At start-up an existing `.twitch-tokens.json` in the game's folder is copied there, made private (folder 0700, file 0600), and only then removed from the old place. A sign-in already in the new place is never overwritten. If the new folder cannot be written, the old file stays and keeps working.
10. **No sound or notification** when chat drops. None was added.

## YouTube quota with auto rounds

Reading YouTube chat costs 5 units a read, about one read every 5 seconds, and only while joining is open. That is 3,600 units for every hour that joining is open, so the free 10,000 units last 2.8 hours of open joining.

| Use | Joining is open | The 10,000 units last about |
|---|---|---|
| Auto on, 5-minute rounds (90 or more players) | 1 minute in 6 | 17 hours |
| Auto on, 3-minute rounds (50 players) | 1 minute in 4 | 11.5 hours |
| Auto on, 1-minute rounds (up to 10 players) | 1 minute in 2 | 6 hours |
| Joining open and nobody joins (the countdown keeps restarting) | always | 2.8 hours |

With the defaults and a small chat, auto rounds use up the quota in about 6 hours. That is inside a long stream, so the dashboard shows this warning when auto is on, YouTube is set up, and the small-round figure is under 8 hours:

> With auto rounds on, YouTube's free daily allowance for reading chat lasts about 6 hours of small rounds, and under 3 hours if nobody joins. After that YouTube viewers cannot join until the next day. A shorter join countdown makes it last longer.

The last row applies with auto off too. A round opened and then forgotten, with nobody joining, keeps joining open until End round is pressed. It did the same before this change. See question A.

These figures are arithmetic. They assume YouTube asks for 5 seconds between reads; it can ask for more or less.

## What I ran

- **`npm test`: 100 tests, 100 pass, 0 fail** (Node 24, no packages). It was 74. The 26 new ones: 16 for the game, 5 for the server, 1 for the YouTube quota, 4 for the sign-in move. Line coverage 94.9% overall, `src/game.js` 100%, `src/twitch-auth.js` 100%.
- **Tests first.** Each group was written before its code and seen failing: 16 game tests failed, then 9 server, quota and sign-in tests failed. One server test (a damaged settings file) passed before any code, because falling back to the defaults needs no code.
- **Time in tests** is a clock passed into the game, plus Node's fake timers for the one test that drives the server's own clock through a countdown, a round and an auto reopen. No test waits.
- **A fault the tests found:** the settings file was written in place, and a test read it half-written. It is now written beside the real file and renamed over it.
- **Existing tests:** all 74 still pass. One was renamed, because its rule changed on purpose: "planRound lasts 1 to 3 minutes" is now "1 to 5 minutes" (its check uses the cap constant, which went from 3 minutes to 5). One passes unchanged but now means something different: "players per round are capped" still ends with 3 players at a limit of 3, and the round has now started.
- **Real browser (Chrome through Playwright), simulator only, port 4750, temporary files.** Settings: 10-second countdown, 20-second longest round, auto on.
  - Open round with nobody in: all three pages showed that 2 more players were needed, with the countdown.
  - 6 fake chatters: "6 players in", "Starts in 0:08". The overlay was reloaded mid-countdown and showed the same time.
  - The round started by itself. All three pages showed "0:17 left". Full view and overlay were reloaded mid-round and showed the same time, and the progress bar was at the right place.
  - Winner, then "Next round in 0:09", then joining reopened by itself 10 seconds later. Three more chatters, a second (auto) round, a second winner.
  - The third countdown opened by itself. End round during it: all pages cleared, the auto box unticked itself, and 13 seconds later nothing had reopened.
  - The overlay page's computer clock was set one hour wrong for the whole run. Its countdown matched the other pages.
  - A player limit of 1 was refused with "The player limit must be 0 (no limit) or a whole number from 2 to 1000."
  - With a pretend YouTube connection and auto on at the defaults, the warning above appeared. It went away with a 10-second countdown.
  - A 20-player round with a 15-second countdown, for the README pictures.
- **A fault the browser found:** on the overlay, "Need 2 more players" plus the countdown did not fit on one line. The words moved to the line below the headline, and the timer shows the time alone in that case.
- **Start-up path with a made-up sign-in.** A copy of the code with a made-up `.twitch-tokens.json` and a temporary home folder: the file arrived in the new folder with the same content, folder 0700, file 0600, and the old copy was gone. With no `TWITCH_CLIENT_ID` set, the Connect Twitch button was on, from the built-in client ID. `MAX_PLAYERS=0` gave no limit. `MAX_PLAYERS=1` refused to start with a plain message. No request went to Twitch.
- **Fontez's own files.** `.env` and `.twitch-tokens.json` were not printed, copied, logged or changed, and the real settings folder was not created. The real `server.js` start-up was never run in this folder.
- **Pictures.** Retaken: `dashboard-winner.png`, `full-view-running.png`, `full-view-winner.png`, `overlay-running.png`, `overlay-winner.png`. New: `dashboard-countdown.png`, `full-view-countdown.png`, `overlay-countdown.png`. `dashboard-twitch-code.png` is unchanged; that part of the dashboard did not change.

## What has not been run

- **Anything against the real Twitch or YouTube.** No timed or auto round has run with real chat.
- **The move of Fontez's real sign-in.** It happens the next time he starts the game.
- **The built-in client ID with no `.env` line, against the real Twitch.** It is the same value his working sign-in used, but only his own start will prove it.
- **Full-length timers.** The 1-minute countdown and 5-minute round ran on fake clocks only. The browser run used 10 to 60 seconds.
- **More than 20 players on screen.** 50 and 100 players are covered by tests, not by eye.
- **Windows and Linux** for the settings folder and the move. The folder choice is tested; the files were only moved on macOS.
- **OBS**, as before.
- **A reviewer.** The project rules ask for reviewer subagents after code changes. The task said no subagents, so I reviewed the diff myself.

## Choices Fontez might disagree with

1. **The round's time left counts to when this round will end**, not to 5 minutes. A 6-player round shows "1:00 left" at the start. The 5 minutes is a cap, and small rounds are not stretched, as the task said.
2. **Settings are in seconds**, not minutes: 60 and 300. It keeps one unit and allows short test rounds.
3. **Auto never opens the first round.** The streamer presses Open round once; auto takes over after the first winner.
4. **End round's "auto off" is saved**, so auto is still off after a restart.
5. **Changing the countdown or round length mid-countdown or mid-round does not touch the one running.**
6. **Lowering the player limit to the number already in starts the round at once.**
7. **The widest allowed values are generous**: countdown 5 to 600 seconds, round 10 to 3600 seconds, limit up to 1000. A very short round with many players drops several players a second.
8. **With fewer than 2 players the on-screen timer is a bare "0:42"** without "Starts in", because the round will not start at zero.
9. **The settings file stays in the game's folder**, as the task said, while the sign-in moved to the user's settings folder. They could live together later.
10. **The YouTube warning uses 8 hours** as "a normal stream would not be longer", and the small-round case as the figure.
11. **The buttons were renamed** to "Open round" and "Start now".
12. **The "wrong client ID" message** now reads "If TWITCH_CLIENT_ID is set in the .env file, check it or remove it", since most streamers will have no such line.

## What Fontez must do

1. Stop the game if it is running and start it again with `npm start`. The saved sign-in moves to `~/Library/Application Support/streamDaddy/`.
2. Check the dashboard says **Connected as tezzyusa**. If it says "Not connected", press Connect Twitch once more and tell a worker.
3. Press **Open round**, type `!join` from two accounts (or add one fake chatter), and watch one timed round on the overlay.
4. Optional: the `TWITCH_CLIENT_ID=` line in `.env` is no longer needed. It can stay; it holds the same value.

## Questions only Fontez can answer

### A. Should joining close by itself when nobody joins?

Today, if a round is opened and fewer than 2 people join, the countdown restarts for ever. On YouTube that uses up the day's free quota in 2.8 hours. On Twitch it costs nothing, but the overlay keeps saying "Type !join in chat".

- **Option 1 (recommended):** After 5 countdowns in a row with fewer than 2 players, close joining, switch auto off and say so on the dashboard. Small change.
- **Option 2:** Leave it. The streamer presses End round.
- **Option 3:** Make the number of tries a dashboard setting.

### B. Is "time left" on the views what you want?

It shows the time until this round ends, so viewers can see exactly when the last drop comes.

- **Option 1 (recommended, built):** Show it. It is what was asked, and the progress bar already gave the same information.
- **Option 2:** Show it on the dashboard only, and keep the ending a surprise on stream.

### C. Should the settings be in minutes?

- **Option 1 (recommended, built):** Seconds for both.
- **Option 2:** Countdown in seconds, round length in minutes. Reads more naturally, but the shortest round becomes 1 minute.

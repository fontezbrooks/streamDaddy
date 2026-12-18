# Rock paper scissors: Twitch chat against YouTube chat

A spec, written 14 December 2026. All six [build steps](#build-steps) are built. Since then YouTube chat is pushed and no longer read every few seconds: see [YouTube pushes its chat](#youtube-pushes-its-chat). Platform facts were checked that day against the numbered [sources](#sources). What I could not confirm is marked **not confirmed**.

Fontez answered the open questions the same day. His answers are in [Decisions](#decisions-14-december-2026) and the rest of the spec follows them. What comes after this proof of concept is in [Next phase](#next-phase-votes-nobody-can-read).

## Summary

**Is it possible?** Yes, as a game. Not in the exact form asked for.

**What is different from what you asked for:**

1. **Twitch viewers cannot click an OBS overlay.** A browser source is drawn into the video, so viewers receive pixels. Clicking on the video needs a Twitch Extension: a web page that Twitch itself places over the player.
2. **Our own Extension would end "runs on your computer only".** It needs a public server, Twitch reviews every version (8 to 14 days), and on phones it does not sit on the video.
3. **The app can start, close and count a YouTube poll, but cannot hide the results.** Anyone who has voted sees the running count. It also needs a Google sign-in with channel management permission. Today the app only has an API key.
4. **Clicks and polls are anonymous.** The app gets counts, not names, so neither can be limited to people who typed `!join`.

**What gets built:** both chats vote by typing `!rock`, `!paper` or `!scissors`. This works with the sign-ins the app already has, on desktop, phone and TV, with no server, no review and no new permission. The overlay is what you described: a purple hand, a red hand, a countdown and a reveal. Twitch clicks and the YouTube poll are not planned (decisions 1 and 3).

**The condition on that:** votes stay private until the results are announced. Nothing streamDaddy puts on stream shows or hints at the split before the reveal. See [the rule](#votes-are-private-until-the-reveal).

![The reveal on the full view: Twitch chat's purple hand shows paper, YouTube chat's red hand shows scissors. YouTube chat takes the point and it is 1 to 1. Under each hand is how that chat voted, and below that the clutch pick, WaffleBaron.](rock-paper-scissors-reveal.png)

The real game in round 2 of a best of three, played with the local stand-ins for Twitch and YouTube. The names and votes are invented.

## What the platforms allow

| Question | Answer | Source |
|---|---|---|
| Click an OBS browser source? | No. The only clickable layer over Twitch video is an Overlay Extension. | 1, 2 |
| What our own Extension needs | A front end uploaded to Twitch, and our own backend on a public `https` address to receive clicks. Twitch only allows `https` and `wss` connections, so the page cannot reach 127.0.0.1. | 3, 4 |
| Review | Every version, 8 to 14 days at present. An Extension judged inappropriate is rejected for good. | 4 |
| Test with a few viewers first | Yes: before review only accounts on your test list see it. A real audience needs a passed review, even on your own channel. | 4 |
| Who can install it | Anyone, or only the channels on a list you set before review. | 4 |
| Phones and TVs | On the phone app it shows as a panel beside chat, not on the video, and only if we build a mobile view (from Twitch's developer forum, not the docs). TV apps: **not confirmed**, assume no. | 5 |
| Knowing who clicked | An opaque id, stable for a logged-in viewer: enough for one vote each. The real id only if the viewer shares it. Logged-out viewers get a new id on every load and must not count. | 2, 3 |
| Delay | An Extension is told each viewer's delay. No other method knows it. | 6 |
| Heat, an existing click Extension | Sends each click to the streamer as x and y over a WebSocket, so the app could read clicks with no server of ours. But: one hobby developer, no licence, no terms, last code change March 2023, desktop only, and anyone with the channel id can read the click feed. Whether it still runs: **not checked**. | 7 |
| Twitch Polls API | Partners and affiliates only. Needs a new permission, `channel:manage:polls`. 2 to 5 choices, 15 to 1800 seconds. The app can read counts. Whether viewers see results while it runs: **not confirmed** (I believe they do). | 8 |
| YouTube poll: start, read, end | Yes, by the channel owner. The call that closes the poll returns the final counts. | 9, 10 |
| YouTube poll: sign-in, quota | OAuth, not an API key. 20 units to start and 20 to close, against 5 per chat read and 10,000 a day. Google's code sign-in, the same kind as Connect Twitch, covers it. | 9, 11, 12 |
| YouTube poll: hidden results | Not from voters: the count goes to the owner and to "a user who has voted". Reading counts from the app while the poll runs: **not confirmed**. | 13 |
| YouTube poll: limits | 2 to 4 options, 35 characters each. One poll per chat. No length setting, so the app closes it. A vote cannot be changed. | 9, 13, 14 |
| Google sign-in limits | A "Testing" app signs you out every 7 days. An unverified published app can be approved by 100 accounts ever. Fine for you alone; other streamers would need Google's verification or their own Google project. | 15 |
| Delay in seconds | YouTube: most viewers under 5 seconds on ultra-low latency, under 10 on low, more on normal. Twitch publishes no number; commonly reported are 2 to 5 seconds on low latency and 10 to 15 on normal (**not official**). | 16 |

## Votes are private until the reveal

Fontez's condition for typed votes: "as long as the votes are private until the results are announced. Otherwise users from other platforms can just watch stream and see which option will win".

This is a hard rule, not a default. **The split** means anything that says or hints which hand a side is choosing: per-hand counts or percentages, any one person's vote, which hand leads, how close it is, and the hand each side ends up throwing.

**Nothing that can appear on stream shows or hints at the split before the reveal.**

| Where | Before the reveal |
|---|---|
| Overlay and full view | Both hands are the same fist. They show the clock and how many people have voted on each side, nothing else about the votes. |
| Animation | The same for every round. Nothing moves, grows, shakes or changes colour because of what was voted. |
| Sounds | None that depend on the votes. |
| Clutch pick, split bars, "the side was split" | Reveal only. |
| Streamer's own pick (chat against the streamer) | Not shown back on the dashboard. It says "picked", not which hand. |
| Dashboard | Hides the split by default, because a streamer may have it on screen. **Show the split** is a deliberate click. It is not a saved setting: every load of the dashboard starts hidden. |

**The server does not send the split to the stream pages at all before the reveal.** Hiding it in the page is not enough: a page that holds the numbers can leak them through a bug, a browser's developer tools or a second OBS source.

- The public event stream, the one the overlay and full view read and that needs no token, carries during the vote and the lock only the stage, the clock and the number of voters per side. The split is absent from the message, not blanked.
- Each side's hand is decided when the lock ends and first sent with the reveal.
- The dashboard gets the split from a separate request that needs the control token, and only asks for it after **Show the split** is clicked.
- **A test proves it.** It plays the same round twice through the real server, with the same voters at the same times but different votes, and records the public event stream. Every message before the reveal must be identical in both runs, the server's time stamp aside. It also checks that no such message names a hand. This test is part of build step 2 and must never be skipped.
- **The streamer's pick is covered by the rule** and by the same test: see the choices for step 4.

**What the rule does not cover: the chats themselves.** Typed votes are ordinary chat messages. Each chat sees only its own, but anyone who opens the other platform's chat can read them. streamDaddy cannot hide another site's chat. Two things blunt it and neither removes it: votes can change and the last one counts, so a chat can flood `!rock` and switch at the end; and the spy still has to count messages by hand. Fontez accepted this for the proof of concept (decision 5). Closing it is the [next phase](#next-phase-votes-nobody-can-read).

One practical point: **a chat box shown on stream gives the votes away** to everyone watching. Hide it while a vote is open.

A secret code would not help. If each round shuffled which number means rock, the overlay would have to show the key, and both crowds watch the same overlay.

## Stream delay and the clock

Viewers see the countdown late, by a different amount on each platform, but their chat messages arrive at once. A viewer who votes at "1" on their screen is several seconds late by the server's clock.

Rule: when the on-screen clock reaches zero, the server keeps accepting votes for a **grace time** (default 8 seconds) while the overlay shows the fists pumping, with no number. Then it locks and reveals. Everyone gets the full vote time they saw, as long as the grace is longer than their delay.

YouTube can hand a message over late. After the lock the app waits about 3 seconds more and counts messages by the time YouTube says they were sent.

## One match, start to finish

Default times. One round takes about 40 seconds.

| Step | Viewer, Twitch or YouTube | Streamer |
|---|---|---|
| Open (30 s) | Sees "type `!join`" and a countdown. Their name lands on the purple side (Twitch) or the red side (YouTube). | Presses **Open match** |
| Vote (20 s) | Two fists, a clock and how many have voted on each side. Types `!rock`, `!paper` or `!scissors`, as often as they like. | The dashboard shows the same as the overlay, unless **Show the split** is clicked |
| Lock (8 s) | The fists pump. Late votes still count. | |
| Reveal (8 s) | Both hands open: "Scissors cut paper". Then each side's split and one named voter. | Reacts |
| After | The winning side is named. A draw replays the round. | **Rematch**, or auto does it |

## Why this is more fun than Trapdoors, and where it is not

In Trapdoors a chatter types `!join` once, then watches for one to five minutes. The result is a shuffle. Nothing they do changes it, they have no reason to talk to each other, and everyone but one person loses. The README calls this "it needs no steering". That is the problem you felt.

Here a chatter chooses every round, a round takes 40 seconds, and they win or lose with their whole chat against a rival crowd. There is something to argue about (what to throw, whether to bluff) and a reveal everyone sees together.

Honest limits:

- Between two crowds, rock paper scissors is still luck. The fun is the choosing and the reveal.
- In a big chat one vote rarely decides anything. Showing the split afterwards helps ("we lost by 3 votes").
- It wears thin after about ten minutes. It is a segment, not an all-stream game.
- It needs two crowds, or the "chat against the streamer" rule below.

Optional additions, none needed for the first build:

- **Best of three.** I would add this first: one round after a 30-second join is too little play for the wait.
- **Clutch pick.** Name one random voter who chose the winning hand. It keeps Trapdoors' "my name on screen" moment.
- **Comeback rule.** A draw goes to the side that is behind.
- **Streak.** "Twitch chat has won 3 in a row."
- **Taunt.** The winning hand gloats and shows a line you set for that side.

## Rules

| Case | Rule |
|---|---|
| Join | `!join` during the join countdown, as today. The side is the platform. |
| Start | At least one joined player on each connected side. Otherwise the existing rule: count down again, close after 5 empty countdowns. |
| Who may vote | Anyone in that chat. A first vote from someone who has not joined adds them to the side. |
| Vote | `!rock`, `!paper`, `!scissors`, or `!r`, `!p`, `!s`. Not bare 1, 2, 3: chats type numbers for other reasons. |
| One vote each | One per person per round. A later vote replaces the earlier one. |
| Tie inside a platform | A random pick among the tied hands. At the reveal the overlay says the side was split. |
| Same hand on both sides | Draw. Replay with a 10-second clock, up to 2 times. A third draw ends the round with no point. |
| Nobody votes on one side | The other side takes the point. If nobody votes at all the round is void; two void rounds in a row end the match and switch auto off. |
| Very different crowd sizes | No correction. Each side throws one hand, so 5 people against 5,000 is an even match. |
| Only one platform connected | Chat against the streamer. You pick on the dashboard, which does not show the pick back. If you do not pick in time, the house picks at random. |
| A chat disconnects mid-vote | Votes already in stand. If that side has none, the round is replayed once. If its chat is still down, the match ends with a notice and no winner. |

## Settings

| Setting | Default | Allowed |
|---|---|---|
| Game | Rock paper scissors | or Trapdoors |
| Join countdown | 30 seconds | 5 to 600 (existing setting) |
| Vote time | 20 seconds | 10 to 60 |
| Grace for stream delay | 8 seconds | 0 to 30 |
| Points to win | 1 | 1 to 3 (2 is best of three) |
| Side names | "Twitch chat", "YouTube chat" | text, up to 24 characters |
| Auto rematch | off | existing auto setting |

Reveal time, the number of draw replays and the replay clock are fixed in code until someone needs to change them.

## Design

**Colours.** Twitch purple `#9146FF` and YouTube red `#FF0033`. YouTube's brand site says its red recently changed to this from `#FF0000`.

**Brand rules, as I read them. I am not a lawyer.**

- **No logos.** Twitch does not generally approve its logos in third-party products (17). YouTube's logos may not be recoloured or altered and must link to YouTube (18). A logo on a hand breaks both.
- **Plain colour and the platform's name in plain text are fine** on our own overlay: they say where each team is and claim no endorsement. The names are a setting, so "Purple" and "Red" also work.
- **"YouTube" or "YT" may never be part of the app's name** (18). "streamDaddy" is fine.
- **Inside a Twitch Extension:** no Twitch name, branding or logo at all (19). No Extension is planned, so this does not apply.

**Hands.** Our own drawn shapes, one set of three, filled with the side's colour and mirrored for the right side. Emoji art belongs to Apple, Google or Microsoft and differs per computer, so the pages must not use it.

| Stage | Full view (1920×1080) | Small overlay (400×300) |
|---|---|---|
| Idle | "Next match soon" and the last winner | Nothing |
| Joining | Title, countdown, both side names with joined counts and newest names | Title, countdown, two counts |
| Vote | Two fists facing each other, clock, votes in per side, score, how to vote | Fists, clock, how to vote |
| Lock | The fists pump three times, no clock. The same pump every round | The same |
| Reveal | The hands open, the verdict, then each side's split and the clutch pick | Hands, verdict and the clutch pick |
| Match over | The winner's name and colour fill the frame, with score and streak | Winner and score |

## What stays, what changes

Paths are the ones in [Repo layout](#repo-layout-several-games).

**Stays:** the server (live updates, control token, saved settings), the chat adapter interface, the Twitch adapter and sign-in, the simulator, the random source, name cleaning, `!join`, the join countdown with its 5-empty-countdowns rule, auto, and the server clock the pages count from.

**Changes:**

- `games/trapdoors/game.ts` is Trapdoors from `planRound` down. The new rules go in `games/rock-paper-scissors/rps.ts` of the same shape (`state`, `onChange`, `handleChat`, `tick`, `setSettings`). The server picks one by the Game setting.
- The server gets a public form of the state without the split, and a token-protected request for the split ([the rule](#votes-are-private-until-the-reveal)).
- Chat is listened to only while joining. It must also be listened to during a vote. For YouTube quota that is about 15 units for the join and 20 per vote, so about 35 for a one-round match and about 285 matches a day. Arithmetic, not measured.
- The YouTube adapter passes on each message's send time, and the reveal waits a little for late ones.
- The simulator gets a side and fake votes.

**Trapdoors** stays, as one of the two games in the repo (decision 4).

## Repo layout: several games

The repo becomes a home for several games, starting with Trapdoors and rock paper scissors. The move is its own pull request, changes no behaviour and comes before any rock paper scissors code.

```
package.json                  start and test commands; the workspaces list
shared/                       what both games use
  server.ts                   HTTP server, live updates, control token, saved settings, start-up
  adapters/                   simulator, Twitch, YouTube
  twitch-auth.ts, rng.ts
  dev/fake-twitch.js
games/trapdoors/              game.ts, its tests, and web/ for its pages
games/rock-paper-scissors/    rps.ts, its tests, and web/ for its React pages
```

- **One folder per game, one shared folder.** A new game is a new folder under `games/`. There is no plugin system: the server imports each game by name.
- **Plain workspaces**, the `workspaces` list in `package.json`, which bun and npm both read. No monorepo tool.
- **Folders import each other by relative path.** So Trapdoors and the server still run on Node with nothing to install. Only a game with real dependencies needs `bun install`, and rock paper scissors' React pages are the first.
- **Nothing a streamer set up moves:** `npm start` from the repo root, the three addresses in OBS, `.env` and the saved settings file in the repo root, and the saved Twitch sign-in in the user's settings folder.

## React or plain HTML, bun or npm

- **New pages in React:** `games/rock-paper-scissors/web/` with Vite and TypeScript, installed and built with bun, served as built files by the existing server. The match dashboard, full view and overlay are all new pages, so they follow your rule.
- **Not Next.js.** OBS and one browser tab load these pages from 127.0.0.1. There is no routing, no server rendering and nothing to deploy, so Next.js would add a second server for no gain.
- **The Trapdoors pages stay plain HTML.** Porting them changes nothing a player sees. (Since 18 December 2026 they go through the same build, because their script is TypeScript. There is still no React in them.)
- **The server stays Node with no dependencies.** It is not a new project.
- **The cost:** "nothing to install" stops being true for rock paper scissors. Starting that game needs one install and one build step. Trapdoors alone still needs neither.

## Build steps

One pull request each.

1. **The repo layout** above. No behaviour change, no rock paper scissors code.
2. **The rules, playable with fake chatters.** `rps.ts` with tests, the Game setting, simulator sides and fake votes, the public state without the split and the test that proves it, and a bare React dashboard page that runs a whole match and shows the result as text.
3. **The overlay and full view:** drawn hands, clock, lock, reveal, match over. Also the request for the split and the dashboard's **Show the split**. Built.
4. **Chat against the streamer.** After this you can play with one chat. Built.
5. **Real YouTube chat,** straight after, because you stream to both at once (decision 2): listening during votes, the read after the lock, the disconnect rule, the quota warning. After this the first live test is the real game, Twitch against YouTube. Built, and tried only against a local stand-in for YouTube.
6. **Best of three, clutch pick, streak.** Built. Comeback rule and taunt can follow.

Dropped by the decisions: the YouTube poll, Twitch clicks through Heat, our own Twitch Extension, and removing Trapdoors.

## Choices I settled

Before building: votes can change. Anyone in the chat may vote; joining fills the sides and starts the match. One grace time, not a delay setting per platform. Random tie-break. No crowd-size correction. Chat against the streamer when one platform is connected. No logos. React with Vite, not Next.js. No Twitch Polls: they need affiliate or partner status and add nothing over typed votes. The dashboard's **Show the split** is not saved. The public event stream carries voter counts per side during a vote, because a count says nothing about which hand.

While building step 2:

- **The Game setting** is `game` in the saved settings: `trapdoors` (the default) or `rps`. It can only be changed while no round or match is on. Each game keeps its own settings, so each has its own join countdown and its own auto. The saved file keeps its old shape, Trapdoors' settings, with `game` and `rps` added.
- **One event stream.** Every message says which game it is from. While rock paper scissors is selected the Trapdoors full view and overlay show nothing, and the Trapdoors dashboard says so and offers to switch back.
- **The dashboard is at `/rps`.** `/dashboard` stays Trapdoors'.
- **Settings built so far:** join countdown, vote time, grace, auto. Points to win is fixed at 1 until step 6. Side names are fixed as "Twitch chat" and "YouTube chat" until the overlay needs them.
- **Both sides are needed.** A match starts only with a joined player on each side. Chat against the streamer is step 4.
- **A third draw** gives nobody the point. With one point to win, that ends the match with no winner.
- **A void round** is replayed with the full vote time. The second void round in a row ends the match.
- **The server's state is the public state.** The votes are kept apart from it, inside the rules, and reach it in one step at the reveal. A changed vote sends no message at all. The state holds a count of who joined and the newest five names per side, not a list of everyone.
- **The request for the split and the Show the split button** were left for step 3.
- **Fake chatters** carry a side. Only the simulator may say which side a chatter is on; for a real chatter the side is the platform.
- **YouTube chat is still only read while joining is open,** so YouTube viewers can join but not vote until step 5. Twitch chat is always read.

While building step 3:

- **The addresses in OBS do not change.** `/full` and `/overlay` are answered with the selected game's page. A page that is open when the Game setting changes reloads itself, because the two games' pages are different files. The other way considered was one page holding both games; it would have put React into Trapdoors' plain pages.
- **If the selected game's page is not built,** those two addresses say what to run, as the dashboards do. (Until 18 December 2026 they answered with the Trapdoors pages, which needed no build then. Every start builds all pages, so this is only seen when the built files were taken away.)
- **One page is both views.** The full view and the overlay are one React component at two sizes; the address decides which. The dashboard shows the same component as a copy of the overlay.
- **The split request is `POST /api/split`,** an action like the others: it needs the control token and must come from the dashboard's own address. It reads the votes and changes nothing, so the pages are sent nothing because of it. It is refused while Trapdoors is selected. After the reveal it returns the split that is public by then.
- **Show the split asks once a second while it is on,** and not at all before the click or after it is hidden. It lives in the page's memory only.
- **The test for the rule now also plays the round a third time,** asking for the split in every stage, and compares the whole public event stream with the first run. In every run and every stage it asks without the token and must be refused.
- **The pages cannot leak what they are not sent,** and they also do not look: before the reveal the page draws the fist without reading any result, so a server bug that sent one early would still show two fists.
- **The pump fills the lock:** three beats over the grace time, the same for both fists, timed from the server clock, so a page that loads midway joins in step. The public state carries the grace time the round started with (`graceMs`), because a grace setting changed during a vote only counts from the next round. It is a setting, not a vote. With a grace time of 0 there is no lock to see and no pump.
- **The lock says "Locking in…" and "Last votes are still counted"** in place of the clock.
- **The hands** are drawn from rounded bars, one set of three, with a white edge so they read on any background. The right side is the left drawing mirrored. At match over the winning hand is drawn in white on the winner's colour.
- **The full view has the dark background Trapdoors' full view has; the overlay is transparent** with one dark panel, like Trapdoors' overlay.
- **The joined count on the overlay** is two numbers; the newest names are on the full view only, as the stage table says.
- **Voter counts are on the full view only.** The stage table gives the overlay fists, clock and how to vote, and there is no room for more at 400×300.
- **Left out because they are step 6:** the score during a vote and at match over (with one point to win there is nothing to count yet), the clutch pick and the streak. The reveal does show each side's split and "The side was split".
- **A replay** says "Draw. Replay 1 of 2" under the clock. A side that did not vote shows a faded fist at the reveal.
- **Reduced motion** is followed on the dashboard, where the streamer's own setting should count. The pages in OBS keep the pump and the reveal: they are the show, and the setting of the streaming computer is not the viewers' setting.
- **Styles are plain** (no container queries, no nesting): the browser inside OBS can be an old one. Sizes are a share of the frame's width, so a source of another size with the same shape scales.
- **Side names are still fixed** as "Twitch chat" and "YouTube chat". The setting can come when someone needs it.
- **Still not built:** sounds. The rule allows none that depend on the votes; step 3 has none at all.

While building step 4:

- **When it applies.** The kind of match is decided when **Open match** or **Rematch** is pressed: with exactly one of the two chats connected, that chat plays the streamer. With both connected, or with none (fake chatters only), the two chats play each other, as before. "Connected" means the chat's status is connected, not merely set up.
- **The kind is fixed for the whole match.** A chat that connects or drops during a match changes nothing in it. If the one chat drops, its votes so far stand; with none, the streamer's pick takes the point, or the round is void. The full disconnect rule is step 5. Auto rematch plays the same kind again; a pressed **Rematch** decides afresh.
- **The dashboard can ask for a kind:** "decided by the connected chats" (the default), "two chats" or "one chat against you". It is there so fake chatters can play both kinds whatever is connected, and it is not saved. Asked for with both chats or no chat connected, "one chat against you" makes it Twitch chat.
- **The sides.** The chat keeps its place and colour: Twitch chat on the left in purple, or YouTube chat on the right in red. The streamer takes the other place. The public state says which two sides play (`sides`).
- **Start.** One joined player in the chat. The streamer does not join. The 5-empty-countdowns rule is unchanged.
- **The pick** is made on the dashboard during the vote and the lock, and the last one counts. It is kept inside the rules beside the votes and reaches the public state only in the result, at the reveal.
- **"Picked" is not in the public event stream at all.** Not which hand, and not whether there is a pick: the stream is the same, message for message, whether the streamer picked early, late, twice or never. The dashboard learns "picked" from the answer to its own click and, after a reload, from `POST /api/picked`, which needs the control token and answers yes or no. The other way considered was to count the pick like a voter; a count says nothing about the hand, but it would tell viewers when the house is about to play.
- **The pick request is `POST /api/pick`.** Its answer carries nothing. The dashboard does not keep the hand, only "picked", and nothing is saved in the browser. After the click the focus moves from the button to the status line above the three buttons, so no focus ring or pressed look marks a hand. What the page cannot hide is the mouse pointer: a streamer who shows the dashboard on stream shows where they click.
- **The split never holds the pick.** `POST /api/split` and the reveal's split are the chat's votes only, before the reveal and after it. In a match against the streamer **Show the split** still works: it shows the streamer what the chat is throwing, which the streamer can also read in their own chat. The dashboard says so.
- **No pick in time: the house picks at random,** with the same seeded random source as a tie-break. The result says so (`house`). The pages then name the side "The house", and the full view adds "No pick in time: the house picked". Before the reveal the side is always "The streamer" with "Picks in secret" under the fist.
- **What "nobody votes" means against the streamer.** A pick counts as that side's vote. So: the streamer picked and the chat did not vote, the streamer takes the point, by the table's "nobody votes on one side". No pick and no chat vote is "nobody votes at all": the round is void, the house does not throw a hand, and the second void round in a row ends the match and switches auto off. No pick but the chat voted: the house picks and the round is played.
- **Draws and replays** are as between two chats: the same hand is a draw, replayed with the 10-second clock, twice at most. Each round starts with no pick.
- **The streamer's colour is teal, `#008573`.** White text on it has a contrast of 4.6 to 1, about the same as on Twitch purple. It is fixed in the stylesheet with the other two.
- **Only Twitch chat can really play the streamer yet.** YouTube chat is still read only while joining is open (step 5), so a YouTube-only match can be joined but not voted in.
- **The rock paper scissors page has no Twitch sign-in button.** Connect Twitch is on the Trapdoors dashboard, which hides it while rock paper scissors is selected. A saved sign-in connects at start-up whichever game is selected.
- **The test for the rule now also plays a match against the streamer five times** through the real server, with the same chat votes: no pick, rock, paper, a pick changed during the lock, and a pick made only during the lock. Every message of the public event stream before the reveal must be the same in all five, and so must every answer to the split request. It also checks that the answer to a pick carries nothing and that a pick and "picked" are refused without the control token in every stage. Counting the pick as a voter, and putting the pick in the split, were each tried on purpose: the test failed both times.
- **Small display changes found on the way:** a side with no votes shows "No votes" in place of three zeros, and match over after a walkover says who did not vote in place of "takes the point" a second time.

While building step 5 (15 December 2026):

- **When YouTube chat is listened to.** From the moment joining opens to the end of the lock, without a break, and a few seconds more. Not during the reveal or at match over: nothing typed then counts. A draw's replay is read like any round. A chat that is not in the match is not read at all, so a match of Twitch chat against the streamer costs no quota. Trapdoors still listens only while joining is open.
- **The wait after the lock.** The reveal waits for YouTube messages typed in time and handed over late. The pages still say "Locking in…"; the fists have finished their pump. After 10 seconds the wait is given up and the reveal goes ahead. There is no wait when YouTube chat is not in the match or is down. Step 5 waited for the next read, up to about 5 seconds; how long it is now is in [YouTube pushes its chat](#youtube-pushes-its-chat).
- **A vote counts by the time it was sent.** YouTube gives every message a send time. A vote sent before the lock ended counts even when it arrives after; one sent later does not. A vote sent before this round's vote opened does not count either: one typed while joining was open, or in a round that was thrown away and replayed, which a chat that comes back hands over late. Twitch chat and fake chatters are pushed, so for them the send time is the time of arrival, and one that arrives during the wait is too late.
- **The streamer's pick has the same end.** A pick after the lock is over is refused, even during the wait, and the earlier pick stands.
- **Two clocks. Not checked.** The send time is YouTube's clock and the end of the lock is this computer's. If this computer's clock is some seconds off, YouTube votes are cut off that much early or late. Twitch votes are not affected.
- **What "disconnects" means.** A chat has dropped when it was connected at some time in this match and is not connected at the moment the lock ends. A chat that was never connected in the match, such as a side played by fake chatters, cannot drop.
- **The disconnect rule, as built.** A dropped chat with votes in keeps them and the round is played. A dropped chat with no votes in has not lost: the round is replayed once, with the full vote time, a fresh pick and nothing revealed of the round that was thrown away. The full view and overlay say "Replay: a chat dropped" under the clock, and the dashboard says which chat. At the end of the replay: if the chat is still down and still has no votes, the match ends with a notice, no winner and auto switched off. If it is back but nobody voted, the usual rule gives the other side the point. "Once" is per round: after a round that was played, a later round can be replayed again.
- **Against the streamer too.** This changes one line of step 4: if the one chat drops with no votes in, the streamer's pick does not take the point. The round is replayed, then the match ends.
- **While joining there is no new rule.** A chat that is down sends no `!join`, and the 5-empty-countdowns rule closes the match.
- **Two kinds of YouTube failure.** One that may pass (no network, a server error, "too many requests"): the dashboard says so, the reader asks again after the usual wait, and it carries on from the same place, so nothing typed meanwhile is lost. One that will not pass by asking (the quota is used up, the stream has ended, the key is refused): the reader stops, because every request costs quota, and does not start again when the next match opens. YouTube chat then stays "not connected" until the server is restarted, and the next matches are played without it.
- **After a failure that may pass, YouTube chat counts as connected again when the match is over.** Nothing is read between matches, so "connected" only means the chat was found and will be read. Without this a one-minute network fault would turn every later match into Twitch chat against the streamer.
- **The prices, read again on 15 December 2026** (source 11): a connection that pushes chat (`liveChatMessages.streamList`) and an old-style read of it (`liveChatMessages.list`) cost 5 units each, finding the chat at start-up (`videos.list`) costs 1, a project gets 10,000 units a day, and the day ends at midnight Pacific time. A request YouTube refuses is charged too.
- **What a match costs.** Step 5 needed 13 reads for a match of one round, 65 units, or about 150 matches a day. Now it is about half: see [YouTube pushes its chat](#youtube-pushes-its-chat).
- **The quota warning.** YouTube does not tell an app how much of the allowance is left, so the app counts what it spends itself and keeps the count for the day in `.streamdaddy-youtube-quota.json` in the top folder (git-ignored; it holds the date in California and a number). A restart keeps the count. With YouTube set up, the rock paper scissors dashboard always says what has been used, what a match costs and how many more matches that is. It warns when what is left is less than the longest match, so before a match that could run out. The figures follow how long YouTube last kept a connection open.
- **What the count cannot see:** another program using the same key, or a count file that was deleted. Then the warning comes late or not at all. When the quota does run out, YouTube says so, and the dashboard shows that.
- **The quota figures are in the public state.** They hold no key and come from the settings and the number of connections, never from a vote. The pages on stream do not show them.
- **The stand-in.** `npm run fake-youtube` starts the game on port 4749 against a local copy of the YouTube calls, with links that type in chat, use up the quota, end the stream, cut the network and refuse to push. The tests use the same stand-in.
- **The test for the rule now also plays the round with real YouTube votes:** YouTube's voters type in the stand-in and reach the game through the real reader, twice, with different hands. One vote is changed and one is cast just before the lock ends, and both are handed over after the lock; a third comes too late. Every message of the public event stream before the reveal must be the same in both runs, none may name a hand, and none may hold the API key. Two leaks were tried on purpose, and the test failed both times: the text of the newest YouTube message put in the chat's status, and a field that depended on the hand of a vote delivered after the lock.

While building step 6 (15 December 2026):

- **Points to win** is `pointsToWin`, 1 to 3, default 1. Like the kind of match, it is fixed when the match opens; a change counts from the next match. With 1, a match is what it was before.
- **A round is one point to play for.** A point goes into the score with the reveal of its round. A new round starts after the reveal, with the full vote time, no votes, no pick and both draw replays available. Nobody has to join again.
- **A match has a last round:** 3 rounds at 2 points, 5 at 3, and 1 at 1 point. Best of three means three. Without this, draws could keep a match going for ever, and no cost could be given for it.
- **A third draw uses up the round.** Nobody gets the point and the next round is played. At 1 point to win that was the only round, so the match ends with no winner, as before.
- **After the last round the side ahead wins,** even with fewer points than the setting. If the score is level, nobody wins.
- **A match ends as soon as the side behind cannot catch up** in the rounds that are left. That is always so when a side reaches the points to win. After drawn rounds it can come earlier: 2 to 0 with one round left is over.
- **A void round uses up no round** and keeps the score. It is played again. Two in a row still end the match, with no winner and auto off, whatever the score.
- **A walkover is a point like any other.** A connected chat that does not vote loses that round, not the match.
- **A dropped chat:** the replay keeps the score and the round number. If the chat is still down with no votes, the match ends with no winner, even if a side was ahead. A lead in half a match is not a win.
- **The clutch pick** is one random voter among those whose last vote was the hand that took the point, from the same seeded random source as a tie-break. A walkover has one too. A draw and a void round have none. It is drawn when the lock ends and sent with the reveal.
- **Against the streamer:** if the chat takes the point, one of its voters is named. If the streamer or the house takes it, there is no clutch pick: naming the streamer says nothing.
- **The clutch pick is on the overlay too.** The stage table gave it to the full view only. But many streamers only use the overlay, seeing your own name is the point of it, and one line fits.
- **Names.** They are cleaned and cut to 24 characters like every name, written as text, and kept to one line that is cut short with "…" when it does not fit. Marks stacked above and below letters are cut off at the line. A right-to-left name does not turn the words before it round.
- **The score** is on the full view from the vote to the reveal, with "Round 2. First to 2" under it, and on both pages at match over. With 1 point to win it is not shown, because there is nothing to count. The overlay does not show it during the match, as the stage table says; the dashboard always does.
- **The streak** counts matches won in a row by the same side against the same opponent, and is shown on the full view and the dashboard at match over from the second win. Another kind of match starts it again. A match played to the end with no winner ends it. A match that was stopped (End match, two void rounds, a dropped chat) does not touch it. It is kept in memory: a restart of the server forgets it. Matches of fake chatters count.
- **"The house"** names the side for a round the house picked. The winner of a match of several rounds is "The streamer", even if the house picked in the last one.
- **What a match costs now.** At the default times and a connection of 10 seconds: 15 units for the join, 20 a round, 15 a draw replay.

  | Points to win | No draws | Every round drawn twice first | The same, after 5 join countdowns | Matches a day |
  |---|---|---|---|---|
  | 1 | 35 | 65 | 125 | about 285 |
  | 2 | 55 to 75 | 165 | 225 | about 133 |
  | 3 | 75 to 115 | 265 | 325 | about 86 |

  Matches a day are counted with every round played and no draws. The dashboard warns when what is left is less than the longest match in the fourth column: joining can run its countdown 5 times when a side stays empty. A round played again because nobody voted or a chat dropped (20 units more) is not in these figures.
- **The test for the rule now also plays whole matches.** A match to 2 points is played four times through the real server with real YouTube votes from the stand-in: once as it is, and once each with the votes of round 1, 2 or 3 changed. Every message up to the reveal of the changed round must be the same. In each round a YouTube vote is handed over after the lock, and from round 2 on a vote typed in the round before is handed over late and must not count. Two leaks of the clutch pick were planted on purpose, sent at the start of the lock under another name. All four tests that compare the stream failed on the first. The second leaked only from round 2 on, and only the new test failed.
- **A small fault of step 5 found on the way:** when a round was replayed because the chat dropped, the dashboard still said "Picked", although the replay starts with no pick. It now starts again.

### YouTube pushes its chat

Built on 15 December 2026, after the owner was asked whether to play a first real match before it and answered: change it now. It replaces the read every few seconds of step 5. **Nothing here has run against the real YouTube.**

What Google's docs said that day:

| Question | Answer | Source |
|---|---|---|
| How is it sent? | Both plain HTTP and gRPC: `GET https://youtube.googleapis.com/youtube/v3/liveChat/messages/stream`. Plain HTTP is used, so nothing new is installed. | 20, 21 |
| Is an API key enough? | Yes, for a public chat. Private, members-only and paid chats need a Google sign-in. | 20 |
| What does it cost? | 5 units a call, so 5 a connection. `liveChatMessages.list` costs the same for one read. | 11 |
| How long does a connection stay open? | "About 10 seconds (with a 30-second RPC deadline)", then YouTube closes it. | 20 |
| How does the next one carry on? | Every page has a `nextPageToken`. Pass the newest as `pageToken` when YouTube ends the stream "or your client disconnects". | 20 |
| What replaces `pollingIntervalMillis`? | Nothing. It is left out of pushed pages, and the docs say to reconnect in a loop. Reconnecting "too quickly after the previous request" is refused with `rateLimitExceeded`; how quickly is not said. | 20, 22 |
| What comes first? | Recent history: with no page token, up to 75 messages. | 20 |
| How late is a message? | "Low latency". No number is given. | 20 |

Not in the docs: what a pushed answer looks like on the wire. One request without a key to the real address was refused with HTTP 403 as a JSON array of one, which is how Google's servers stream JSON: an array that stays open, one page at a time. The reader takes each whole object as it arrives, so line breaks and commas between pages do not matter.

How it was built:

- **Connections.** One is open only while the game listens. When YouTube closes it, the next opens at once with the newest page token. Every message has an id, and each id counts once. An idle game has no connection and spends nothing. Compression is not asked for, so that a message cannot wait in a half-filled block.
- **At least 5 seconds from the start of one connection to the start of the next.** If YouTube closes them early, the game never spends more than the old reads did, and does not reconnect "too quickly".
- **At most 15 seconds, then the game closes it and opens the next.** On a network that went dead without a sign, nothing else would tell. That can still take up to about 25 seconds to notice: 15, and about 10 for the next connection to fail.
- **A connection that ends is not a chat that dropped.** The next one carries on, or fails and says why. An error inside an answer that handed over no page is a refusal like any other, except YouTube's own deadline. Only that failure counts as "disconnected".
- **The wait after the lock is 3 seconds** with a connection open. Google gives no figure for how late a pushed message is, so this is a choice, not a measurement: it has to cover YouTube's own delay, and the old reads were 5 seconds apart. It costs no extra connection by itself. If the connection ends during the wait, the next one must also hand over its first page or be open for 1.5 seconds, because a quiet chat sends nothing. Those 1.5 seconds start when YouTube answers; if it does not, the 10-second limit ends the wait. At the default times a connection always ends about then. So the reveal comes 3 to 5 seconds after the lock; with the reads it was up to about 5, and a moment for the answer.
- **The way back to the old reads is automatic, for one match.** If YouTube refuses the pushing connection for any reason but a used-up quota or an ended stream, or the first connection ends without a single page, the game reads with `liveChatMessages.list` until the match or round is over, from the same place. The next match tries pushing again. The dashboard says so, with YouTube's reason. If the old read is refused too, it says what is wrong, as before. The other choice was a line in `.env`. Automatic was chosen because this would first fail in the middle of a live stream, where finding the line, editing it and restarting costs the match. What it cannot see: a connection that pushes history and then holds new messages back for good.
- **A page token YouTube no longer takes** is dropped and the next connection starts from recent history. Ids already counted are skipped.
- **The figures follow YouTube.** They start from 10 seconds a connection, and after the first one that YouTube closed they use how long that was.
- **Tried on purpose:** two leaks (the text of the newest message in the chat's status, and something about a vote in the quota line) and 12 faults in the reader, one at a time. The tests failed every time.

## Decisions, 14 December 2026

Fontez's answers, in his words.

| # | Question | Answer | What follows |
|---|---|---|---|
| 1 | Typed votes or clicks on Twitch? | "A, as long as the votes are private until the results are announced. Otherwise users from other platforms can just watch stream and see which option will win" (A: typed votes only) | No Heat experiment and no Twitch Extension. streamDaddy stays local-only. The condition is [a hard rule](#votes-are-private-until-the-reveal). |
| 2 | Do you stream to Twitch and YouTube at the same time today? | "A" (yes, one OBS output to both) | Real YouTube chat is built straight after the one-chat version. |
| 3 | Build the YouTube poll? | "A" (no: YouTube votes by typing, like Twitch) | No poll, no Google sign-in. A poll would also have broken decision 1: voters see the running count. |
| 4 | What happens to Trapdoors? | "A, we will pivot this repo to a multi game monorepo starting with these 2 games" | Both games stay. The repo gets [one folder per game](#repo-layout-several-games). |
| 5 | Anyone who opens the other platform's chat can read the typed votes. Is that acceptable? | "fine for now just to finish the proof of concept. But the end goal is to figure out how to do this. In the end, we should check out heat and if it's open source we should fork it also even if there's nothing like this for youtube I'm curious why? Is it possible? if we fork heat could we build something for youtube or some type of chrome extension that works with youtube live for this usecase? That's the next phase of this project" | Typed votes stay for the proof of concept, and the build steps do not change. Votes that cannot be read in the other chat are the [next phase](#next-phase-votes-nobody-can-read). |

## Next phase: votes nobody can read

Not part of the proof of concept. Nothing here is researched or built yet.

The goal, in Fontez's words: "the end goal is to figure out how to do this. In the end, we should check out heat and if it's open source we should fork it also even if there's nothing like this for youtube I'm curious why? Is it possible? if we fork heat could we build something for youtube or some type of chrome extension that works with youtube live for this usecase? That's the next phase of this project".

What is known to start from:

- Heat's GitHub repo, `scottgarner/Heat`, has no licence file (source 7). So it is public code but not open source. Forking it to build on needs the author's permission, or we write our own version.

The questions that phase has to answer. **None of them is researched.**

1. Is Heat still running?
2. Would its author license it?
3. Why does YouTube have nothing like a Twitch Extension?
4. Would a Chrome extension for viewers on youtube.com work?
5. What would that Chrome extension need? As far as we can see now: every viewer installs it, it is desktop only, and it needs a public server for the clicks.

## One look for both games (15 December 2026)

This changes what is said above:

- **The pages.** `/` and `/dashboard` are the home page, with a card for each game. Trapdoors' dashboard is at `/trapdoors`, this game's stays at `/rps`. Both are React and built from one design library, `shared/ui`, in one build at the top of the repo.
- **The rock paper scissors dashboard has Connect Twitch** and every other connection: one panel, the same on every page.
- **The YouTube stream is a link pasted on a page,** not a line in `.env`. It is saved with the settings and changes without a restart. After a failure that will not pass by asking, such as the end of the stream, a new link (or **Try again**) starts YouTube chat afresh; no restart is needed.
- **The game can be changed while a round or match is on,** but only by a request that says so (`end: true`), which a page sends after it has asked the streamer. A round or match that is over does not count as on, unless auto is about to open the next one.
- **`realChats` in the public event stream** names the real chats in the round or match. It says nothing about votes.
- **Every start builds what is out of date,** so `bun install` and `bun run build` are no longer typed by hand.

## After the first real match (15 December 2026)

Fontez played the first match with the real Twitch and YouTube chats at once. Then no new match would start, the button did nothing, and the split requests piled up with no answer. This changes what is said above:

- **The cause.** A browser opens at most six connections to one address, for all its tabs together, and each open page held one for its live stream. With six pages open nothing else got through. This was reproduced with stand-in chats; how many pages were open in that match is not known. The server was not at fault: it answers the split in every stage.
- **A tab nobody looks at lets go of its stream,** and gets the whole state again when it is looked at. In OBS the stream stays open: OBS has connections of its own, and a source must be right the moment its scene is shown. Both games' pages use the one `shared/ui/stream.ts`.
- **Show the split asks again a second after the last answer,** so never two at once. Every request from a page is given up on after 5 seconds, and the page says why.
- **Auto rematch is off at every start.** It was kept like the other settings, so once on it opened matches by itself at the next stream too. Trapdoors' auto works the same way. The switch is under the match buttons and applies at once. The rounds inside a match still follow on by themselves.
- **The full view is no longer empty between matches.** It says "Next match soon" and names the last winner, as Trapdoors' does, or "Waiting for the streamer" before anybody has won. The overlay stays empty.
- **The last winner** is the last side that won a match. A match nobody won, or one that was ended early, does not change it. It is kept in memory: a restart forgets it. It is told to the pages when a match is over, never before.
- **The longest match now counts the join countdowns,** up to 5 of them, so the warning about YouTube's allowance no longer comes too late.

## Sources

All read on 14 December 2026, unless a source says otherwise.

1. OBS, Browser Source: <https://obsproject.com/kb/browser-source>
2. Twitch, Extensions overview: <https://dev.twitch.tv/docs/extensions>
3. Twitch, Required Technical Background: <https://dev.twitch.tv/docs/extensions/required-technical-background/>
4. Twitch, Extensions Life Cycle Management: <https://dev.twitch.tv/docs/extensions/life-cycle/>
5. Twitch developer forum, overlay Extensions on mobile (not documentation): <https://discuss.dev.twitch.com/t/does-video-overlay-extension-work-in-mobile-browser-and-apps-same-way-as-in-desktop-browsers/62050>
6. Twitch, Extensions Reference (`hlsLatencyBroadcaster`): <https://dev.twitch.tv/docs/extensions/reference>
7. Heat: <https://heat.j38.net/about>, <https://github.com/scottgarner/Heat/wiki/Custom-Experiences>, <https://github.com/scottgarner/Heat> (no licence file, last push 15 March 2023)
8. Twitch, Polls: <https://dev.twitch.tv/docs/api/polls>, <https://dev.twitch.tv/docs/api/reference/polls>
9. YouTube, `liveChatMessages.insert`: <https://developers.google.com/youtube/v3/live/docs/liveChatMessages/insert>
10. YouTube, `liveChatMessages.transition`: <https://developers.google.com/youtube/v3/live/docs/liveChatMessages/transition>
11. YouTube, quota costs: <https://developers.google.com/youtube/v3/determine_quota_cost>. Read again on 15 December 2026, with `liveChatMessages.list` (<https://developers.google.com/youtube/v3/live/docs/liveChatMessages/list>) and `liveChatMessages.streamList` (<https://developers.google.com/youtube/v3/live/docs/liveChatMessages/streamList>).
12. Google, OAuth for limited-input devices: <https://developers.google.com/identity/protocols/oauth2/limited-input-device>
13. YouTube, the `liveChatMessage` resource (`pollDetails`): <https://developers.google.com/youtube/v3/live/docs/liveChatMessages>
14. YouTube Help, live polls: <https://support.google.com/youtube/answer/15268877>
15. Google Cloud Help, Manage App Audience: <https://support.google.com/cloud/answer/15549945>
16. YouTube Help, live streaming latency: <https://support.google.com/youtube/answer/7444635>. Twitch's own article (<https://help.twitch.tv/s/article/low-latency-video>) would not load for me; the Twitch figures are from third-party guides.
17. Twitch, Trademark Guidelines: <https://legal.twitch.com/en/legal/trademark>. `#9146FF` is as widely reported from Twitch's brand site, which I did not load.
18. YouTube API Services, Branding Guidelines: <https://developers.google.com/youtube/terms/branding-guidelines>. The red is from <https://brand.youtube/youtube-logo>.
19. Twitch, Extensions Guidelines and Policies, rule 4.3: <https://dev.twitch.tv/docs/extensions/guidelines-and-policies>
20. YouTube, `liveChatMessages.streamList`: <https://developers.google.com/youtube/v3/live/docs/liveChatMessages/streamList>. Read on 15 December 2026, like 21 and 22.
21. YouTube, the streaming live chat guide: <https://developers.google.com/youtube/v3/live/streaming-live-chat>
22. YouTube, errors of `liveChatMessages.streamList`: <https://developers.google.com/youtube/v3/live/docs/errors#liveChatMessages_youtube.liveChatMessages.streamList>

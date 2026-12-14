# Rock paper scissors: Twitch chat against YouTube chat

A spec, written 14 December 2026. Nothing here is built. Platform facts were checked that day against the pages listed under [Sources](#sources). Anything I could not confirm is marked **not confirmed**.

## Summary

**Is it possible?** Yes, as a game. Not in the exact form asked for.

**What is different from what you asked for:**

1. **Twitch viewers cannot click an OBS overlay.** A browser source is drawn into the video. Viewers receive pixels. Clicking on the video needs a Twitch Extension, which is a web page Twitch itself places over the player.
2. **Our own Extension would end "runs on your computer only".** Its click handler has to live on a public server, Twitch reviews every version (8 to 14 days), and on phones it does not sit on the video at all.
3. **A YouTube poll can be started, closed and counted by the app, but the results cannot be fully hidden.** Anyone who has voted sees the running count. It also needs a Google sign-in with channel management permission, which the app does not have today (it uses an API key).
4. **Clicks and polls are anonymous.** The app gets counts, not names, so it cannot limit either to people who typed `!join`.

**What I recommend building first:** both chats vote by typing `!rock`, `!paper` or `!scissors`. It works with the sign-ins the app already has, on desktop, phone and TV, with no server, no review and no new permissions. The overlay looks the way you described: two hands, one purple and one red, a countdown and a reveal. Clicking on Twitch and the YouTube poll come afterwards as optional vote methods that feed the same game, once you have seen the game work (questions 2 and 3 at the end).

![The vote and the reveal](rock-paper-scissors-mockup.png)

## What the platforms allow

| Question | Answer | Source |
|---|---|---|
| Can viewers click an OBS browser source? | No. OBS renders the page into the stream. The only clickable layer over Twitch video is an Overlay Extension. | [1] [2] |
| What does our own Extension need? | A front end uploaded to Twitch as a zip, and our own backend on a public `https` address to receive the clicks. Twitch's content rules only allow `https` and `wss` connections, so the page cannot call 127.0.0.1. | [3] [4] |
| Review | Every version is reviewed, currently 8 to 14 days. A version can be sent back for changes. An Extension judged inappropriate is rejected for good. Each update goes through review again. | [4] |
| Testing with a few viewers first | Yes. Before review, only accounts on a test list you maintain can see it. Everyone else sees the channel without it. So a real audience needs a passed review, even on your own channel. | [4] |
| Who can install it | Anyone, or only the channels on a streamer list you set before review. | [4] |
| Phones and TVs | On the phone app an Extension shows as a panel beside chat, not on the video, and only if we build a mobile view. This comes from Twitch's developer forum, not the docs. TV apps: **not confirmed**, assume no. | [5] |
| Knowing who clicked | By default an opaque id, stable for a logged-in viewer, which is enough for one vote each. The real Twitch id only if the viewer agrees to share it. Logged-out viewers get a new id on every load and must not count. | [2] [3] |
| Stream delay | An Extension is told each viewer's delay (`hlsLatencyBroadcaster`). It is the only method that can correct the clock per viewer. | [6] |
| Heat, an existing click Extension | It sends each click to the streamer as x and y over a WebSocket, so this app could read clicks with no server of ours. But: one hobby developer, no licence, no published terms, last code change March 2023, closed backend, desktop only, and anyone who knows the channel id can read the click feed. Whether the service still answers was **not checked**. | [7] |
| Twitch Polls through the API | Partners and affiliates only. Needs a new permission (`channel:manage:polls`; today we ask only for `user:read:chat`). 2 to 5 choices, 15 to 1800 seconds, one poll at a time. The app can read counts per choice. Whether viewers see results while it runs: **not confirmed** (I believe they do). | [8] |
| YouTube poll: start, read, end | Yes. `liveChatMessages.insert` with type `pollEvent` starts one, `liveChatMessages.transition` closes it and returns the final counts. Channel owner or content manager only. | [9] [10] |
| YouTube poll: sign-in and quota | OAuth, not an API key (scope `youtube` or `youtube.force-ssl`). 20 units to start and 20 to close, against 5 per chat read and 10,000 a day. Google's code sign-in (the same kind as Connect Twitch) allows the `youtube` scope. | [9] [11] [12] |
| YouTube poll: hidden results | Not possible for voters. The count is given to the owner and to "a user who has voted" while the poll runs. Non-voters do not get it. Reading counts mid-poll from the app: **not confirmed**. The final count from the close call is documented. | [13] |
| YouTube poll: limits | 2 to 4 options of up to 35 characters, question up to 100, one active poll per chat. No length setting: the app closes it. A vote cannot be changed. | [9] [13] [14] |
| Google sign-in limits | An app left in "Testing" signs the streamer out every 7 days. An unverified published app can be approved by 100 accounts in its lifetime. Fine for you alone. Giving it to other streamers needs Google's verification or their own Google project. | [15] |
| Stream delay, in seconds | YouTube: "most viewers" under 5 seconds on ultra-low latency, under 10 on low, longer on normal. Twitch publishes no number. Commonly reported: 2 to 5 seconds on low latency, 10 to 15 on normal (**not official**). | [16] |

## Typed votes are visible. Does that matter?

Each chat sees only its own votes. To spy, a viewer has to open the other platform's chat, and a few will. Chat is not delayed, so a spy sees more than the video shows.

A secret code does not fix this. If each round shuffled which number means rock, the overlay would have to show the key, and both crowds watch the same overlay. A key that the Twitch side can read, the YouTube side can read too. Clicks and polls leak as well: the Heat click feed is open to anyone, and a YouTube spy only has to vote to see the count.

So the design makes the leak part of the game instead of pretending to stop it:

- **Votes can change and the last one counts.** What a spy sees early proves nothing. A chat can flood `!rock` and switch at the end.
- **The overlay shows how many voted, never the split,** until the reveal.
- **Voting stays open a few seconds after the clock reads zero** (next section), so the real decision happens when nobody can react to it.

## Stream delay and the clock

The overlay is drawn on your computer, so viewers see the countdown late, by a different amount on each platform. Chat arrives at once. A viewer who votes at "1" on their screen is, by the server's clock, several seconds too late.

Rule: when the on-screen clock reaches zero the server keeps accepting votes for a **grace time** (default 8 seconds). During it the overlay shows the hands pumping, "rock, paper, scissors...", with no number. Then it locks and reveals. Each viewer gets the full vote time they saw, as long as the grace is longer than their delay. Set it above the larger of your two delays.

YouTube chat is read every few seconds rather than pushed, so after the lock the app reads once more and counts messages by the time YouTube says they were sent.

## One match, start to finish

Times use the defaults. One round takes about 40 seconds.

| Step | Viewer on Twitch | Viewer on YouTube | Streamer |
|---|---|---|---|
| Open | Sees "Rock paper scissors: type `!join`", a 30-second countdown, and their name landing on the purple side | The same, on the red side | Presses **Open match** |
| Vote (20 s) | Two fists and a clock. Types `!rock`, `!paper` or `!scissors`, as often as they like | The same | Watches. The dashboard shows both splits live, so keep it off stream |
| Lock (8 s) | The fists pump. Late votes still count | The same | Nothing to do |
| Reveal (8 s) | Both hands open. "Scissors cut paper." Then each side's split and one named voter | The same | Reacts |
| After | The winning side is named and the win count goes up. A draw replays the round | The same | **Rematch**, or auto does it |

## Why this is more fun than Trapdoors, and where it is not

In Trapdoors a chatter types `!join` once and then watches for one to five minutes. The result is a shuffle. Nothing they do changes anything, they have no reason to talk to each other, and one person wins while everyone else loses. The README sells this as "it needs no steering", which is the problem you felt.

Here a chatter makes a choice every round, the round is over in 40 seconds, and they win or lose together with their chat against a rival crowd. There is something to argue about in chat (what to throw, whether to bluff) and a reveal everyone sees at once.

Honest limits:

- Between two crowds with no information, rock paper scissors is still luck. The fun is in the choosing and the reveal, not in skill.
- In a big chat one vote rarely decides anything. Showing the split after the reveal helps ("we lost by 3 votes").
- It wears thin after ten minutes or so. It is a segment, not an all-stream game.
- It needs two crowds. A streamer on one platform needs the "chat against the streamer" rule below.

Optional additions, none needed for the first build:

- **Best of three.** I would turn this on first: a single round after a 30-second join is too little play for the wait.
- **Clutch pick.** After the reveal, name one random voter who chose the winning hand. It keeps the "my name on screen" moment Trapdoors had.
- **Comeback rule.** A draw goes to the side that is behind, so a 1–0 lead is never safe.
- **Streak.** "Twitch chat has won 3 in a row" across matches in one stream.
- **Taunt.** The winning hand does a short gloat and shows a line the streamer set for that side.

## Rules

| Case | Rule |
|---|---|
| Join | `!join` during the join countdown, as today. A player is a platform plus a user id. The side is the platform. |
| Starting | A match needs at least one joined player on each connected side. Otherwise the existing rule applies: count down again, close after 5 empty countdowns. |
| Who may vote | Anyone in that chat. A first vote from someone who has not joined adds them to the side. |
| Vote | `!rock`, `!paper`, `!scissors`, or `!r`, `!p`, `!s`. Bare 1, 2, 3 are not accepted: chats type numbers for other reasons. |
| One vote each | One per person per round. A later vote replaces the earlier one. (A YouTube poll vote cannot be changed; that is YouTube's rule.) |
| Tie inside a platform | A random pick among the tied hands, from the seeded random source. The overlay says the side was split. |
| Same hand on both sides | Draw. Replay with a 10-second clock, up to 2 times. A third draw ends the round with no point. |
| Nobody votes on one side | The other side takes the point. If nobody votes on either side the round is void, and two void rounds in a row end the match and switch auto off. |
| Very different crowd sizes | No correction needed. Each side throws one hand, so 5 people against 5,000 is an even match. |
| Only one platform connected | Chat against the streamer. You pick on the dashboard, which is not on stream. If you do not pick in time, the house picks at random. |
| A chat disconnects mid-vote | Votes already received stand. If that side has none, the round is void and replayed once. If its chat is still down, the match ends with a notice and no winner. |

## Settings

| Setting | Default | Allowed |
|---|---|---|
| Game | Rock paper scissors | or Trapdoors, while it stays (question 4) |
| Join countdown | 30 seconds | 5 to 600 (the existing setting) |
| Vote time | 20 seconds | 10 to 60 |
| Grace for stream delay | 8 seconds | 0 to 30 |
| Points to win | 1 | 1 to 3 (2 is best of three) |
| Side names | "Twitch chat", "YouTube chat" | any text up to 24 characters |
| Twitch vote method | chat | later: clicks |
| YouTube vote method | chat | later: poll |
| Auto rematch | off | the existing auto setting |

Reveal time (8 seconds), draw replays (2) and the redraw clock (10 seconds) are fixed in code until someone needs them changed.

## Design

**Colours.** The Twitch hand is Twitch purple, `#9146FF`. The YouTube hand is YouTube red, `#FF0033`; YouTube's brand site says the red was recently changed to this value from `#FF0000`.

**Brand rules, as I read them (I am not a lawyer):**

- **No logos anywhere.** Twitch does not generally approve its logos in third-party products [17]. YouTube's logos may not be recoloured or altered, must link to YouTube, and may not be the most prominent thing on the page [18]. A logo on a hand would break both.
- **Plain colour and the platform's name in plain text are fine** on our own overlay. It names where each team is and claims no endorsement.
- **"YouTube" or "YT" must never be part of the app's name** [18]. "streamDaddy" is fine.
- **Inside a Twitch Extension the rule is stricter:** no Twitch name, branding or logo at all [19]. If we ever build one, the purple side becomes "this chat". Whether plain purple counts as "branding" there is **not confirmed**.
- The side names are a setting, so you can call them "Purple" and "Red".

**Hands.** Our own drawn shapes filled with the side's colour, one set of three, mirrored for the right side. The mockup tints system emoji only to show the idea. Emoji art belongs to Apple, Google or Microsoft and looks different on each computer, so the real pages must not use it.

**The overlay at each stage:**

| Stage | Full view (1920×1080) | Small overlay (400×300) |
|---|---|---|
| Idle | Nothing | Nothing |
| Joining | Title, countdown, the two side names with their joined counts and the newest names | Title, countdown, two counts |
| Vote | Two fists facing each other, the clock, votes in per side, the score, how to vote | Two fists, the clock, how to vote |
| Lock | The fists pump three times. No clock | The same |
| Reveal | The hands open, the verdict, then each side's split and the clutch pick | The hands and the verdict |
| Match over | The winning side's name and colour fill the frame, with the score and streak | The winner and the score |

## What stays, what changes

**Stays as it is:** the server (`server.js`: live updates, control token, host checks, saved settings), the chat adapter interface, the Twitch adapter and sign-in, the simulator, the random source, name cleaning, `!join`, the join countdown and the 5-empty-countdowns rule, auto, and the server clock the pages count from.

**Changes:**

- `src/game.js` is Trapdoors from `planRound` down. The new rules go in a new `src/rps.js` with the same shape (`state`, `onChange`, `handleChat`, `tick`, `setSettings`). The server picks one by the Game setting.
- Chat is only listened to while joining. It must also be listened to during a vote. This matters for YouTube quota: a 30-second join costs about 30 units and a vote with its grace about 35, so a one-round match costs about 65 and the day's 10,000 units last about 150 matches. Arithmetic, not measured.
- The YouTube adapter passes on the time each message was sent and does one last read after the lock.
- The simulator gets a side, and buttons to send fake votes.
- New pages for the match (next section).

**Does Trapdoors stay?** I recommend keeping it, untouched and selectable, until rock paper scissors has run on one real stream, then deciding (question 4).

## React or plain HTML, bun or npm

- **New pages:** a React app in a new `web/` folder, built with Vite and TypeScript, using bun to install and build. The existing server serves the built files. All three match pages (dashboard, full view, overlay) are new, so they follow your rule.
- **Not Next.js.** These pages are static files loaded from 127.0.0.1 by OBS and one browser tab. There is no routing, no server rendering and nothing to deploy, so Next.js would add a second server for no gain. A Twitch Extension also has to be a zip of static files with no inline scripts [4], which a Vite build gives directly.
- **The existing plain pages stay untouched** for as long as Trapdoors stays, and go when it goes. Porting them is work with no player-visible result.
- **The server stays as it is:** Node, no dependencies. It is not a new project. If an Extension backend is ever built, that is a new project and uses bun.
- **The cost:** "nothing to install" stops being true. Starting the game will need one build step.

## Build steps

Each is one pull request. Steps 6 to 9 wait for your answers.

1. **The rules, playable with fake chatters.** `src/rps.js` with tests (join, vote, change of vote, ties, draws, no-shows, grace), the Game setting, simulator sides and fake votes, and a bare React dashboard page that runs a whole match and shows the result as text.
2. **The overlay and the full view.** The drawn hands, the clock, lock, reveal and match-over stages.
3. **Chat against the streamer,** for one connected platform. After this you can play on Twitch alone.
4. **Real YouTube chat.** Listening during votes, the last read after the lock, the disconnect rules, and the quota warning redone for matches.
5. **Best of three, clutch pick, streak.** The optional pack. The comeback rule and taunt can follow.
6. **YouTube poll** as a vote method, with a Connect YouTube sign-in. (Question 3.)
7. **Twitch clicks through Heat,** as an experiment on your channel. (Question 2.)
8. **Our own Twitch Extension and its backend.** Only if step 7 shows clicking is worth it.
9. **Remove Trapdoors** and the plain pages. (Question 4.)

## Choices I settled

- Typed votes come first on both platforms. Clicks and polls are added as vote methods, not as a different game.
- Votes can change and the last one counts.
- Anyone in the chat may vote. Joining fills the sides and starts the match but does not gate voting.
- One grace time for both platforms, not a delay setting per platform.
- Ties inside a platform are broken at random. Draws replay up to twice.
- No crowd-size correction.
- One connected platform means chat against the streamer, with the house as stand-in.
- No logos. Plain colour, plain-text names, our own drawn hands.
- React with Vite, not Next.js. bun for the new `web/` folder. The server stays Node.
- The YouTube poll, if built, uses the streamer's own Google Cloud project, the same one that holds today's API key. A built-in shared sign-in like Twitch's needs Google's verification and can come later.
- Twitch Polls are not planned: they need affiliate or partner status and are no better than typed votes for this game.

## Open questions

**1. Do you stream to Twitch and YouTube at the same time today?**
- (a) Yes, one OBS output to both.
- (b) Twitch only for now.
- (c) Both, but not at the same time.

Recommendation: whichever it is, keep step 3 (chat against the streamer) early, so the first live test needs only Twitch. With (b) or (c), steps 4 and 6 can wait and the two-crowd match is tested later.
Depends on it: the order of steps 3, 4 and 6, and which mode the first live test uses.

**2. Clicking on Twitch: how far do you want to go?**
- (a) Typed votes only. No clicking.
- (b) Try Heat on your own channel for one stream (step 7). No server, but a third-party hobby service with no terms, desktop viewers only.
- (c) Build our own Extension (step 8). A public server to run and pay for, an 8 to 14 day review for every version, and the app is no longer local-only.

Recommendation: (a) now, (b) once the game has been played live, (c) only if (b) shows that clicking adds something typing does not.
Depends on it: whether steps 7 and 8 exist, and whether streamDaddy ever needs hosting.

**3. YouTube poll: build it?**
- (a) No. YouTube votes by typing, like Twitch.
- (b) Yes, as an option (step 6). You sign in with Google and grant permission to manage your YouTube account, which is much broader than reading chat. You also create a sign-in client in your Google Cloud project. Voters still see the running count, votes cannot change, and voters are anonymous.

Recommendation: (a) for the first live test. Choose (b) afterwards only if a one-tap vote for YouTube viewers on phones and TVs matters more to you than the broad permission.
Depends on it: whether step 6 exists and whether the app ever holds a Google sign-in.

**4. What happens to Trapdoors?**
- (a) Keep both, with a Game setting, until rock paper scissors has run on one real stream, then decide.
- (b) Remove it now. Git keeps the code.
- (c) Keep both for good.

Recommendation: (a). It costs one setting, and Trapdoors is the only game that works today.
Depends on it: when step 9 happens, and whether the plain HTML pages are ever ported or simply deleted.

## Sources

All read on 14 December 2026.

1. OBS, Browser Source: <https://obsproject.com/kb/browser-source>
2. Twitch, Extensions overview (types, opaque ids): <https://dev.twitch.tv/docs/extensions>
3. Twitch, Required Technical Background (backend, tokens, opaque ids): <https://dev.twitch.tv/docs/extensions/required-technical-background/>
4. Twitch, Extensions Life Cycle Management (test lists, review times, hosting, content rules, streamer list): <https://dev.twitch.tv/docs/extensions/life-cycle/>
5. Twitch developer forum, overlay Extensions on mobile (forum answers, not documentation): <https://discuss.dev.twitch.com/t/does-video-overlay-extension-work-in-mobile-browser-and-apps-same-way-as-in-desktop-browsers/62050>
6. Twitch, Extensions Reference (`onContext`, `hlsLatencyBroadcaster`, `viewer.isLinked`): <https://dev.twitch.tv/docs/extensions/reference>
7. Heat: <https://heat.j38.net/about>, wiki <https://github.com/scottgarner/Heat/wiki/Custom-Experiences>, repository <https://github.com/scottgarner/Heat> (no licence file, last push 15 March 2023)
8. Twitch, Running a Poll and the Polls API reference: <https://dev.twitch.tv/docs/api/polls>, <https://dev.twitch.tv/docs/api/reference/polls>
9. YouTube, `liveChatMessages.insert`: <https://developers.google.com/youtube/v3/live/docs/liveChatMessages/insert>
10. YouTube, `liveChatMessages.transition`: <https://developers.google.com/youtube/v3/live/docs/liveChatMessages/transition>
11. YouTube, quota costs: <https://developers.google.com/youtube/v3/determine_quota_cost>
12. Google, OAuth for TV and limited-input devices (allowed scopes): <https://developers.google.com/identity/protocols/oauth2/limited-input-device>
13. YouTube, the `liveChatMessage` resource (`pollDetails`, who gets `tally`): <https://developers.google.com/youtube/v3/live/docs/liveChatMessages>
14. YouTube Help, how live polls work: <https://support.google.com/youtube/answer/15268877>
15. Google Cloud Help, Manage App Audience (testing status, 7-day expiry, 100-user cap): <https://support.google.com/cloud/answer/15549945>
16. YouTube Help, live streaming latency: <https://support.google.com/youtube/answer/7444635>. Twitch's own latency article (<https://help.twitch.tv/s/article/low-latency-video>) would not load for me, so the Twitch figures are from third-party guides.
17. Twitch, Trademark Guidelines: <https://legal.twitch.com/en/legal/trademark>. The purple value `#9146FF` is as widely reported from Twitch's brand site, which I did not load directly.
18. YouTube API Services, Branding Guidelines: <https://developers.google.com/youtube/terms/branding-guidelines>. The red value is from <https://brand.youtube/youtube-logo>.
19. Twitch, Extensions Guidelines and Policies, rule 4.3: <https://dev.twitch.tv/docs/extensions/guidelines-and-policies>

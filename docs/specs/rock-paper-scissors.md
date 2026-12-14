# Rock paper scissors: Twitch chat against YouTube chat

A spec, written 14 December 2026. Nothing here is built. Platform facts were checked that day against the numbered [sources](#sources). What I could not confirm is marked **not confirmed**.

## Summary

**Is it possible?** Yes, as a game. Not in the exact form asked for.

**What is different from what you asked for:**

1. **Twitch viewers cannot click an OBS overlay.** A browser source is drawn into the video, so viewers receive pixels. Clicking on the video needs a Twitch Extension: a web page that Twitch itself places over the player.
2. **Our own Extension would end "runs on your computer only".** It needs a public server, Twitch reviews every version (8 to 14 days), and on phones it does not sit on the video.
3. **The app can start, close and count a YouTube poll, but cannot hide the results.** Anyone who has voted sees the running count. It also needs a Google sign-in with channel management permission. Today the app only has an API key.
4. **Clicks and polls are anonymous.** The app gets counts, not names, so neither can be limited to people who typed `!join`.

**Build first:** both chats vote by typing `!rock`, `!paper` or `!scissors`. This works with the sign-ins the app already has, on desktop, phone and TV, with no server, no review and no new permission. The overlay is what you described: a purple hand, a red hand, a countdown and a reveal. Twitch clicks and the YouTube poll can be added later as other ways to vote in the same game (questions 2 and 3).

![The vote and the reveal](rock-paper-scissors-mockup.png)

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

## Typed votes are visible. Does it matter?

Each chat sees only its own votes. A spy has to open the other platform's chat, and a few will.

A secret code does not help. If each round shuffled which number means rock, the overlay would have to show the key, and both crowds watch the same overlay. Clicks and polls leak too: the Heat feed is open to anyone, and a YouTube spy only has to vote to see the count.

So the leak becomes part of the game:

- **Votes can change and the last one counts.** A chat can flood `!rock` and switch at the end, so what a spy sees early proves nothing.
- **The overlay shows how many voted, never the split,** until the reveal.

## Stream delay and the clock

Viewers see the countdown late, by a different amount on each platform, but their chat messages arrive at once. A viewer who votes at "1" on their screen is several seconds late by the server's clock.

Rule: when the on-screen clock reaches zero, the server keeps accepting votes for a **grace time** (default 8 seconds) while the overlay shows the fists pumping, with no number. Then it locks and reveals. Everyone gets the full vote time they saw, as long as the grace is longer than their delay.

YouTube chat is read every few seconds, not pushed. After the lock the app reads once more and counts messages by the time YouTube says they were sent.

## One match, start to finish

Default times. One round takes about 40 seconds.

| Step | Viewer, Twitch or YouTube | Streamer |
|---|---|---|
| Open (30 s) | Sees "type `!join`" and a countdown. Their name lands on the purple side (Twitch) or the red side (YouTube). | Presses **Open match** |
| Vote (20 s) | Two fists and a clock. Types `!rock`, `!paper` or `!scissors`, as often as they like. | The dashboard shows both splits live, so it stays off stream |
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
| Tie inside a platform | A random pick among the tied hands. The overlay says the side was split. |
| Same hand on both sides | Draw. Replay with a 10-second clock, up to 2 times. A third draw ends the round with no point. |
| Nobody votes on one side | The other side takes the point. If nobody votes at all the round is void; two void rounds in a row end the match and switch auto off. |
| Very different crowd sizes | No correction. Each side throws one hand, so 5 people against 5,000 is an even match. |
| Only one platform connected | Chat against the streamer. You pick on the dashboard. If you do not pick in time, the house picks at random. |
| A chat disconnects mid-vote | Votes already in stand. If that side has none, the round is replayed once. If its chat is still down, the match ends with a notice and no winner. |

## Settings

| Setting | Default | Allowed |
|---|---|---|
| Game | Rock paper scissors | or Trapdoors, while it stays |
| Join countdown | 30 seconds | 5 to 600 (existing setting) |
| Vote time | 20 seconds | 10 to 60 |
| Grace for stream delay | 8 seconds | 0 to 30 |
| Points to win | 1 | 1 to 3 (2 is best of three) |
| Side names | "Twitch chat", "YouTube chat" | text, up to 24 characters |
| Vote method, per platform | chat | later: clicks (Twitch), poll (YouTube) |
| Auto rematch | off | existing auto setting |

Reveal time, the number of draw replays and the replay clock are fixed in code until someone needs to change them.

## Design

**Colours.** Twitch purple `#9146FF` and YouTube red `#FF0033`. YouTube's brand site says its red recently changed to this from `#FF0000`.

**Brand rules, as I read them. I am not a lawyer.**

- **No logos.** Twitch does not generally approve its logos in third-party products (17). YouTube's logos may not be recoloured or altered and must link to YouTube (18). A logo on a hand breaks both.
- **Plain colour and the platform's name in plain text are fine** on our own overlay: they say where each team is and claim no endorsement. The names are a setting, so "Purple" and "Red" also work.
- **"YouTube" or "YT" may never be part of the app's name** (18). "streamDaddy" is fine.
- **Inside a Twitch Extension:** no Twitch name, branding or logo at all (19). There the purple side becomes "this chat". Whether plain purple counts as branding is **not confirmed**.

**Hands.** Our own drawn shapes, one set of three, filled with the side's colour and mirrored for the right side. The mockup tints system emoji only to show the idea. Emoji art belongs to Apple, Google or Microsoft and differs per computer, so the real pages must not use it.

| Stage | Full view (1920×1080) | Small overlay (400×300) |
|---|---|---|
| Idle | Nothing | Nothing |
| Joining | Title, countdown, both side names with joined counts and newest names | Title, countdown, two counts |
| Vote | Two fists facing each other, clock, votes in per side, score, how to vote | Fists, clock, how to vote |
| Lock | The fists pump three times, no clock | The same |
| Reveal | The hands open, the verdict, then each side's split and the clutch pick | Hands and verdict |
| Match over | The winner's name and colour fill the frame, with score and streak | Winner and score |

## What stays, what changes

**Stays:** the server (live updates, control token, saved settings), the chat adapter interface, the Twitch adapter and sign-in, the simulator, the random source, name cleaning, `!join`, the join countdown with its 5-empty-countdowns rule, auto, and the server clock the pages count from.

**Changes:**

- `src/game.js` is Trapdoors from `planRound` down. The new rules go in a new `src/rps.js` of the same shape (`state`, `onChange`, `handleChat`, `tick`, `setSettings`). The server picks one by the Game setting.
- Chat is listened to only while joining. It must also be listened to during a vote. For YouTube quota that is about 30 units for the join and 35 per vote, so about 65 for a one-round match and about 150 matches a day. Arithmetic, not measured.
- The YouTube adapter passes on each message's send time and reads once more after the lock.
- The simulator gets a side and fake votes.

**Trapdoors:** keep it, untouched and selectable, until rock paper scissors has run on one real stream. Then decide (question 4).

## React or plain HTML, bun or npm

- **New pages in React:** a new `web/` folder with Vite and TypeScript, installed and built with bun, served as built files by the existing server. The match dashboard, full view and overlay are all new pages, so they follow your rule.
- **Not Next.js.** OBS and one browser tab load these pages from 127.0.0.1. There is no routing, no server rendering and nothing to deploy, so Next.js would add a second server for no gain. A Twitch Extension must also be a zip of static files with no inline scripts (4), which a Vite build already is.
- **The old plain pages are left alone** while Trapdoors stays, and deleted with it. Porting them changes nothing a player sees.
- **The server stays Node with no dependencies.** It is not a new project. An Extension backend would be one, and would use bun.
- **The cost:** "nothing to install" stops being true. Starting the game needs one build step.

## Build steps

One pull request each. Steps 6 to 9 wait for your answers.

1. **The rules, playable with fake chatters.** `src/rps.js` with tests, the Game setting, simulator sides and fake votes, and a bare React dashboard page that runs a whole match and shows the result as text.
2. **The overlay and full view:** drawn hands, clock, lock, reveal, match over.
3. **Chat against the streamer.** After this you can play on Twitch alone.
4. **Real YouTube chat:** listening during votes, the read after the lock, the disconnect rule, the quota warning.
5. **Best of three, clutch pick, streak.** Comeback rule and taunt can follow.
6. **YouTube poll** with a Connect YouTube sign-in (question 3).
7. **Twitch clicks through Heat,** as an experiment (question 2).
8. **Our own Twitch Extension and backend,** only if step 7 shows clicking is worth it.
9. **Remove Trapdoors** and the plain pages (question 4).

## Choices I settled

Typed votes first, with clicks and polls as extra vote methods. Votes can change. Anyone in the chat may vote; joining fills the sides and starts the match. One grace time, not a delay setting per platform. Random tie-break. No crowd-size correction. Chat against the streamer when one platform is connected. No logos. React with Vite, not Next.js. A YouTube poll, if built, uses your own Google Cloud project, the one that holds today's API key. No Twitch Polls: they need affiliate or partner status and add nothing over typed votes.

## Open questions

**1. Do you stream to Twitch and YouTube at the same time today?**

- (a) Yes, one OBS output to both.
- (b) Twitch only for now.
- (c) Both, but not at the same time.

Recommendation: in every case keep step 3 early, so the first live test needs only Twitch. With (b) or (c), steps 4 and 6 can wait.
Depends on it: the order of steps 3, 4 and 6, and what the first live test looks like.

**2. Clicking on Twitch: how far do you want to go?**

- (a) Typed votes only.
- (b) Try Heat on your channel for one stream. No server, but a hobby service with no terms, and desktop viewers only.
- (c) Build our own Extension. A public server to run and pay for, an 8 to 14 day review for every version, and the app is no longer local-only.

Recommendation: (a) now, (b) once the game has been played live, (c) only if (b) shows clicking adds something typing does not.
Depends on it: whether steps 7 and 8 exist, and whether streamDaddy ever needs hosting.

**3. Build the YouTube poll?**

- (a) No. YouTube votes by typing, like Twitch.
- (b) Yes, as an option. You sign in with Google and grant permission to manage your YouTube account, far broader than reading chat, and you create a sign-in client in your Google Cloud project. Voters still see the running count, cannot change their vote, and are anonymous.

Recommendation: (a) for the first live test. Pick (b) later only if a one-tap vote for YouTube viewers on phones and TVs is worth the broad permission.
Depends on it: whether step 6 exists and whether the app ever holds a Google sign-in.

**4. What happens to Trapdoors?**

- (a) Keep both behind a Game setting until rock paper scissors has run on one real stream, then decide.
- (b) Remove it now. Git keeps the code.
- (c) Keep both for good.

Recommendation: (a). It costs one setting, and Trapdoors is the only game that works today.
Depends on it: when step 9 happens, and whether the plain pages are ever ported or just deleted.

## Sources

All read on 14 December 2026.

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
11. YouTube, quota costs: <https://developers.google.com/youtube/v3/determine_quota_cost>
12. Google, OAuth for limited-input devices: <https://developers.google.com/identity/protocols/oauth2/limited-input-device>
13. YouTube, the `liveChatMessage` resource (`pollDetails`): <https://developers.google.com/youtube/v3/live/docs/liveChatMessages>
14. YouTube Help, live polls: <https://support.google.com/youtube/answer/15268877>
15. Google Cloud Help, Manage App Audience: <https://support.google.com/cloud/answer/15549945>
16. YouTube Help, live streaming latency: <https://support.google.com/youtube/answer/7444635>. Twitch's own article (<https://help.twitch.tv/s/article/low-latency-video>) would not load for me; the Twitch figures are from third-party guides.
17. Twitch, Trademark Guidelines: <https://legal.twitch.com/en/legal/trademark>. `#9146FF` is as widely reported from Twitch's brand site, which I did not load.
18. YouTube API Services, Branding Guidelines: <https://developers.google.com/youtube/terms/branding-guidelines>. The red is from <https://brand.youtube/youtube-logo>.
19. Twitch, Extensions Guidelines and Policies, rule 4.3: <https://dev.twitch.tv/docs/extensions/guidelines-and-policies>

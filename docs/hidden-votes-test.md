# A one-off test: can Twitch keep votes out of chat?

A one-off test to run on your own channel. Twitch can hold back a message that contains a blocked term, show it only to you and your moderators, and still send it to this app. If that works for `!rock`, `!paper` and `!scissors`, viewers can vote without anyone reading it. So far this has only been tried against the local fake of Twitch.

## Before you start

- A second Twitch account that is a plain viewer on your channel, signed in on your phone or in a private browser window. Its messages must be able to appear in your chat, so check follower-only or verified-phone settings.
- You do not need to be live, and offline is better: while the test runs, anyone's message with one of the words is held too.
- Stop streamDaddy if it is running.

## Run it

1. In the top folder of the repo: `npm run test-hidden-votes`, then press Enter.
2. Open the link it prints in the browser where you are signed in as the streamer, check the code and approve.
3. Answer `y` if it names your streaming channel.
4. Type what it tells you, from the account it names, and answer its questions. It prints where every message went. For two parts you give the second account the VIP and then the moderator role and take it away again; type `s` to skip a part.
5. Copy the result at the end. It holds no account names or ids, but read your own words in line 6 before you paste it.

It takes about 10 minutes. **Ctrl+C** stops it at any time and cleans up.

## The permissions it asks for

For this test only:

| Permission | Why |
|---|---|
| `user:read:chat` | To see whether a vote shows up in normal chat |
| `moderator:manage:automod` | To receive the held messages, and to clear the test's own without publishing them |
| `moderator:manage:blocked_terms` | To add the three words and remove them again |

The game itself still asks only for `user:read:chat`. The test does not read or change the game's saved sign-in. Its own token is never written to disk and is cancelled at the end.

## What it changes on your channel

It adds the three words to your blocked terms, and one or two other spellings of `!rock` if a plain "rock" gets caught. It removes them at the end, on Ctrl+C, when a question stays unanswered for 10 minutes, and at the next start after a crash. A word that was already on your list stays. It posts nothing in chat and changes no AutoMod setting. If the clean-up cannot reach Twitch, it names the words that are left: start the test again, or remove them in Creator Dashboard, Settings, Moderation, Blocked terms and phrases.

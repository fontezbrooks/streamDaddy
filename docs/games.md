# The games: rules and settings

Both games are played in chat and run from their dashboard. How to start them is in the [README](../README.md#start).

## Trapdoors

- Viewers join with `!join` while joining is open. Nothing else in chat does anything, and `!join` does nothing at any other time.
- A second `!join` from the same player does nothing. A player is a platform plus a user id, so "Sam" on Twitch and "Sam" on YouTube are two players.
- **Open round** opens joining and starts the join countdown, 1 minute unless changed. Nothing counts down before the streamer presses it. At zero the round starts by itself. **Start now** starts it sooner.
- The player limit (50 unless changed) is a maximum, not a number to wait for. If it is reached before the countdown ends, the round starts at once. `0` means no limit.
- A round needs 2 players. If the countdown ends with fewer, joining stays open and the countdown starts again; the views and the dashboard say how many more players are needed. After 5 countdowns in a row with fewer than 2 players, joining closes by itself, exactly as **End round** does: the screen clears, auto is switched off, and the dashboard says why. A round that starts sets the count back to zero. Press **Open round** to start over.
- The 5 is fixed in the code (`MAX_EMPTY_COUNTDOWNS` in `games/trapdoors/game.js`); it is not a dashboard setting.
- A round lasts 30 seconds plus 3 seconds per player, or 1 minute if that comes to less, but never more than the longest round set on the dashboard (5 minutes unless changed). With that default: 2 players take 1 minute, 10 take 1 minute, 50 take 3 minutes, 90 or more take 5 minutes. With a longest round of 1 minute or less, every round lasts exactly that long. There is always a winner by the end.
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

YouTube votes count by the time they were typed, compared with this computer's clock, so the clock should be right. All the rules and why they are so: the [spec](specs/rock-paper-scissors.md).

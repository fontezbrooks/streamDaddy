## Code Review Rules

These rules are for reviewing a pull request. They do not change how code is written here.

Reworked from the review agents of [ECC](https://github.com/affaan-m/ECC), MIT License, Copyright (c) 2026 Affaan Mustafa.

### Before you report a finding

- Report it only when you are sure it is a real problem. Name the file and line, the input or state that triggers it, and the bad result.
- Read the code around the change first: callers, types, tests, and what the framework already does. Drop the finding when one of them handles the case.
- For P0 and P1, also say why the existing types, checks and tests do not stop it. If you cannot, lower the priority or drop the finding.
- Report one cause once, with all the places it affects.
- Leave unchanged code alone, unless the change makes it fail or it holds a P0 security problem.
- No finding is a valid result. Do not add small remarks to have something to say.

### What counts as serious

- **P0**: anyone can use it to get in, read private data or run code; or it loses or corrupts data in normal use.
- **P1**: a wrong result, crash, broken promise to existing users, or security hole that a realistic case reaches.
- **P2**: a real fault with a small effect or a rare trigger. Name the trigger.
- Do not report anything below P2.

### What to check

- **Behavior**: something that worked before and now does not, also for saved settings, a saved sign-in, the variables in `.env`, the chat commands and the addresses that streamers put in OBS. Check empty, missing, repeated and very large input.
- **Errors**: a failure that is hidden, reported as success, or leaves work half done. A call to another service without a time limit.
- **Order and timing**: two runs at once, a retry that does the work twice, an old answer that overwrites a newer one.
- **Data**: a list that grows without limit, or a saved file of an older version that no longer loads.
- **Interface**: a state that shows old data, or a load or save that fails without telling the user.
- **Tests**: new behavior or a fixed bug without a test that would fail without the change. A test that passes whatever the code does.
- **These rules**: a change that makes a sentence in `AGENTS.md` or `SECURITY.md` untrue, and leaves that sentence as it is.

### Security in every review

Also follow `SECURITY.md`. Always check for:

- Secrets in code, logs, error messages or files made for sharing. Give the place and the kind of secret, never its value.
- Outside input that reaches a command, a file path, HTML, or the address of a request.
- An action under `/api/` that is answered without the control token.
- A state change that another website can trigger through the streamer's browser.

### Known false alarms

Do not report these without proof from this repository:

- Formatting, naming, length, complexity and import order.
- "Add error handling" or "validate input" when a caller or the framework already does it.
- A possible null value that a type or an earlier check rules out.
- A missing `await` on a call that is detached on purpose.
- Fixed values, made-up tokens and sample keys in tests, in `shared/dev/` and in `.env.example`.
- The Twitch client ID in `shared/server.ts`. It is public and only names the app.
- `Math.random()` where nothing depends on it for security.
- A different language, library or structure than the one the project uses.
- What the README lists under "What has not been run live", unless the change makes it larger.

### This project

streamDaddy runs chat games on the streamer's own computer. Viewers play by typing in Twitch or YouTube chat, and the pages are shown live on stream.

- **What a viewer sends never becomes HTML, code, a command, a file path or an address.** Anyone can type in the chat, and their name lands on the stream and on the dashboard, which can control the game. Flag a chat name or chat text that reaches a page in any way but as plain text, and a name that skips the clean-up. Safe way: a game puts each name through `sanitizeName`, only compares the text with its commands, and never puts the text into its state. Pages write with `textContent` or as plain text in React.
- **Nothing tells a vote or the streamer's pick before the reveal.** What `/events` sends needs no token and is shown on stream, so viewers could see which hand wins and change their vote. Flag a hand, a count per hand, or the fact that the streamer picked, in the state, a message, an error or a log. A message that is sent for one hand and not for another tells it too. Safe way: votes stay inside `createRps` and reach the state once, as `result`. Only `split` and `picked` answer earlier, and they need the control token. `games/rock-paper-scissors/test/privacy.test.ts` is never skipped or made weaker.
- **A vote counts by when it was typed, and a round keeps the times it started with.** YouTube can hand a message over seconds late. Flag a vote that counts although it was typed before its vote opened or after the lock ended, one typed in time that is lost, and a changed time setting that moves a round that is already on. Safe way: compare `sentAt` with `voteOpenedAt` and the end of the lock, wait for `flush` before the reveal, and take the length of the lock from `graceMs`, not from the settings.
- **YouTube's daily allowance is not wasted, and a refusal is not hidden.** Each chat connection costs 5 of 10,000 free units a day. When they are gone, YouTube viewers cannot play until the next day. Flag a chat connection while no joining, vote or lock is on, a request that is not counted, a new try after a failure that cannot pass, and a refusal that is taken for a normal end: then the dashboard says connected and no vote arrives. Safe way: `setListening`, `spend`, and `isLasting` and `isFinal` in `shared/adapters/youtube.ts`.

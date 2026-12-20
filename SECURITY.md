# Security Policy

## Report a vulnerability

Please do not put details of a vulnerability in a public issue or pull request.

Open the **Security** tab of this repository and choose **Report a vulnerability**. If that button is missing, open an issue that only asks for a private contact. Say which commit you used, how to repeat the problem, and what an attacker gains. Leave out working tokens and keys.

Fixes go into `main` only. There are no releases yet.

## Security rules

These must stay true after every change. People and automatic reviews check against them.

### Input

- Everything from outside is untrusted: chat names and messages, requests to the server, pasted links, saved files, and the answers of Twitch and YouTube.
- Text from outside is never turned into running code.
- Only the start runs other programs: bun or npm, with fixed arguments. Nothing from chat, a request or a settings file reaches a command.
- The server sends only the built pages that `shared/pages.ts` names and the scripts and styles beside them. An address cannot lead out of that folder.
- The server never opens a pasted link. It takes only the video id out of it and asks YouTube about that.
- The body of a request has a size limit, and the games cut chat names to length.

### Data

- Secrets stay out of the code, the history, logs and error messages. A secret that got out is replaced, not only deleted.
- The Twitch sign-in goes only to Twitch and the YouTube key only to Google, both over HTTPS. The check of certificates stays on.
- An unexpected error in a request is answered with "Server error." Its details are printed only in the streamer's own terminal.

### Build and dependencies

- `bun.lock` is committed, and the checks on GitHub install exactly what it says. The server itself runs without any package. A new package has to be added to the list in `shared/test/repo.test.ts`, and comes from a known source.
- Workflows have the fewest rights they need and do not run code from a stranger's pull request with access to secrets.

### The local server

- Every action under `/api/` checks the control token before it does anything. When a check fails, the action is refused.
- The control token is new at every start and comes from a secure generator.
- The pages and `/events` can be read without a token, so they hold no vote before the reveal, no sign-in and no key. The only secret in them is the control token itself, in the home page and the dashboards.

## What counts as a finding

A finding names the place in the code, who can attack, what they send, what they gain, and why the existing checks do not stop it. A secret is reported by place and kind, never by its value.

| Severity | Meaning |
| --- | --- |
| Critical | A chat message, another website or the answer of a service runs code on the streamer's computer or in one of the pages. A working secret is in the repository. |
| High | Somebody else gets the Twitch sign-in or the YouTube key, or one of them is shown on a page or in a log. Another website or another device controls the game. |
| Medium | A real weakness that needs unusual conditions or has a small effect. |

Finding nothing is a valid result.

## Not a finding

- The Twitch client ID in `shared/server.ts`. It is public and only names the app.
- Empty or sample values in `.env.example`, and made-up tokens and keys in tests and in `shared/dev/`. They open nothing real.
- The links of the stand-ins for Twitch and YouTube in `shared/dev/` work without a token. They listen on `127.0.0.1` and hold nothing real.
- A program that already runs on the streamer's computer can open the dashboard and control the game. The control token protects against other websites, not against that.
- `Math.random()` where nothing depends on it for security.
- A missing limit, header or extra layer without a way to use it in an attack.
- An old dependency whose weak part this project does not use.

## This project

Worth protecting are the streamer's Twitch sign-in and YouTube key, their computer, and what is shown on their live stream. An attacker can be anyone who types in the chat, a website that is open in the streamer's browser, or another device in the same network.

- **What a viewer sends never becomes HTML, code, a command, a file path or an address.** Anyone can type in the chat, and their name lands on the stream and on the dashboard, which holds the control token. Safe way: a game puts each name through `sanitizeName` in `shared/rules.ts`, only compares the text with its commands, and never puts the text into its state. Pages write with `textContent` or as plain text in React. The header `Content-Security-Policy` is not loosened.
- **The Twitch sign-in and the YouTube key are never shown, sent to a page or put into the repository.** Not in `/events`, in the answer of an action, in an error or in a log. Whoever has the sign-in can read chat as the streamer. Safe way: the sign-in that the game saves is one private file in the user's own settings folder. Only when that folder cannot be written, an older file in the top folder stays in use, which git ignores. The key, and a token that is pasted in by hand, are in `.env`, which git ignores. No message about a failure holds the address of a request or a raw network error, because the address of a request to YouTube holds the key. The game asks Twitch only for `user:read:chat`.
- **Only the home page and the dashboards control the game.** Another website or device must not start, stop or change anything, nor read a vote before the reveal. Safe way: the server listens on `127.0.0.1` only, answers only to that address and `localhost`, and changes nothing on a GET. Every action needs the header `X-Control-Token`, and is refused when the browser names another website as its origin. `/full` and `/overlay` never get the token, no answer allows other websites to read it, and no page can be put in a frame.

---

Parts of these rules are reworked from [ECC](https://github.com/affaan-m/ECC), MIT License, Copyright (c) 2026 Affaan Mustafa.

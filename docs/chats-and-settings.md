# Chats and settings

How to connect each chat is in the [README](../README.md#your-chats). This page has the rest.

## Twitch

The game reads your own channel unless `TWITCH_CHANNEL` names another one. **Disconnect Twitch** deletes the saved sign-in and tells Twitch to cancel it.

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

## YouTube

**The link of the stream.** Links from the watch page, the Share button (`youtu.be`), `youtube.com/live/` and YouTube Studio's live page all work, and so does the bare video id. A link to a channel, such as `youtube.com/@name/live`, does not: it does not say which stream. The link takes effect at once, a new one replaces the old one, and it is saved, so a restart during the stream keeps it. When the stream has ended, the page says so and asks for the new link. **Try again** asks YouTube again, for example when you pasted the link before you were live.

**The daily allowance.** Google gives each project 10,000 units a day. The game is connected to YouTube chat only while messages count, and each connection of about 10 seconds costs 5 units. A Trapdoors round costs about 30 units with the one-minute join countdown, so about 333 rounds a day. When the countdown runs 5 times because too few players join, it costs about 150 units, so about 66 rounds a day. A rock paper scissors match of one round costs about 35 units, so about 285 matches a day. With two draw replays and 5 countdowns it costs about 125 units, so about 80 matches a day. A best of three costs 55 to 75 units, or up to 225. The game counts what it uses (YouTube does not tell). Both dashboards show the count, what a round or match uses and how many more that leaves today, and warn before it runs out. Then YouTube viewers cannot play until midnight Pacific time; Twitch is not affected. The figures are arithmetic and have not been measured on a real stream.

If YouTube refuses to push its chat, the game reads it every few seconds instead, by itself, and the page says so. That costs about twice as much.

## Kick (not built)

Kick delivers chat only to a public internet address, and this server listens on your own computer only.

## Settings files

Settings from the dashboards (all but **Auto rounds** and **Auto rematch**, which are off at every start) and the YouTube stream are kept in `.streamdaddy-settings.json`, and the count of YouTube units in `.streamdaddy-youtube-quota.json`, both in the top folder and git-ignored. Delete the first to go back to the defaults.

These go in a `.env` file in the top folder (copy `.env.example`). All are optional:

| Variable | Default | Meaning |
|---|---|---|
| `YOUTUBE_API_KEY` | unset | Needed for YouTube chat. See [YouTube](../README.md#youtube) in the README. |
| `PORT` | `4747` | Port on 127.0.0.1. |
| `MAX_PLAYERS` | `50` | Trapdoors' player limit until one is saved on its dashboard. |
| `SEED` | random | A fixed number makes every round repeatable. Testing only. |
| `TWITCH_CLIENT_ID`, `TWITCH_ACCESS_TOKEN`, `TWITCH_CHANNEL` | unset | See [Twitch](#twitch). |

import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createGame, checkSettings, MIN_ROUND_MS, WINNER_PAUSE_MS, MAX_EMPTY_COUNTDOWNS } from '../games/trapdoors/game.ts';
import { createRps, checkSettings as checkRpsSettings, MAX_EMPTY_COUNTDOWNS as MAX_EMPTY_RPS_COUNTDOWNS, SIDES, MAX_REPLAYS, REPLAY_VOTE_MS, maxRounds } from '../games/rock-paper-scissors/rps.ts';
import { createSimulator } from './adapters/simulator.ts';
import { createTwitchAdapter } from './adapters/twitch.ts';
import { createYouTubeAdapter, quotaHours, unitsFor, LAST_WAIT_SECONDS, DAILY_QUOTA_UNITS, type YouTubeAdapter } from './adapters/youtube.ts';
import { createTwitchAuth, moveSavedSignIn, userSettingsDir, type TwitchAuth } from './twitch-auth.ts';
import { createPages } from './pages.ts';
import { at, entryOf, expected, isObject, isOneOf, messageOf } from './read.ts';
import { isVideoId, parseYouTubeLink } from './youtube-link.ts';
import type { RpsState, Settings as RpsSettings, Side } from '../games/rock-paper-scissors/types.ts';
import type { Settings as TrapdoorsSettings, TrapdoorsState } from '../games/trapdoors/types.ts';
import type { Answers, Common, PublicState, Reply } from './messages.ts';
import type { ChatAdapter, ChatState, ChatStatus, GameName, Outcome, Platform, Quota, RealChat } from './types.ts';

const HOST = '127.0.0.1';
const DEFAULT_PORT = 4747;
const TICK_MS = 250;
const MAX_BODY_BYTES = 10_000;
const MAX_SIM_JOIN = 50;
const MAX_SIM_FIELD = 300;
const SSE_RETRY_MS = 2_000;
// The repo root, one folder up. A streamer's saved settings and older sign-in file are there and must stay there.
const REPO_ROOT = new URL('../', import.meta.url);
const NOT_RPS = 'Rock paper scissors is not the selected game.';
/** The Game setting. The server names each game it runs; there is no plugin system. */
const GAME_NAMES = ['trapdoors', 'rps'] as const;
/** What Open match may be asked for. `auto` goes by the connected chats; the other two are there so fake chatters can play both kinds of match. */
const VERSUS = ['auto', 'chats', 'streamer'] as const;
const BAD_SIDE = `A fake chatter's side must be one of: ${SIDES.join(', ')}.`;
// The streamDaddy Twitch application (client type Public). A client ID is
// public, not a secret: it only names the app on Twitch's sign-in page.
// TWITCH_CLIENT_ID in the environment replaces it. Never put a token here.
export const DEFAULT_TWITCH_CLIENT_ID = 'tawqcj6dm4wonweuwfco7fcj7bswqw';
// Where older versions kept the sign-in; it is moved to the user's settings folder at start-up.
export const OLD_TWITCH_TOKEN_FILE = fileURLToPath(new URL('.twitch-tokens.json', REPO_ROOT));
const TWITCH_TOKEN_NAME = 'twitch-tokens.json';
export const SETTINGS_FILE = fileURLToPath(new URL('.streamdaddy-settings.json', REPO_ROOT));
/** This app's count of the YouTube quota units it has used today. Git-ignored, like the settings. */
export const YOUTUBE_QUOTA_FILE = fileURLToPath(new URL('.streamdaddy-youtube-quota.json', REPO_ROOT));
// Chat counts while a game is in one of these stages. Listening to YouTube chat costs quota, so it is done only then.
const LISTEN_PHASES: readonly string[] = ['joining', 'vote', 'lock'];
// The longest the reveal waits for late messages after the lock. What takes longer is given up on.
const LAST_READ_MS = 10_000;
const TWITCH_NOT_SET_UP = 'Twitch sign-in is not set up. Add TWITCH_CLIENT_ID to the .env file and restart.';
const NO_YOUTUBE_KEY = 'YouTube needs an API key first. Add it as YOUTUBE_API_KEY to the .env file and restart.';
const NOT_SAVED = 'Changed, but it could not be saved on this computer, so it will be forgotten at the next restart.';
// A stream longer than this is unusual; warn when YouTube's free quota would run out sooner.
const LONG_STREAM_HOURS = 8;
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
};

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const sameToken = (given: unknown, right: string): boolean => {
  const a = Buffer.from(String(given ?? '')), b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** What a page sent with an action. Each action checks what it uses. */
type Body = Readonly<Record<string, unknown>>;

function readJson(req: IncomingMessage): Promise<Body> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => {
      if (size > MAX_BODY_BYTES) return reject(new HttpError(413, 'Request body too large.'));
      try {
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!isObject(body)) throw new Error('not an object');
        resolve(body);
      } catch {
        reject(new HttpError(400, 'Body must be a JSON object.'));
      }
    });
  });
}

const field = (value: unknown): string => (typeof value === 'string' ? value.slice(0, MAX_SIM_FIELD) : '');
const sideOk = (side: unknown): side is RealChat | undefined => side === undefined || isOneOf(SIDES, side);

interface Saved {
  readonly game: GameName;
  readonly trapdoors: Partial<TrapdoorsSettings>;
  readonly rps: Partial<RpsSettings>;
  readonly videoId: string | null;
}

// Saved settings win over the starting values. A missing, damaged or tampered file is ignored.
// The file is Trapdoors' settings, as before there were two games, plus `game`, `rps` and the YouTube stream's video id.
function savedSettings(file: string | undefined): Saved {
  const nothing: Saved = { game: GAME_NAMES[0], trapdoors: {}, rps: {}, videoId: null };
  if (!file) return nothing;
  try {
    const content: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!isObject(content)) return nothing;
    const { game = GAME_NAMES[0], rps: rpsPart = {}, youtubeVideoId, ...trapdoorsPart } = content;
    const [trapdoors, rps] = [checkSettings(trapdoorsPart), checkRpsSettings(rpsPart)];
    if (!isOneOf(GAME_NAMES, game) || !trapdoors.ok || !rps.ok) return nothing;
    // Auto is for the stream it was switched on in: a start that opens rounds or matches by itself is a surprise.
    return { game, trapdoors: { ...trapdoors.settings, auto: false }, rps: { ...rps.settings, auto: false }, videoId: isVideoId(youtubeVideoId) ? youtubeVideoId : null };
  } catch {
    return nothing;
  }
}

// Written beside the real file and renamed over it, so a crash cannot leave half a file.
async function writeWhole(file: string, text: string): Promise<void> {
  await writeFile(`${file}.tmp`, text);
  await rename(`${file}.tmp`, file);
}

// Auto rounds reopen joining again and again, and YouTube chat costs quota while joining is open.
// Worked out for the shortest round, which is the costly case.
function autoWarning(settings: TrapdoorsSettings, chats: readonly ChatState[], quota: Quota | undefined): string | null {
  const inUse = chats.some((chat) => chat.platform === 'youtube' && chat.status !== 'off');
  if (!inUse || !settings.auto) return null;
  const shortestRound = Math.min(settings.roundSeconds, MIN_ROUND_MS / 1000);
  const hours = quotaHours(settings.joinSeconds, settings.joinSeconds + shortestRound + WINNER_PAUSE_MS / 1000, quota?.readMs);
  if (hours >= LONG_STREAM_HOURS) return null;
  return `With auto rounds on, YouTube's free daily allowance for reading chat lasts about ${Math.round(hours)} hours of small rounds. `
    + 'After that YouTube viewers cannot join until the next day. A shorter join countdown makes it last longer.';
}

const count = (number: number): string => number.toLocaleString('en-US');

/** What the pages say about YouTube's daily allowance. */
type Allowance = Pick<Common, 'youtubeNote' | 'youtubeWarning'>;
/** What one round or match uses: in words, and in units what it usually uses and the most it can. */
interface Cost { readonly word: string; readonly plural: string; readonly cost: string; readonly usual: number; readonly most: number }

/**
 * What a dashboard says about YouTube's daily allowance: the same for both games, with each game's own cost.
 * What is left is this app's own count: YouTube does not say, and another app with the same key is not counted.
 */
function allowance(quota: Quota, { word, plural, cost, usual, most }: Cost): Allowance {
  const left = Math.max(0, DAILY_QUOTA_UNITS - quota.used);
  const more = Math.floor(left / usual);
  return {
    youtubeNote: `YouTube chat: this app has used about ${count(quota.used)} of YouTube's ${count(DAILY_QUOTA_UNITS)} free units today. ${cost} `
      + `That is enough for about ${count(more)} more ${more === 1 ? word : plural} today.${quota.oldReads ? ` ${quota.oldReads}` : ''}`,
    youtubeWarning: left >= most ? null
      : `YouTube's free daily allowance is nearly used up: about ${count(left)} units are left by this app's count, and a ${word} can use ${count(most)}. `
        + `If it runs out during a ${word}, YouTube chat drops out. It resets at midnight Pacific time.`,
  };
}

/** Joining with too few players costs the same in both games: the most is every countdown it can have before it closes by itself. */
const emptyCountdowns = (times: number): string => `the countdown runs ${times} times because too few players join`;

/** Trapdoors listens to YouTube chat only while joining is open, so a round costs what its join countdown costs. */
function trapdoorsAllowance(settings: TrapdoorsSettings, quota: Quota): Allowance {
  const usual = unitsFor(settings.joinSeconds, quota.readMs);
  const most = unitsFor(settings.joinSeconds * MAX_EMPTY_COUNTDOWNS, quota.readMs);
  const cost = `A round uses about ${count(usual)}, or ${count(most)} when ${emptyCountdowns(MAX_EMPTY_COUNTDOWNS)}.`;
  return allowance(quota, { word: 'round', plural: 'rounds', cost, usual, most });
}

/**
 * Rock paper scissors listens to YouTube chat from the join to the end of the lock, and a few seconds more for late votes.
 * What a match costs is arithmetic from the settings and how long YouTube last kept a connection open.
 */
function rpsAllowance(settings: RpsSettings, quota: Quota): Allowance {
  const round = (voteSeconds: number): number => unitsFor(voteSeconds + settings.graceSeconds + LAST_WAIT_SECONDS, quota.readMs);
  const points = settings.pointsToWin;
  const joining = (countdowns: number): number => unitsFor(settings.joinSeconds * countdowns, quota.readMs);
  const rounds = (number: number, countdowns = 1): number => joining(countdowns) + number * round(settings.voteSeconds);
  // Without draws: from the fewest rounds that win it to all of them. At one point to win these are the same.
  const least = rounds(points);
  const usual = rounds(maxRounds(points));
  // The longest match: every join countdown, then every round, each with every draw replay. Not in it: a round
  // played again because nobody at all voted, or because a chat dropped. Those are rare, and two in a row end the match.
  const most = rounds(maxRounds(points), MAX_EMPTY_RPS_COUNTDOWNS) + maxRounds(points) * MAX_REPLAYS * round(REPLAY_VOTE_MS / 1000);
  const cost = points === 1
    ? `A match of one round uses about ${count(usual)}, or ${count(most)} with two draw replays and when ${emptyCountdowns(MAX_EMPTY_RPS_COUNTDOWNS)}.`
    : `A match to ${points} points uses about ${count(least)} to ${count(usual)}, or up to ${count(most)} when every round is drawn twice first and ${emptyCountdowns(MAX_EMPTY_RPS_COUNTDOWNS)}.`;
  return allowance(quota, { word: 'match', plural: 'matches', cost, usual, most });
}

/** Only the YouTube adapter knows of a video. */
type AnyAdapter = ChatAdapter & Partial<Pick<YouTubeAdapter, 'video' | 'setVideo'>>;

export interface AppOptions {
  readonly token?: string;
  readonly seed?: number | undefined;
  /** Trapdoors' starting values. */
  readonly settings?: Partial<TrapdoorsSettings>;
  /** When given, this is where the dashboard's changes are kept. */
  readonly settingsFile?: string;
  /** The youtube adapter among them is told the stream's video id: the saved one, then what is pasted on a page. */
  readonly adapters?: readonly AnyAdapter[];
  /** `auth` is the Connect Twitch sign-in; `adapter` is the chat adapter it switches on and off. */
  readonly twitch?: { readonly auth: TwitchAuth; readonly adapter?: ChatAdapter };
  /** The folder of the built pages (tests). */
  readonly pagesDir?: string;
  /** The longest the reveal waits for late messages after the lock (tests). */
  readonly lastReadMs?: number;
}

/** Build the whole app: game, chat adapters, HTTP server. Nothing listens until listen(). */
export function createApp({ token = randomBytes(24).toString('hex'), seed, settings, settingsFile, adapters = [], twitch, pagesDir, lastReadMs = LAST_READ_MS }: AppOptions = {}) {
  const pages = createPages({ token, ...(pagesDir && { builtDir: pathToFileURL(`${pagesDir}/`) }) });
  const saved = savedSettings(settingsFile);
  const games = { trapdoors: createGame({ seed, ...settings, ...saved.trapdoors }), rps: createRps({ seed, ...saved.rps }) };
  /** The Game setting: the one game that hears chat, runs on the clock and is sent to the pages. */
  let active: GameName = saved.game;
  const simulator = createSimulator();
  const allAdapters: readonly AnyAdapter[] = [simulator, ...adapters];
  /** Only there when there is an API key. */
  const youtube = allAdapters.find((adapter) => adapter.platform === 'youtube');
  if (saved.videoId) youtube?.setVideo?.(saved.videoId);
  /** The stream whose chat is read. Kept in the settings file, also while there is no key. */
  let videoId = saved.videoId ?? youtube?.video ?? null;
  const bootId = randomUUID();
  const clients = new Set<ServerResponse>();
  let chats: readonly ChatState[] = [
    { platform: 'sim', status: 'off' },
    { platform: 'twitch', status: 'off', detail: 'not configured' },
    { platform: 'youtube', status: 'off', detail: 'not configured' },
  ];
  let port = 0;
  /** Which adapters have been told to listen. */
  const listening = new Map<ChatAdapter, boolean>();
  /** The chats that were connected at some time in the rock paper scissors match that is on. */
  let inMatch = new Set<RealChat>();
  let wasJoining = false;
  /** The lock that is waiting for late messages, by its end time. */
  let lastReadFor: number | null = null;
  let ticker: NodeJS.Timeout | undefined;
  let twitchRunning = false;
  let keptSettings = { trapdoors: games.trapdoors.state.settings, rps: games.rps.state.settings };
  let saving = Promise.resolve(true);

  // This goes to every page, with no token. A game's state must hold nothing a viewer may not see:
  // for rock paper scissors, nothing about the votes before the reveal.
  // `now` lets a page count down without trusting its own clock.
  // The quota figures hold no key and nothing about a vote: they come from the settings and a count of reads.
  const youtubeQuota = (): Allowance => {
    // Undefined when YouTube is not set up.
    const quota = chatOf('youtube').status === 'off' ? undefined : youtube?.quota?.();
    const nothing: Allowance = { youtubeNote: null, youtubeWarning: null };
    if (active === 'rps') return quota ? rpsAllowance(games.rps.state.settings, quota) : nothing;
    const { settings: current } = games.trapdoors.state;
    const said = quota ? trapdoorsAllowance(current, quota) : nothing;
    // That little is left now matters more than how long auto rounds could go on.
    return { ...said, youtubeWarning: said.youtubeWarning ?? autoWarning(current, chats, quota) };
  };
  const publicState = (): PublicState => {
    const common: Common = {
      isOn: isOn(), chats, realChats: realChats(), ...(twitch && { twitch: twitch.auth.state }),
      youtube: { hasKey: Boolean(youtube), videoId }, ...youtubeQuota(), bootId, now: Date.now(),
    };
    return active === 'rps' ? { game: active, ...games.rps.state, ...common } : { game: active, ...games.trapdoors.state, ...common };
  };
  const snapshot = (): string => JSON.stringify(publicState());
  const broadcast = (): void => {
    const frame = `data: ${snapshot()}\n\n`;
    for (const client of clients) client.write(frame);
  };

  // One write at a time, so the file ends up with the newest settings.
  const save = (): void => {
    if (!settingsFile) return;
    const content = (): string => JSON.stringify({ ...keptSettings.trapdoors, game: active, rps: keptSettings.rps, ...(videoId && { youtubeVideoId: videoId }) });
    saving = saving.then(() => writeWhole(settingsFile, content())).then(() => true, () => false);
  };

  const onGameChange = (name: GameName, state: TrapdoorsState | RpsState, settings: typeof keptSettings): void => {
    if (settings[name] !== keptSettings[name]) {
      keptSettings = settings;
      save();
    }
    if (name !== active) return;
    // A match that opens starts with the chats connected now. The disconnect rule is about these.
    const joining = state.phase === 'joining';
    if (joining && !wasJoining) inMatch = new Set(connectedChats());
    wasJoining = joining;
    const open = LISTEN_PHASES.includes(state.phase);
    for (const adapter of allAdapters) {
      // In rock paper scissors a chat that is not in the match is not read.
      const wanted = open && (!('sides' in state) || adapter.platform === 'sim' || state.sides.includes(adapter.platform));
      if (wanted === (listening.get(adapter) ?? false)) continue;
      listening.set(adapter, wanted);
      Promise.resolve(adapter.setListening?.(wanted)).catch(() => {});
    }
    broadcast();
  };
  games.trapdoors.onChange((state) => onGameChange('trapdoors', state, { ...keptSettings, trapdoors: state.settings }));
  games.rps.onChange((state) => onGameChange('rps', state, { ...keptSettings, rps: state.settings }));

  const chatOf = (platform: Platform): ChatState => expected(chats.find((chat) => chat.platform === platform), `the chat of ${platform}`);
  const connectedChats = (): RealChat[] => SIDES.filter((side) => chatOf(side).status === 'connected');
  /** A round or match that choosing the other game would cut short. One that is over is not, unless auto opens the next. */
  const isOn = (): boolean => {
    const { state } = games[active];
    if (state.phase !== 'finished') return state.phase !== 'idle';
    return Boolean('endsAt' in state ? state.endsAt : state.reopenAt);
  };
  /** The real chats in the round or match that is on, also when they have dropped since. */
  const realChats = (): RealChat[] => {
    const { state } = games[active];
    const sides: readonly Side[] = 'sides' in state ? state.sides : SIDES;
    return state.phase === 'idle' ? [] : SIDES.filter((side) => inMatch.has(side) && sides.includes(side));
  };
  /** The chats that were connected in this match and are not now. */
  const droppedChats = (): RealChat[] => [...inMatch].filter((side) => !connectedChats().includes(side));

  const setChatStatus = (platform: Platform, status: ChatStatus): void => {
    chats = chats.map((chat) => (chat.platform === platform ? { platform, ...status } : chat));
    // A Trapdoors round takes its players while joining is open, and nobody after that.
    const isTooLate = active === 'trapdoors' && games.trapdoors.state.phase !== 'joining';
    if (status.status === 'connected' && isOneOf(SIDES, platform) && !isTooLate) inMatch.add(platform);
    broadcast();
  };

  // The clock. One thing does not happen on time: when a rock paper scissors lock ends, a chat that can hand
  // messages over late is waited for first, so votes typed in time and delivered late are in before the
  // reveal. The rules count each vote by the time it was sent. Nothing is waited for when no such chat is in
  // the match, or when it is down.
  const tick = (): void => {
    const now = Date.now();
    if (active !== 'rps') return games.trapdoors.tick(now);
    const { phase, endsAt, sides } = games.rps.state;
    if (phase !== 'lock' || endsAt === null || now < endsAt) return games.rps.tick(now);
    if (lastReadFor === endsAt) return;
    const dropped = droppedChats();
    const late = allAdapters.filter((adapter) => adapter.flush && adapter.platform !== 'sim' && sides.includes(adapter.platform) && !dropped.includes(adapter.platform));
    const reveal = (): void => {
      // The match may have been ended, or another game chosen, while this waited.
      if (active === 'rps' && games.rps.state.phase === 'lock' && games.rps.state.endsAt === endsAt) games.rps.tick(Date.now(), droppedChats());
    };
    if (!late.length) return reveal();
    lastReadFor = endsAt;
    const giveUp = new Promise<void>((resolve) => { setTimeout(resolve, lastReadMs).unref(); });
    Promise.race([Promise.all(late.map((adapter) => adapter.flush?.())), giveUp]).then(reveal, reveal);
  };

  const startAdapter = (adapter: ChatAdapter): void => {
    const report = (status: ChatStatus): void => setChatStatus(adapter.platform, status);
    Promise.resolve(adapter.start((message) => games[active].handleChat(message, Date.now()), report))
      .catch((error: unknown) => report({ status: 'error', detail: messageOf(error) }));
  };

  // The sign-in decides whether the Twitch chat adapter runs, so no restart is needed.
  twitch?.auth.onChange((state) => {
    const { adapter } = twitch;
    const wanted = state.status === 'connected' && adapter !== undefined;
    if (wanted && !twitchRunning) startAdapter(adapter);
    if (!wanted && twitchRunning) {
      adapter?.stop();
      setChatStatus('twitch', { status: 'off', detail: 'not connected' });
    }
    twitchRunning = wanted;
    broadcast();
  });

  // The kind of rock paper scissors match, decided when it opens and fixed until it is over: with only one
  // chat connected, that chat plays the streamer. Returns the one chat, or undefined for the two chats.
  const loneChat = (versus: (typeof VERSUS)[number]): RealChat | undefined => {
    const connected = connectedChats();
    if (versus === 'chats' || (versus === 'auto' && connected.length !== 1)) return undefined;
    return connected.length === 1 ? connected[0] : SIDES[0];
  };

  const watch = async (id: string | null): Promise<Outcome> => {
    if (!youtube) return { ok: false, error: NO_YOUTUBE_KEY };
    videoId = id;
    youtube.setVideo?.(id);
    save();
    startAdapter(youtube);
    broadcast();
    return await saving ? { ok: true } : { ok: false, error: NOT_SAVED };
  };

  const actions: { readonly [Name in keyof Answers]: (body: Body) => Outcome<Answers[Name]> | Promise<Outcome<Answers[Name]>> } = {
    // The link of the live stream, pasted on a page. Sent again, it looks for the chat again.
    'youtube-link': ({ link }) => {
      if (!youtube) return { ok: false, error: NO_YOUTUBE_KEY };
      const parsed = parseYouTubeLink(link);
      return parsed.ok ? watch(parsed.videoId) : parsed;
    },
    'youtube-disconnect': () => watch(null),
    'twitch-connect': () => twitch?.auth.connect() ?? { ok: false, error: TWITCH_NOT_SET_UP },
    'twitch-disconnect': () => twitch?.auth.disconnect() ?? { ok: false, error: TWITCH_NOT_SET_UP },
    open: ({ versus = VERSUS[0] }) => {
      if (!isOneOf(VERSUS, versus)) return { ok: false, error: `The kind of match must be one of: ${VERSUS.join(', ')}.` };
      return active === 'rps' ? games.rps.openJoining(Date.now(), loneChat(versus)) : games[active].openJoining(Date.now());
    },
    start: () => games[active].startRound(Date.now()),
    end: () => games[active].endRound(),
    // `game` picks the game, and `end: true` with it ends what is on in the other one: the page asks the streamer first.
    // Every other value is a setting of that game.
    settings: async ({ game: wanted = active, end = false, ...patch }) => {
      if (!isOneOf(GAME_NAMES, wanted)) return { ok: false, error: `The game must be one of: ${GAME_NAMES.join(', ')}.` };
      if (wanted !== active && isOn() && end !== true) return { ok: false, error: 'End the match or round before changing the game.' };
      const result = games[wanted].setSettings(patch, Date.now());
      if (!result.ok) return result;
      if (wanted !== active) {
        if (games[active].state.phase !== 'idle') games[active].endRound();
        active = wanted;
        save();
        broadcast();
      }
      return await saving ? result : { ok: false, error: NOT_SAVED };
    },
    // `side` is for rock paper scissors: the platform a fake chatter stands in for.
    'sim-join': ({ count, side }) => {
      if (!sideOk(side)) return { ok: false, error: BAD_SIDE };
      const wanted = typeof count === 'number' && Number.isInteger(count) ? Math.min(Math.max(count, 1), MAX_SIM_JOIN) : 1;
      simulator.join(wanted, side);
      return { ok: true };
    },
    'sim-vote': () => {
      simulator.vote();
      return { ok: true };
    },
    // The one request that tells the split before the reveal. Like every action it needs the control token,
    // which no page shown on stream has. It reads the votes and changes nothing, so the pages are sent nothing.
    split: () => (active === 'rps' ? { ok: true, data: games.rps.split() } : { ok: false, error: NOT_RPS }),
    // The streamer's pick against a chat. It is private like a vote: the answer does not say which hand, and the
    // pages are sent nothing, not even that there was a pick. The dashboard asks `picked` to say "picked".
    pick: ({ hand }) => (active === 'rps' ? games.rps.pick(hand, Date.now()) : { ok: false, error: NOT_RPS }),
    picked: () => (active === 'rps' ? { ok: true, data: { picked: games.rps.picked() } } : { ok: false, error: NOT_RPS }),
    'sim-say': ({ name, text, side }) => {
      if (!sideOk(side)) return { ok: false, error: BAD_SIDE };
      if (!field(name).trim()) return { ok: false, error: 'Give the fake chatter a name.' };
      simulator.say(field(name).trim(), field(text), side);
      return { ok: true };
    },
  };

  const send = (res: ServerResponse, status: number, body: string, headers: Readonly<Record<string, string>> = {}): void => {
    res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
    res.end(body);
  };
  const sendJson = (res: ServerResponse, status: number, body: Reply<unknown>): void => send(res, status, JSON.stringify(body), { 'Content-Type': 'application/json' });

  const ownHosts = (): string[] => [`${HOST}:${port}`, `localhost:${port}`];

  async function handleControl(req: IncomingMessage, res: ServerResponse, name: string): Promise<void> {
    // Another website can make the browser send a request here, so a control
    // action needs the token (only our dashboard page has it) and, when the
    // browser names an Origin, that Origin must be this server.
    if (!sameToken(req.headers['x-control-token'], token)) throw new HttpError(403, 'Missing or wrong control token. Reload the dashboard.');
    const origin = req.headers.origin;
    if (origin !== undefined && !ownHosts().some((host) => origin === `http://${host}`)) throw new HttpError(403, 'Cross-site request refused.');
    if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'Send JSON.');
    const action = entryOf(actions, name);
    if (!action) throw new HttpError(404, 'Unknown action.');
    const result = await action(await readJson(req));
    if (!result.ok) throw new HttpError(409, result.error);
    sendJson(res, 200, { success: true, data: result.data ?? null, error: null });
  }

  function handleEvents(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
    res.write(`retry: ${SSE_RETRY_MS}\ndata: ${snapshot()}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
  }

  async function handleFile(res: ServerResponse, path: string): Promise<void> {
    const page = await pages.read(path, active);
    if ('error' in page) throw new HttpError(404, page.error);
    send(res, 200, page.body, { 'Content-Type': page.type });
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Refusing unknown Host names stops DNS-rebinding pages from talking to us.
    if (!isOneOf(ownHosts(), req.headers.host)) throw new HttpError(403, 'Unknown host.');
    const { pathname } = new URL(expected(req.url, 'the address of a request'), `http://${HOST}`);
    if (req.method === 'POST' && pathname.startsWith('/api/')) return handleControl(req, res, pathname.slice('/api/'.length));
    if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed.');
    if (pathname === '/events') return handleEvents(req, res);
    return handleFile(res, pathname);
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch((error: unknown) => {
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 500) process.stderr.write(`request failed: ${(error instanceof Error && error.stack) || String(error)}\n`);
      if (res.headersSent) return void res.end();
      sendJson(res, status, { success: false, error: status === 500 ? 'Server error.' : messageOf(error) });
    });
  });

  return {
    /** The game the Game setting picked. */
    get game() { return games[active]; },
    server,
    token,
    get port(): number { return port; },
    /** @param wantedPort 0 picks a free port */
    async listen(wantedPort: number): Promise<void> {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(wantedPort, HOST, resolve);
      });
      const address = server.address();
      port = typeof address === 'object' && address ? address.port : wantedPort;
      for (const adapter of allAdapters) startAdapter(adapter);
      await twitch?.auth.load();
      ticker = setInterval(tick, TICK_MS);
      ticker.unref();
    },
    close(): void {
      clearInterval(ticker);
      for (const adapter of allAdapters) adapter.stop();
      twitch?.adapter?.stop();
      for (const client of clients) client.end();
      server.close();
      server.closeAllConnections();
    },
  };
}

// TWITCH_ACCESS_TOKEN, when set, wins over the Connect Twitch button.
async function twitchFromEnv(env: NodeJS.ProcessEnv): Promise<{ auth: TwitchAuth; adapter: ChatAdapter }> {
  const tokenFile = await moveSavedSignIn(OLD_TWITCH_TOKEN_FILE, join(userSettingsDir(), TWITCH_TOKEN_NAME));
  const { TWITCH_ACCESS_TOKEN: accessToken, TWITCH_CHANNEL: channel } = env;
  const auth = createTwitchAuth({ clientId: env.TWITCH_CLIENT_ID?.trim() || DEFAULT_TWITCH_CLIENT_ID, ...(accessToken && { manualToken: accessToken }), tokenFile });
  return { auth, adapter: createTwitchAdapter({ ...(accessToken ? { accessToken } : { tokens: auth.tokens }), ...(channel && { channel }) }) };
}

// The key is set once, in .env. The stream is new every time, so its link is pasted on a page.
function adaptersFromEnv(env: NodeJS.ProcessEnv): YouTubeAdapter[] {
  const apiKey = env.YOUTUBE_API_KEY?.trim();
  return apiKey ? [createYouTubeAdapter({ apiKey }, { quotaFile: YOUTUBE_QUOTA_FILE })] : [];
}

const optionalInt = (value: string | undefined, name: string): number | undefined => {
  if (value === undefined || value === '') return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) throw new Error(`${name} must be a whole number, got "${value}".`);
  return number;
};

/** Starts the game as the streamer runs it: settings from .env, the saved Twitch sign-in, the real chats. */
export async function main(): Promise<void> {
  try { process.loadEnvFile(); } catch (error) { if (at(error, 'code') !== 'ENOENT') throw error; }
  const { env } = process;
  const twitch = await twitchFromEnv(env);
  const maxPlayers = optionalInt(env.MAX_PLAYERS, 'MAX_PLAYERS');
  const starting = checkSettings(maxPlayers === undefined ? {} : { maxPlayers });
  if (!starting.ok) throw new Error(`MAX_PLAYERS: ${starting.error}`);
  const app = createApp({
    adapters: env.TWITCH_ACCESS_TOKEN ? [twitch.adapter, ...adaptersFromEnv(env)] : adaptersFromEnv(env),
    twitch: env.TWITCH_ACCESS_TOKEN ? { auth: twitch.auth } : twitch,
    seed: optionalInt(env.SEED, 'SEED'),
    settings: starting.settings,
    settingsFile: SETTINGS_FILE,
  });
  await app.listen(optionalInt(env.PORT, 'PORT') ?? DEFAULT_PORT);
  const base = `http://${HOST}:${app.port}`;
  process.stdout.write(`streamDaddy is running. Open this in your browser:\n  ${base}/\nFor OBS:\n  Full view: ${base}/full\n  Overlay:   ${base}/overlay\n`);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    process.stderr.write(`Could not start: ${messageOf(error)}\n`);
    process.exit(1);
  });
}

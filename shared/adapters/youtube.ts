import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { at, entryOf, expected, listAt, messageOf, textAt } from '../read.ts';
import { REQUEST_MS } from '../request-limit.ts';
import type { ChatAdapter, ChatMessage, ChatStatus, Fetch, Quota, StreamedAnswer } from '../types.ts';

// YouTube Data API v3: public live chats can be read with an API key.
const API_URL = 'https://youtube.googleapis.com/youtube/v3';
// YouTube holds this one open and pushes messages over it. After about 10 seconds it closes it, and the next one carries on.
// https://developers.google.com/youtube/v3/live/docs/liveChatMessages/streamList
const PUSHED = 'liveChat/messages/stream';
// The old reads, one page every few seconds. Only used when YouTube will not push.
// https://developers.google.com/youtube/v3/live/docs/liveChatMessages/list
const READS = 'liveChat/messages';
/** How long YouTube's docs say a pushing connection stays open. */
const OPEN_MS = 10_000;
// Longer than that and we close it ourselves and open the next: on a network that went dead nothing else would tell.
const MAX_OPEN_MS = 15_000;
// From the start of one connection to the start of the next, at least this. If YouTube closes them early, or refuses
// them, pushing then costs no more than the old reads did.
const MIN_GAP_MS = 5_000;
const DEFAULT_POLL_MS = 5_000;
const MIN_POLL_MS = 1_000;
/**
 * How long the reveal waits after the lock for messages typed in time, with a connection open. YouTube's docs say "low
 * latency" and give no number, so this is a choice: the old reads came every 5 seconds, and a pushed message should be
 * well inside that. Raise it if votes typed in the last second of the lock go missing on a real stream.
 */
export const LAST_WAIT_SECONDS = 3;
const LAST_WAIT_MS = LAST_WAIT_SECONDS * 1_000;
// A connection opened during that wait hands over at once what it has. After this long with nothing, there was nothing.
const FIRST_PAGE_MS = 1_500;
const STEP_MS = 100;
// Google's price list, read on 15 December 2026: https://developers.google.com/youtube/v3/determine_quota_cost
/** The free allowance of a Google project, per day. It resets at midnight Pacific time. */
export const DAILY_QUOTA_UNITS = 10_000;
/** liveChatMessages.streamList, for each connection, and liveChatMessages.list, for each read. */
const UNITS_PER_READ = 5;
/** videos.list, once at start-up, to find the live chat. */
const UNITS_TO_FIND_CHAT = 1;
// The biggest page YouTube allows, at no extra cost, so what was typed between two connections always fits in one.
const MAX_RESULTS = 2_000;
const QUOTA_ZONE = 'America/Los_Angeles';
const CONNECTED = 'reads chat while joining or a vote is open';

/**
 * How many hours the free daily quota lasts when joining is open for
 * joinSeconds out of every cycleSeconds.
 * @param readMs how long one connection lasts
 */
export function quotaHours(joinSeconds: number, cycleSeconds: number, readMs = OPEN_MS): number {
  const unitsPerHour = UNITS_PER_READ * (3_600_000 / readMs) * (joinSeconds / cycleSeconds);
  return DAILY_QUOTA_UNITS / unitsPerHour;
}

/**
 * The quota units it costs to listen to chat for this long: one connection at once, then one every readMs.
 * @param readMs how long one connection lasts, or the wait between old reads
 */
export function unitsFor(seconds: number, readMs = OPEN_MS): number {
  return UNITS_PER_READ * Math.ceil((seconds * 1000) / readMs);
}

/**
 * The day YouTube's quota belongs to: the date in California, where the quota resets at midnight.
 * @param now epoch milliseconds
 * @returns YYYY-MM-DD
 */
export function quotaDay(now: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: QUOTA_ZONE }).format(now);
}

/** The time YouTube says this message was sent. Not a number when it says none. */
const sentAtOf = (item: unknown): number => Date.parse(String(at(item, 'snippet', 'publishedAt')));

/**
 * Turn one LiveChatMessage resource into a chat message, or null if it is not a text message.
 * `sentAt` is the time YouTube says the message was sent: it can be delivered well after that.
 */
export function parseYouTubeItem(item: unknown): (ChatMessage & { displayName: string; sentAt: number }) | null {
  if (at(item, 'snippet', 'type') !== 'textMessageEvent') return null;
  const text = at(item, 'snippet', 'textMessageDetails', 'messageText') ?? at(item, 'snippet', 'displayMessage');
  const channelId = at(item, 'authorDetails', 'channelId');
  if (!channelId || typeof text !== 'string') return null;
  return { platform: 'youtube', userId: String(channelId), displayName: String(at(item, 'authorDetails', 'displayName') ?? ''), text, sentAt: sentAtOf(item) };
}

/**
 * What is known about a failure. `isLasting`: asking again would not help, and would cost quota.
 * `isFinal`: lasting, whichever way chat is read. The rest is there when YouTube refused: `answer` is its answer in short.
 */
interface Trouble { readonly isLasting?: boolean; readonly isFinal?: boolean; readonly status?: number; readonly reason?: string | null; readonly answer?: string }
/** What went wrong, in words for the dashboard. */
class Failure extends Error {
  readonly trouble: Trouble;
  constructor(message: string, trouble: Trouble = {}) { super(message); this.trouble = trouble; }
}
const troubleOf = (error: unknown): Trouble => (error instanceof Failure ? error.trouble : {});
/** The HTTP status for DEADLINE_EXCEEDED. The docs give a pushing connection a deadline of 30 seconds. */
const DEADLINE = 504;
const UNREACHABLE = 'Could not reach YouTube.';
const STREAM_ENDED = 'That YouTube stream has ended. Paste the link of the new one.';
const NO_STREAM = 'no stream link yet';
const BAD_KEY = 'The API key is not valid. Check YOUTUBE_API_KEY in the .env file, then restart.';
// The reasons YouTube gives in an error's body that need their own words.
const REASONS: Readonly<Record<string, readonly [message: string, trouble: Trouble]>> = {
  quotaExceeded: ["YouTube's free daily allowance is used up. It resets at midnight Pacific time.", { isLasting: true, isFinal: true }],
  liveChatEnded: [STREAM_ENDED, { isLasting: true, isFinal: true }],
  rateLimitExceeded: ['YouTube asked for fewer requests.', { isLasting: false }],
};

/**
 * Why a video has no chat to read, in words for the dashboard.
 * @param video a `video` resource with its liveStreamingDetails, or undefined when YouTube knows no such video
 * https://developers.google.com/youtube/v3/docs/videos#liveStreamingDetails
 */
function whyNoChat(video: unknown): string {
  if (!video) return 'YouTube found no video for that link. Check that the stream is not private.';
  if (!at(video, 'liveStreamingDetails')) return 'That video is not a live stream. Paste the link of your live stream.';
  if (at(video, 'liveStreamingDetails', 'actualEndTime')) return STREAM_ENDED;
  return 'That stream is not live yet, or its chat is off. Try again once you are live.';
}

/**
 * @param error the `error` of YouTube's answer. Only its reason is used, and only when it is one plain word:
 *   the message could repeat what was asked, and that holds the key.
 */
function refusal(status: number, error: unknown): Failure {
  const given = textAt(error, 'errors', 0, 'reason');
  const reason = given !== undefined && /^\w{1,40}$/.test(given) ? given : null;
  const answer = `HTTP ${status}${reason ? `, ${reason}` : ''}`;
  const known = reason === null ? undefined : entryOf(REASONS, reason);
  if (known) return new Failure(known[0], { ...known[1], status, reason, answer });
  if (listAt(error, 'details').some((detail) => at(detail, 'reason') === 'API_KEY_INVALID')) return new Failure(BAD_KEY, { isLasting: true, status, reason, answer });
  const hint = status === 403 ? ' (the key is not allowed, or the chat cannot be read)' : '';
  return new Failure(`YouTube API answered HTTP ${status}${hint}.`, { isLasting: status < 500, status, reason, answer });
}

/**
 * The JSON objects in an answer, each as soon as all of it has arrived. Pushed pages come as one JSON array that
 * stays open; an old read is a single object.
 */
async function* objectsIn(body: AsyncIterable<Uint8Array>): AsyncGenerator<unknown> {
  const decoder = new TextDecoder();
  let text = '';
  let depth = 0;
  let isString = false;
  let isEscaped = false;
  for await (const bytes of body) {
    for (const char of decoder.decode(bytes, { stream: true })) {
      if (depth === 0 && char !== '{') continue;
      text += char;
      if (isEscaped) isEscaped = false;
      else if (isString) {
        if (char === '\\') isEscaped = true;
        if (char === '"') isString = false;
      } else if (char === '"') isString = true;
      else if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
      if (depth > 0) continue;
      yield JSON.parse(text);
      text = '';
    }
  }
}

interface Spent { day: string; used: number }
// The day's count, kept in a file so a restart does not forget it. A missing or damaged file counts as nothing used.
function savedQuota(file: string): Spent | null {
  try {
    const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
    const [day, used] = [at(saved, 'day'), at(saved, 'used')];
    return typeof day === 'string' && typeof used === 'number' && Number.isInteger(used) && used >= 0 ? { day, used } : null;
  } catch {
    return null;
  }
}

export interface YouTubeConfig {
  apiKey: string;
  /** The live stream's video id. It can be set and changed later, with setVideo. */
  videoId?: string;
}
/** Replaceable for tests and for the local stand-in. */
export interface YouTubeDeps {
  fetch?: Fetch<StreamedAnswer>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  apiUrl?: string;
  /** Where the day's count of quota units is kept. */
  quotaFile?: string;
  maxOpenMs?: number;
  /** For finding the chat. */
  limitMs?: number;
}
export interface YouTubeAdapter extends ChatAdapter {
  readonly video: string | null;
  setVideo(videoId: string | null): void;
  flush(): Promise<void>;
  quota(): Quota;
}

export function createYouTubeAdapter({ apiKey, videoId }: YouTubeConfig, deps: YouTubeDeps = {}): YouTubeAdapter {
  const fetchFn: Fetch<StreamedAnswer> = deps.fetch ?? globalThis.fetch;
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
  const apiUrl = deps.apiUrl ?? API_URL;
  const maxOpenMs = deps.maxOpenMs ?? MAX_OPEN_MS;
  const limitMs = deps.limitMs ?? REQUEST_MS;
  let onMessage: (message: ChatMessage) => void = () => {};
  let onStatus: (status: ChatStatus) => void = () => {};
  let video = videoId ?? null;
  let starts = 0; // bumping this makes a start that is still waiting for YouTube give up
  let liveChatId: string | null = null;
  let wanted = false;
  let generation = 0; // bumping this stops the running listen loop
  /** Closes the connection that is open now. */
  let connection: AbortController | null = null;
  /** The connection that is open now: when YouTube answered, and whether it has handed over a page. */
  let link: { openedAt: number; hasPage: boolean } | null = null;
  /** When the last old read that was handled started. */
  let lastReadAt = -Infinity;
  /** The kind of failure chat is down with. */
  let down: null | 'passing' | 'lasting' = null;
  /** Why YouTube chat is read the old way, in words for the dashboard. Null while it is pushed. */
  let oldReads: string | null = null;
  let readMs = OPEN_MS;
  let said = '';
  let spent: Spent = (deps.quotaFile && savedQuota(deps.quotaFile)) || { day: quotaDay(now()), used: 0 };

  const today = (): Spent => {
    const day = quotaDay(now());
    if (day !== spent.day) spent = { day, used: 0 };
    return spent;
  };
  // This app's own count: YouTube does not say how much of the allowance is left.
  const spend = (units: number): void => {
    spent = { day: today().day, used: today().used + units };
    // The count is a help, not the game: if the file cannot be written, the count simply restarts with the app.
    if (deps.quotaFile) writeFile(deps.quotaFile, JSON.stringify(spent)).catch(() => {});
  };
  // Connections come and go every few seconds. The dashboard is told only when there is something new to say.
  const say = (status: ChatStatus['status'], detail: string): void => {
    if (said === status + detail) return;
    said = status + detail;
    onStatus({ status, detail });
  };
  const hangUp = (): void => {
    generation++;
    link = null;
    connection?.abort();
  };

  // Never put the request URL or a raw network error in an error: the URL carries the API key.
  async function request(path: string, params: Readonly<Record<string, string>>, units: number, signal?: AbortSignal): Promise<StreamedAnswer> {
    let response: StreamedAnswer;
    try {
      // Not compressed: a pushed message must not wait in a half-filled block.
      response = await fetchFn(`${apiUrl}/${path}?${new URLSearchParams({ ...params, key: apiKey })}`, { ...(signal && { signal }), headers: { 'Accept-Encoding': 'identity' } });
    } catch {
      // Given up on by us: YouTube may have had it, and charged for it.
      if (signal?.aborted) spend(units);
      throw new Failure(UNREACHABLE);
    }
    // Google charges for every request it answers, refused ones too.
    spend(units);
    if (response.ok) return response;
    // The refusal of a pushing connection is an array too.
    const [body] = [await response.json().catch(() => null)].flat();
    throw refusal(response.status, at(body, 'error'));
  }

  /**
   * One pushing connection, from opening it until it ends, or one old read. Every page goes to `take` as it arrives.
   * Throws when YouTube refused or could not be reached. A pushing connection that was opened and then ends has
   * simply ended: the next one carries on from the last page, or finds out what is wrong.
   * @returns whether YouTube ended it, and not a fault or we ourselves
   */
  async function readOnce(chatId: string, isPushed: boolean, pageToken: string | undefined, take: (page: unknown) => void): Promise<boolean> {
    const mine = generation;
    const open = new AbortController();
    const cut = setTimeout(() => open.abort(), maxOpenMs);
    connection = open;
    try {
      const params = { liveChatId: chatId, part: 'snippet,authorDetails', maxResults: String(MAX_RESULTS), ...(pageToken && { pageToken }) };
      const response = await request(isPushed ? PUSHED : READS, params, UNITS_PER_READ, open.signal);
      if (mine !== generation) return false;
      const openedAt = now();
      link = { openedAt, hasPage: false };
      down = null;
      say('connected', oldReads ?? CONNECTED);
      try {
        for await (const page of objectsIn(expected(response.body, 'something to read'))) {
          if (mine !== generation) return false;
          const error = at(page, 'error');
          if (error) throw refusal(Number(at(error, 'code')), error);
          take(page);
          link = { openedAt, hasPage: true };
        }
      } catch (error) {
        const { isFinal, answer, status } = troubleOf(error);
        if (isFinal) throw error;
        if (!isPushed) throw new Failure(UNREACHABLE);
        // Refused after all. An error after a page was handed over, or YouTube's own deadline, is only the end.
        if (answer && !link?.hasPage && status !== DEADLINE) throw error;
        return false;
      }
      return true;
    } finally {
      clearTimeout(cut);
      open.abort();
      if (mine === generation) link = null;
    }
  }

  // Each connection costs 5 quota units of the default 10,000 a day, so chat is only listened to while the game
  // listens: while joining is open, and in rock paper scissors during the vote and the lock.
  async function listen(chatId: string): Promise<void> {
    const mine = ++generation;
    const since = now();
    const seen = new Set<unknown>();
    let pageToken: string | undefined;
    let hasPage = false;
    let isPushed = true;
    // The last match may have been read the old way. Every match tries pushing again.
    if (oldReads) readMs = OPEN_MS;
    oldReads = null;

    const take = (page: unknown): void => {
      hasPage = true;
      for (const item of listAt(page, 'items')) {
        const id = at(item, 'id');
        // The first page is chat history; only messages sent after listening began count, and each one once.
        if (sentAtOf(item) < since || seen.has(id)) continue;
        if (id) seen.add(id);
        const message = parseYouTubeItem(item);
        if (message) onMessage(message);
      }
      pageToken = textAt(page, 'nextPageToken') ?? pageToken;
      if (!isPushed) readMs = Math.max(MIN_POLL_MS, Number(at(page, 'pollingIntervalMillis') ?? DEFAULT_POLL_MS));
      if (at(page, 'offlineAt')) throw new Failure(STREAM_ENDED, { isLasting: true, isFinal: true });
    };
    // Nobody has seen YouTube push to this app yet, so any refusal that is not the end of chat leads back to the reads
    // that are known to be allowed. If those are refused too, they say what is wrong.
    const readTheOldWay = (why: string): void => {
      isPushed = false;
      readMs = DEFAULT_POLL_MS;
      oldReads = `YouTube would not push chat (${why}), so it is read every few seconds in this match or round, which uses more of the allowance. The next one tries again.`;
    };

    while (mine === generation) {
      const startedAt = now();
      const wasPushed = isPushed;
      try {
        const isWhole = await readOnce(chatId, isPushed, pageToken, take);
        if (mine !== generation) return;
        if (!isPushed) lastReadAt = startedAt;
        else if (!hasPage) readTheOldWay('it sent nothing');
        else if (isWhole) readMs = Math.max(MIN_GAP_MS, Math.round((now() - startedAt) / 1_000) * 1_000);
      } catch (error) {
        if (mine !== generation) return;
        const { reason, answer, isFinal, isLasting } = troubleOf(error);
        if (reason === 'pageTokenInvalid' && pageToken) pageToken = undefined;
        else if (isPushed && answer && !isFinal) readTheOldWay(answer);
        else {
          down = isLasting ? 'lasting' : 'passing';
          say('error', isLasting ? messageOf(error) : `${messageOf(error)} Trying again.`);
          if (isLasting) return hangUp();
        }
      }
      const wait = wasPushed ? Math.min(MIN_GAP_MS, MIN_GAP_MS - (now() - startedAt)) : readMs;
      if (wait > 0) await sleep(wait);
    }
  }

  return {
    platform: 'youtube',
    /** The video id of the stream whose chat is read, or null. */
    get video() { return video; },
    /** Another stream, or none. It counts from the next start(), which may come while the old one is being read. */
    setVideo(id) { video = id; },
    /** Finds the stream's chat. Called again, it lets go of the old stream and starts afresh, as after a new link. */
    async start(messageHandler, statusHandler) {
      const mine = ++starts;
      onMessage = messageHandler;
      onStatus = statusHandler;
      hangUp();
      liveChatId = null;
      down = null;
      oldReads = null;
      said = '';
      if (!video) return say('off', NO_STREAM);
      onStatus({ status: 'connecting' });
      try {
        const response = await request('videos', { part: 'liveStreamingDetails', id: video }, UNITS_TO_FIND_CHAT, AbortSignal.timeout(limitMs));
        const answer = await response.json().catch(() => { throw new Failure(UNREACHABLE); });
        const found = at(answer, 'items', 0);
        if (mine !== starts) return;
        liveChatId = textAt(found, 'liveStreamingDetails', 'activeLiveChatId') ?? null;
        if (!liveChatId) throw new Error(whyNoChat(found));
      } catch (error) {
        if (mine === starts) say('error', messageOf(error));
        return;
      }
      say('connected', CONNECTED);
      if (wanted) void listen(liveChatId);
    },
    stop() {
      starts++;
      wanted = false;
      hangUp();
    },
    setListening(listening) {
      if (listening === wanted) return;
      wanted = listening;
      if (!listening) {
        hangUp();
        // A failure that may pass must not keep YouTube chat out of the next match: between matches nothing is
        // read, so "connected" only ever means the chat was found and will be read. A lasting failure stays.
        if (down !== 'passing') return;
        down = null;
        return say('connected', 'the last read failed; chat is read again when the next match opens');
      }
      // After a lasting failure chat is not read again until a link is given: asking would be charged and answered the same.
      if (liveChatId && down !== 'lasting') return listen(liveChatId);
    },
    /**
     * The wait after the lock: comes back when messages typed up to now and delivered late have had the time to reach
     * the game. At once when chat is not being read. That time is LAST_WAIT_SECONDS with a connection open. If the
     * connection ends meanwhile, the next one must also have handed over its first page, or have had the time to and
     * had nothing. With the old reads it is one more read that started after this call.
     */
    async flush() {
      if (!wanted || !liveChatId) return;
      const asked = now();
      const mine = generation;
      const isIn = () => {
        if (mine !== generation || down) return true;
        if (oldReads) return lastReadAt > asked;
        const time = now();
        return time - asked >= LAST_WAIT_MS && link !== null && (link.hasPage || time - link.openedAt >= FIRST_PAGE_MS);
      };
      while (!isIn()) await sleep(STEP_MS);
    },
    /**
     * What this app has used of today's quota, how long a connection lasts (or the wait between old reads), and why
     * chat is read the old way, if it is.
     */
    quota() {
      return { used: today().used, readMs, oldReads };
    },
  };
}

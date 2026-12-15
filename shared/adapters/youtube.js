/** @import { ChatAdapter, ChatMessage } from './simulator.js' */
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';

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
 * @param {number} joinSeconds
 * @param {number} cycleSeconds
 * @param {number} [readMs] how long one connection lasts
 * @returns {number}
 */
export function quotaHours(joinSeconds, cycleSeconds, readMs = OPEN_MS) {
  const unitsPerHour = UNITS_PER_READ * (3_600_000 / readMs) * (joinSeconds / cycleSeconds);
  return DAILY_QUOTA_UNITS / unitsPerHour;
}

/**
 * The quota units it costs to listen to chat for this long: one connection at once, then one every readMs.
 * @param {number} seconds
 * @param {number} [readMs] how long one connection lasts, or the wait between old reads
 * @returns {number}
 */
export function unitsFor(seconds, readMs = OPEN_MS) {
  return UNITS_PER_READ * Math.ceil((seconds * 1000) / readMs);
}

/**
 * The day YouTube's quota belongs to: the date in California, where the quota resets at midnight.
 * @param {number} now epoch milliseconds
 * @returns {string} YYYY-MM-DD
 */
export function quotaDay(now) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: QUOTA_ZONE }).format(now);
}

/**
 * Turn one LiveChatMessage resource into a chat message, or null if it is not a text message.
 * `sentAt` is the time YouTube says the message was sent: it can be delivered well after that.
 * @param {any} item
 * @returns {(ChatMessage & {sentAt: number}) | null}
 */
export function parseYouTubeItem(item) {
  if (item?.snippet?.type !== 'textMessageEvent') return null;
  const text = item.snippet.textMessageDetails?.messageText ?? item.snippet.displayMessage;
  const author = item.authorDetails;
  if (!author?.channelId || typeof text !== 'string') return null;
  return { platform: 'youtube', userId: String(author.channelId), displayName: String(author.displayName ?? ''), text, sentAt: Date.parse(item.snippet.publishedAt) };
}

/**
 * What went wrong, in words for the dashboard. `isLasting`: asking again would not help, and would cost quota.
 * `isFinal`: lasting, whichever way chat is read.
 */
const failure = (message, flags = {}) => Object.assign(new Error(message), flags);
/** The HTTP status for DEADLINE_EXCEEDED. The docs give a pushing connection a deadline of 30 seconds. */
const DEADLINE = 504;
const UNREACHABLE = 'Could not reach YouTube.';
const STREAM_ENDED = 'That YouTube stream has ended. Paste the link of the new one.';
const NO_STREAM = 'no stream link yet';
const BAD_KEY = 'The API key is not valid. Check YOUTUBE_API_KEY in the .env file, then restart.';
// The reasons YouTube gives in an error's body that need their own words.
const REASONS = {
  quotaExceeded: ["YouTube's free daily allowance is used up. It resets at midnight Pacific time.", { isLasting: true, isFinal: true }],
  liveChatEnded: [STREAM_ENDED, { isLasting: true, isFinal: true }],
  rateLimitExceeded: ['YouTube asked for fewer requests.', { isLasting: false }],
};

/**
 * Why a video has no chat to read, in words for the dashboard.
 * @param {any} video a `video` resource with its liveStreamingDetails, or undefined when YouTube knows no such video
 * https://developers.google.com/youtube/v3/docs/videos#liveStreamingDetails
 */
function whyNoChat(video) {
  if (!video) return 'YouTube found no video for that link. Check that the stream is not private.';
  if (!video.liveStreamingDetails) return 'That video is not a live stream. Paste the link of your live stream.';
  if (video.liveStreamingDetails.actualEndTime) return STREAM_ENDED;
  return 'That stream is not live yet, or its chat is off. Try again once you are live.';
}

/**
 * @param {number} status
 * @param {any} error the `error` of YouTube's answer. Only its reason is used, and only when it is one plain word:
 *   the message could repeat what was asked, and that holds the key.
 */
function refusal(status, error) {
  const given = error?.errors?.[0]?.reason;
  const reason = /^\w{1,40}$/.test(given) ? given : null;
  const answer = `HTTP ${status}${reason ? `, ${reason}` : ''}`;
  if (Object.hasOwn(REASONS, reason)) return failure(REASONS[reason][0], { ...REASONS[reason][1], status, reason, answer });
  if (error?.details?.some?.((detail) => detail?.reason === 'API_KEY_INVALID')) return failure(BAD_KEY, { isLasting: true, status, reason, answer });
  const hint = status === 403 ? ' (the key is not allowed, or the chat cannot be read)' : '';
  return failure(`YouTube API answered HTTP ${status}${hint}.`, { isLasting: status < 500, status, reason, answer });
}

/**
 * The JSON objects in an answer, each as soon as all of it has arrived. Pushed pages come as one JSON array that
 * stays open; an old read is a single object.
 * @param {AsyncIterable<Uint8Array>} body
 */
async function* objectsIn(body) {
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

// The day's count, kept in a file so a restart does not forget it. A missing or damaged file counts as nothing used.
function savedQuota(file) {
  try {
    const { day, used } = JSON.parse(readFileSync(file, 'utf8'));
    return typeof day === 'string' && Number.isInteger(used) && used >= 0 ? { day, used } : null;
  } catch {
    return null;
  }
}

/**
 * @param {{apiKey: string, videoId?: string}} config videoId is the live stream's video id. It can be set and changed later, with setVideo.
 * @param {{fetch?: typeof fetch, now?: () => number, sleep?: (ms: number) => Promise<void>, apiUrl?: string, quotaFile?: string, maxOpenMs?: number}} [deps]
 *   replaceable for tests and for the local stand-in. quotaFile is where the day's count of quota units is kept.
 * @returns {ChatAdapter & {video: string | null, setVideo: (videoId: string | null) => void, flush: () => Promise<void>, quota: () => {used: number, readMs: number, oldReads: string | null}}}
 */
export function createYouTubeAdapter({ apiKey, videoId = null }, deps = {}) {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const apiUrl = deps.apiUrl ?? API_URL;
  const maxOpenMs = deps.maxOpenMs ?? MAX_OPEN_MS;
  let onMessage = () => {};
  let onStatus = () => {};
  let video = videoId;
  let starts = 0; // bumping this makes a start that is still waiting for YouTube give up
  let liveChatId = null;
  let wanted = false;
  let generation = 0; // bumping this stops the running listen loop
  /** @type {AbortController | null} closes the connection that is open now */
  let connection = null;
  /** @type {{openedAt: number, hasPage: boolean} | null} the connection that is open now: when YouTube answered, and whether it has handed over a page */
  let link = null;
  /** When the last old read that was handled started. */
  let lastReadAt = -Infinity;
  /** @type {null | 'passing' | 'lasting'} the kind of failure chat is down with */
  let down = null;
  /** @type {string | null} why YouTube chat is read the old way, in words for the dashboard. Null while it is pushed. */
  let oldReads = null;
  let readMs = OPEN_MS;
  let said = '';
  let spent = (deps.quotaFile && savedQuota(deps.quotaFile)) || { day: quotaDay(now()), used: 0 };

  const today = () => {
    const day = quotaDay(now());
    if (day !== spent.day) spent = { day, used: 0 };
    return spent;
  };
  // This app's own count: YouTube does not say how much of the allowance is left.
  const spend = (units) => {
    spent = { day: today().day, used: today().used + units };
    // The count is a help, not the game: if the file cannot be written, the count simply restarts with the app.
    if (deps.quotaFile) writeFile(deps.quotaFile, JSON.stringify(spent)).catch(() => {});
  };
  // Connections come and go every few seconds. The dashboard is told only when there is something new to say.
  const say = (status, detail) => {
    if (said === status + detail) return;
    said = status + detail;
    onStatus({ status, detail });
  };
  const hangUp = () => {
    generation++;
    link = null;
    connection?.abort();
  };

  // Never put the request URL or a raw network error in an error: the URL carries the API key.
  async function request(path, params, units, signal) {
    let response;
    try {
      // Not compressed: a pushed message must not wait in a half-filled block.
      response = await fetchFn(`${apiUrl}/${path}?${new URLSearchParams({ ...params, key: apiKey })}`, { signal, headers: { 'Accept-Encoding': 'identity' } });
    } catch {
      // Given up on by us: YouTube may have had it, and charged for it.
      if (signal?.aborted) spend(units);
      throw failure(UNREACHABLE);
    }
    // Google charges for every request it answers, refused ones too.
    spend(units);
    if (response.ok) return response;
    // The refusal of a pushing connection is an array too.
    const [body] = [await response.json().catch(() => null)].flat();
    throw refusal(response.status, body?.error);
  }

  /**
   * One pushing connection, from opening it until it ends, or one old read. Every page goes to `take` as it arrives.
   * Throws when YouTube refused or could not be reached. A pushing connection that was opened and then ends has
   * simply ended: the next one carries on from the last page, or finds out what is wrong.
   * @returns {Promise<boolean>} whether YouTube ended it, and not a fault or we ourselves
   */
  async function readOnce(isPushed, pageToken, take) {
    const mine = generation;
    const open = new AbortController();
    const cut = setTimeout(() => open.abort(), maxOpenMs);
    connection = open;
    try {
      const params = { liveChatId, part: 'snippet,authorDetails', maxResults: MAX_RESULTS, ...(pageToken && { pageToken }) };
      const response = await request(isPushed ? PUSHED : READS, params, UNITS_PER_READ, open.signal);
      if (mine !== generation) return false;
      link = { openedAt: now(), hasPage: false };
      down = null;
      say('connected', oldReads ?? CONNECTED);
      try {
        for await (const page of objectsIn(response.body)) {
          if (mine !== generation) return false;
          if (page.error) throw refusal(page.error.code, page.error);
          take(page);
          link = { ...link, hasPage: true };
        }
      } catch (error) {
        if (error.isFinal) throw error;
        if (!isPushed) throw failure(UNREACHABLE);
        // Refused after all. An error after a page was handed over, or YouTube's own deadline, is only the end.
        if (error.answer && !link.hasPage && error.status !== DEADLINE) throw error;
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
  async function listen() {
    const mine = ++generation;
    const since = now();
    const seen = new Set();
    let pageToken;
    let hasPage = false;
    let isPushed = true;
    // The last match may have been read the old way. Every match tries pushing again.
    if (oldReads) readMs = OPEN_MS;
    oldReads = null;

    const take = (page) => {
      hasPage = true;
      for (const item of page.items ?? []) {
        // The first page is chat history; only messages sent after listening began count, and each one once.
        if (Date.parse(item?.snippet?.publishedAt) < since || seen.has(item?.id)) continue;
        if (item?.id) seen.add(item.id);
        const message = parseYouTubeItem(item);
        if (message) onMessage(message);
      }
      pageToken = page.nextPageToken ?? pageToken;
      if (!isPushed) readMs = Math.max(MIN_POLL_MS, page.pollingIntervalMillis ?? DEFAULT_POLL_MS);
      if (page.offlineAt) throw failure(STREAM_ENDED, { isLasting: true, isFinal: true });
    };
    // Nobody has seen YouTube push to this app yet, so any refusal that is not the end of chat leads back to the reads
    // that are known to be allowed. If those are refused too, they say what is wrong.
    const readTheOldWay = (why) => {
      isPushed = false;
      readMs = DEFAULT_POLL_MS;
      oldReads = `YouTube would not push chat (${why}), so it is read every few seconds in this match or round, which uses more of the allowance. The next one tries again.`;
    };

    while (mine === generation) {
      const startedAt = now();
      const wasPushed = isPushed;
      try {
        const isWhole = await readOnce(isPushed, pageToken, take);
        if (mine !== generation) return;
        if (!isPushed) lastReadAt = startedAt;
        else if (!hasPage) readTheOldWay('it sent nothing');
        else if (isWhole) readMs = Math.max(MIN_GAP_MS, Math.round((now() - startedAt) / 1_000) * 1_000);
      } catch (error) {
        if (mine !== generation) return;
        if (error.reason === 'pageTokenInvalid' && pageToken) pageToken = undefined;
        else if (isPushed && error.answer && !error.isFinal) readTheOldWay(error.answer);
        else {
          down = error.isLasting ? 'lasting' : 'passing';
          say('error', error.isLasting ? error.message : `${error.message} Trying again.`);
          if (error.isLasting) return hangUp();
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
        const response = await request('videos', { part: 'liveStreamingDetails', id: video }, UNITS_TO_FIND_CHAT);
        const found = (await response.json()).items?.[0];
        if (mine !== starts) return;
        liveChatId = found?.liveStreamingDetails?.activeLiveChatId ?? null;
        if (!liveChatId) throw new Error(whyNoChat(found));
      } catch (error) {
        if (mine === starts) say('error', error.message);
        return;
      }
      say('connected', CONNECTED);
      if (wanted) listen();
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
      if (liveChatId && down !== 'lasting') return listen();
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
        const at = now();
        return at - asked >= LAST_WAIT_MS && link !== null && (link.hasPage || at - link.openedAt >= FIRST_PAGE_MS);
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

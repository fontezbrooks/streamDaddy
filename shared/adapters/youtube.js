/** @import { ChatAdapter, ChatMessage } from './simulator.js' */
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';

// YouTube Data API v3: public live chats can be read with an API key.
// https://developers.google.com/youtube/v3/live/docs/liveChatMessages/list
const API_URL = 'https://youtube.googleapis.com/youtube/v3';
const DEFAULT_POLL_MS = 5_000;
const MIN_POLL_MS = 1_000;
// Google's price list, read on 15 December 2026: https://developers.google.com/youtube/v3/determine_quota_cost
/** The free allowance of a Google project, per day. It resets at midnight Pacific time. */
export const DAILY_QUOTA_UNITS = 10_000;
/** liveChatMessages.list */
export const UNITS_PER_READ = 5;
/** videos.list, once at start-up, to find the live chat. */
const UNITS_TO_FIND_CHAT = 1;
// The biggest page YouTube allows, at no extra cost, so what was typed between two reads always fits in one.
const MAX_RESULTS = 2_000;
const QUOTA_ZONE = 'America/Los_Angeles';
const CONNECTED = 'reads chat while joining or a vote is open';

/**
 * How many hours the free daily quota lasts when joining is open for
 * joinSeconds out of every cycleSeconds. Assumes YouTube asks for the usual
 * 5 seconds between reads; it can ask for more or less.
 * @param {number} joinSeconds
 * @param {number} cycleSeconds
 * @returns {number}
 */
export function quotaHours(joinSeconds, cycleSeconds) {
  const unitsPerHour = UNITS_PER_READ * (3_600_000 / DEFAULT_POLL_MS) * (joinSeconds / cycleSeconds);
  return DAILY_QUOTA_UNITS / unitsPerHour;
}

/**
 * The quota units it costs to listen to chat for this long: one read at once, then one every pollMs.
 * @param {number} seconds
 * @param {number} [pollMs] the wait between reads; YouTube says what it wants with every read
 * @returns {number}
 */
export function unitsFor(seconds, pollMs = DEFAULT_POLL_MS) {
  return UNITS_PER_READ * Math.ceil((seconds * 1000) / pollMs);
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
 * `sentAt` is the time YouTube says the message was sent: a read can deliver it seconds later.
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

/** What went wrong, in words for the dashboard. `isLasting`: asking again would not help, and would cost quota. */
const failure = (message, isLasting) => Object.assign(new Error(message), { isLasting });
// The reasons YouTube gives in an error's body that need their own words.
const REASONS = {
  quotaExceeded: () => failure("YouTube's free daily allowance is used up. It resets at midnight Pacific time.", true),
  liveChatEnded: () => failure('The YouTube stream has ended.', true),
  rateLimitExceeded: () => failure('YouTube asked for fewer requests.', false),
};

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
 * @param {{apiKey: string, videoId: string}} config videoId is the live stream's video id
 * @param {{fetch?: typeof fetch, now?: () => number, sleep?: (ms: number) => Promise<void>, apiUrl?: string, quotaFile?: string}} [deps]
 *   replaceable for tests and for the local stand-in. quotaFile is where the day's count of quota units is kept.
 * @returns {ChatAdapter & {flush: () => Promise<void>, quota: () => {used: number, pollMs: number}}}
 */
export function createYouTubeAdapter({ apiKey, videoId }, deps = {}) {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const apiUrl = deps.apiUrl ?? API_URL;
  let onMessage = () => {};
  let onStatus = () => {};
  let liveChatId = null;
  let wanted = false;
  let generation = 0; // bumping this stops the running poll loop
  /** @type {null | 'passing' | 'lasting'} the kind of failure chat is down with */
  let down = null;
  let pollMs = DEFAULT_POLL_MS;
  /** @type {(() => void)[]} callers of flush(), waiting for the next read */
  let waiting = [];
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
  const release = () => {
    for (const done of waiting) done();
    waiting = [];
  };

  // Never put the request URL or a raw network error in an error: the URL carries the API key.
  async function get(path, params, units) {
    let response;
    try {
      response = await fetchFn(`${apiUrl}/${path}?${new URLSearchParams({ ...params, key: apiKey })}`);
    } catch {
      throw failure('Could not reach YouTube.', false);
    }
    // Google charges for every request it answers, refused ones too.
    spend(units);
    if (response.ok) return response.json();
    const reason = (await response.json().catch(() => null))?.error?.errors?.[0]?.reason;
    if (Object.hasOwn(REASONS, reason)) throw REASONS[reason]();
    const hint = response.status === 403 ? ' (the key is not allowed, or the chat cannot be read)' : '';
    throw failure(`YouTube API answered HTTP ${response.status}${hint}.`, response.status < 500);
  }

  // Each read costs 5 quota units of the default 10,000 a day, so chat is only read while the game
  // listens: while joining is open, and in rock paper scissors during the vote and the lock.
  async function poll() {
    const mine = ++generation;
    const since = now();
    let pageToken;
    while (mine === generation) {
      // Whoever asked for one more read before this one started is answered by it.
      const asked = waiting;
      waiting = [];
      const done = () => { for (const answer of asked) answer(); };
      try {
        const page = await get('liveChat/messages', { liveChatId, part: 'snippet,authorDetails', maxResults: MAX_RESULTS, ...(pageToken && { pageToken }) }, UNITS_PER_READ);
        for (const item of page.items ?? []) {
          // The first page is chat history; only messages sent after listening began count.
          if (Date.parse(item?.snippet?.publishedAt) < since) continue;
          const message = parseYouTubeItem(item);
          if (message) onMessage(message);
        }
        if (page.offlineAt) throw REASONS.liveChatEnded();
        pageToken = page.nextPageToken ?? pageToken;
        pollMs = Math.max(MIN_POLL_MS, page.pollingIntervalMillis ?? DEFAULT_POLL_MS);
        if (down && mine === generation) onStatus({ status: 'connected', detail: CONNECTED });
        down = null;
      } catch (error) {
        if (mine !== generation) return;
        down = error.isLasting ? 'lasting' : 'passing';
        onStatus({ status: 'error', detail: error.isLasting ? error.message : `${error.message} Trying again.` });
        if (error.isLasting) {
          generation++;
          return release();
        }
      } finally {
        done();
      }
      if (mine === generation) await sleep(pollMs);
    }
  }

  return {
    platform: 'youtube',
    async start(messageHandler, statusHandler) {
      onMessage = messageHandler;
      onStatus = statusHandler;
      onStatus({ status: 'connecting' });
      try {
        const videos = await get('videos', { part: 'liveStreamingDetails', id: videoId }, UNITS_TO_FIND_CHAT);
        liveChatId = videos.items?.[0]?.liveStreamingDetails?.activeLiveChatId ?? null;
        if (!liveChatId) throw new Error('That video has no active live chat. Is the stream live?');
      } catch (error) {
        return onStatus({ status: 'error', detail: error.message });
      }
      onStatus({ status: 'connected', detail: CONNECTED });
      if (wanted) poll();
    },
    stop() {
      wanted = false;
      generation++;
      release();
    },
    setListening(listening) {
      if (listening === wanted) return;
      wanted = listening;
      if (!listening) {
        generation++;
        // A failure that may pass must not keep YouTube chat out of the next match: between matches nothing is
        // read, so "connected" only ever means the chat was found and will be read. A lasting failure stays.
        if (down === 'passing') {
          down = null;
          onStatus({ status: 'connected', detail: 'the last read failed; chat is read again when the next match opens' });
        }
        return release();
      }
      // After a lasting failure chat is not read again until a restart: asking would be charged and answered the same.
      if (liveChatId && down !== 'lasting') return poll();
    },
    /**
     * One more read: comes back when a read that started after this call has been handled, so messages
     * typed up to now and delivered late have reached the game. At once when chat is not being read.
     */
    flush() {
      if (!wanted || !liveChatId || down) return Promise.resolve();
      return new Promise((resolve) => { waiting = [...waiting, resolve]; });
    },
    /** What this app has used of today's quota, and the wait between reads YouTube last asked for. */
    quota() {
      return { used: today().used, pollMs };
    },
  };
}

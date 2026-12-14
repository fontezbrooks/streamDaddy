/** @import { ChatAdapter, ChatMessage } from './simulator.js' */

// YouTube Data API v3: public live chats can be read with an API key.
// https://developers.google.com/youtube/v3/live/docs/liveChatMessages/list
const API_URL = 'https://youtube.googleapis.com/youtube/v3';
const DEFAULT_POLL_MS = 5_000;
const MIN_POLL_MS = 1_000;
const DAILY_QUOTA_UNITS = 10_000;
const UNITS_PER_READ = 5;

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
 * Turn one LiveChatMessage resource into a chat message, or null if it is not a text message.
 * @param {any} item
 * @returns {ChatMessage | null}
 */
export function parseYouTubeItem(item) {
  if (item?.snippet?.type !== 'textMessageEvent') return null;
  const text = item.snippet.textMessageDetails?.messageText ?? item.snippet.displayMessage;
  const author = item.authorDetails;
  if (!author?.channelId || typeof text !== 'string') return null;
  return { platform: 'youtube', userId: String(author.channelId), displayName: String(author.displayName ?? ''), text };
}

/**
 * @param {{apiKey: string, videoId: string}} config videoId is the live stream's video id
 * @param {{fetch?: typeof fetch, now?: () => number, sleep?: (ms: number) => Promise<void>}} [deps] replaceable for tests
 * @returns {ChatAdapter}
 */
export function createYouTubeAdapter({ apiKey, videoId }, deps = {}) {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let onMessage = () => {};
  let onStatus = () => {};
  let liveChatId = null;
  let wanted = false;
  let generation = 0; // bumping this stops the running poll loop

  // Never put the request URL in an error: it carries the API key.
  async function get(path, params) {
    const response = await fetchFn(`${API_URL}/${path}?${new URLSearchParams({ ...params, key: apiKey })}`);
    if (!response.ok) throw new Error(`YouTube API answered HTTP ${response.status}${response.status === 403 ? ' (quota used up, or the key is not allowed)' : ''}.`);
    return response.json();
  }

  // Each poll costs 5 quota units of the default 10,000 a day, so only poll
  // while joining is open, the only time chat commands count.
  async function poll() {
    const mine = ++generation;
    const since = now();
    let pageToken;
    try {
      while (mine === generation) {
        const page = await get('liveChat/messages', { liveChatId, part: 'snippet,authorDetails', ...(pageToken && { pageToken }) });
        for (const item of page.items ?? []) {
          // The first page is chat history; only messages sent after joining opened count.
          if (Date.parse(item?.snippet?.publishedAt) < since) continue;
          const message = parseYouTubeItem(item);
          if (message) onMessage(message);
        }
        if (page.offlineAt) throw new Error('The YouTube stream is offline.');
        pageToken = page.nextPageToken;
        if (mine !== generation) break;
        await sleep(Math.max(MIN_POLL_MS, page.pollingIntervalMillis ?? DEFAULT_POLL_MS));
      }
    } catch (error) {
      if (mine === generation) generation++;
      onStatus({ status: 'error', detail: error.message });
    }
  }

  return {
    platform: 'youtube',
    async start(messageHandler, statusHandler) {
      onMessage = messageHandler;
      onStatus = statusHandler;
      onStatus({ status: 'connecting' });
      try {
        const videos = await get('videos', { part: 'liveStreamingDetails', id: videoId });
        liveChatId = videos.items?.[0]?.liveStreamingDetails?.activeLiveChatId ?? null;
        if (!liveChatId) throw new Error('That video has no active live chat. Is the stream live?');
      } catch (error) {
        return onStatus({ status: 'error', detail: error.message });
      }
      onStatus({ status: 'connected', detail: 'reads chat while joining is open' });
      if (wanted) poll();
    },
    stop() {
      wanted = false;
      generation++;
    },
    setListening(listening) {
      if (listening === wanted) return;
      wanted = listening;
      if (!listening) { generation++; return; }
      if (liveChatId) return poll();
    },
  };
}

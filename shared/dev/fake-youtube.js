// A local stand-in for the three YouTube Data API calls the game makes, for tests and for trying
// YouTube chat with no API key and no live stream. It follows the request and response shapes in
// Google's docs (videos.list, liveChatMessages.streamList, liveChatMessages.list and the API's error
// body). It never checks the key.
//
// How a pushed answer looks on the wire is not in the docs. Google's server sends a JSON array, one
// element at a time: the real address was asked once, without a key, and its refusal was one too.
//
//   npm run fake-youtube     starts the game wired to this fake
import http from 'node:http';

const LIVE_CHAT_ID = 'FAKECHAT';
/**
 * What the stand-in can be told to do. Changing it also does to the open connections what YouTube would.
 * `network` drops connections with no answer. `stalled` keeps them and says nothing more, like a cable pulled out.
 * `refused` and `silent` are about pushing only: the old reads still work.
 */
const MODES = ['ok', 'quota', 'ended', 'offline', 'network', 'down', 'stalled', 'refused', 'silent'];
const ERRORS = {
  quota: [403, 'quotaExceeded', 'The request cannot be completed because you have exceeded your quota.'],
  ended: [403, 'liveChatEnded', 'The specified live chat is no longer live.'],
  down: [503, 'backendError', 'Backend Error'],
};
/** In these modes the stream is over. Asking for the video is still answered. */
const HAS_ENDED = ['ended', 'offline'];
const REFUSED = [403, 'forbidden', 'Streaming requests are not supported in the target environment.'];
const BAD_TOKEN = [400, 'pageTokenInvalid', 'The page token is not valid.'];
/** A request with no page token gets only this many of the newest messages. */
const HISTORY = 75;
const errorBody = ([code, reason, message]) => ({ error: { code, message, errors: [{ domain: 'youtube.liveChat', reason, message }] } });

/**
 * @param {{openMs?: number, pollingIntervalMillis?: number}} [options] how long a pushing connection stays open before
 *   the stand-in closes it, and the wait it asks for between old-style reads
 */
export async function startFakeYouTube({ openMs = 10_000, pollingIntervalMillis = 1_000 } = {}) {
  /** @type {object[]} every chat message so far, as LiveChatMessage resources */
  const messages = [];
  /** @type {Set<{res: http.ServerResponse, next: number, isEmpty: boolean}>} the open pushing connections. `next` is the first message not sent yet. */
  const streams = new Set();
  let mode = 'ok';

  // A page is every message after the page token. With no token it is the chat's recent history.
  const firstOf = (pageToken) => (pageToken === undefined ? Math.max(0, messages.length - HISTORY) : Number(pageToken));
  const pageFrom = (first) => ({
    kind: 'youtube#liveChatMessageListResponse', nextPageToken: String(messages.length), items: messages.slice(first),
    ...(mode === 'offline' && { offlineAt: new Date().toISOString() }),
  });
  const write = (stream, body) => {
    stream.res.write(`${stream.isEmpty ? '[' : ',\r\n'}${JSON.stringify(body, null, 2)}`);
    stream.isEmpty = false;
  };
  const push = (stream) => {
    if (mode === 'stalled' || mode === 'silent') return;
    write(stream, pageFrom(stream.next));
    stream.next = messages.length;
  };
  const close = (stream) => {
    if (mode === 'stalled') return;
    stream.res.end(stream.isEmpty ? '[]' : ']');
    streams.delete(stream);
  };
  const openStream = (res, pageToken) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.flushHeaders();
    const stream = { res, next: firstOf(pageToken), isEmpty: true };
    streams.add(stream);
    const timer = setTimeout(close, openMs, stream);
    res.on('close', () => { clearTimeout(timer); streams.delete(stream); });
    if (fake.openingError) {
      write(stream, errorBody(fake.openingError));
      fake.openingError = null;
      return close(stream);
    }
    // The docs promise recent history on connecting. They do not promise an empty page to one who is up to date.
    if (pageToken === undefined || stream.next < messages.length || mode === 'offline') push(stream);
  };

  const fake = {
    get mode() { return mode; },
    set mode(wanted) {
      mode = wanted;
      for (const stream of streams) {
        if (mode === 'network') stream.res.destroy();
        else if (mode === 'offline') { push(stream); close(stream); }
        else if (mode === 'refused' || ERRORS[mode]) close(stream);
      }
    },
    /** What videos.list knows of a video: a `video` resource, or null for none. Every other video id is a live stream with a chat. */
    videos: new Map(),
    /** Every request, in order: { path, params }. */
    requests: [],
    /** The chat reads among them: connections opened, and old-style reads. */
    get reads() { return fake.requests.filter((request) => request.path.includes('/liveChat/messages')); },
    /** How many pushing connections are open now. */
    get open() { return streams.size; },
    /**
     * A viewer types in chat. `sentAt` is the time YouTube says it was sent, which can be well before
     * it is handed over.
     */
    say(name, text, sentAt = Date.now()) {
      messages.push({
        kind: 'youtube#liveChatMessage', id: `fake-${messages.length}`,
        snippet: { type: 'textMessageEvent', liveChatId: LIVE_CHAT_ID, publishedAt: new Date(sentAt).toISOString(), hasDisplayContent: true, displayMessage: text, textMessageDetails: { messageText: text } },
        authorDetails: { channelId: `UC-fake-${name.toLowerCase()}`, displayName: name },
      });
      for (const stream of streams) push(stream);
    },
    /** Closes the open connections the way YouTube does after about 10 seconds. With an error, that is the last thing sent. */
    hangUp(error) {
      for (const stream of streams) {
        if (error) write(stream, errorBody(error));
        close(stream);
      }
    },
    /** Set this to refuse the next page token as not valid. */
    isForgetful: false,
    /** @type {[number, string, string] | null} set this to make the next pushing connection open, send this error and close. */
    openingError: null,
  };

  const routes = {
    '/youtube/v3/videos': ({ id }) => {
      // Google's docs: the chat id is gone once the stream has ended, and the end time is there.
      const live = { liveStreamingDetails: HAS_ENDED.includes(mode) ? { actualEndTime: new Date().toISOString() } : { activeLiveChatId: LIVE_CHAT_ID } };
      const video = fake.videos.has(id) ? fake.videos.get(id) : live;
      return [200, { items: video ? [video] : [] }];
    },
    '/youtube/v3/liveChat/messages': ({ pageToken }) => [200, { ...pageFrom(firstOf(pageToken)), pollingIntervalMillis }],
    // Buttons for a person trying the fake by hand.
    '/fake/chat': ({ name = 'Viewer1', text = '!join' }) => { fake.say(name, text); return [200, { done: `${name} typed ${text}` }]; },
    '/fake/mode': ({ set }) => {
      if (!MODES.includes(set)) return [400, { error: `set must be one of: ${MODES.join(', ')}` }];
      fake.mode = set;
      return [200, { done: `mode is ${set}` }];
    },
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://fake');
    const params = Object.fromEntries(url.searchParams);
    const isApi = url.pathname.startsWith('/youtube/');
    const isStream = url.pathname === '/youtube/v3/liveChat/messages/stream';
    if (isApi) fake.requests.push({ path: url.pathname, params });
    if (isApi && mode === 'network') return req.socket.destroy();
    if (isApi && mode === 'stalled') return;
    const isBadToken = fake.isForgetful && params.pageToken !== undefined;
    if (isBadToken) fake.isForgetful = false;
    const isVideo = url.pathname === '/youtube/v3/videos';
    const failure = isApi && ((isVideo && HAS_ENDED.includes(mode) ? null : ERRORS[mode]) ?? (isStream && mode === 'refused' ? REFUSED : isBadToken ? BAD_TOKEN : null));
    if (isStream && !failure) return openStream(res, params.pageToken);
    const route = routes[url.pathname];
    const [status, body] = failure ? [failure[0], errorBody(failure)] : route ? route(params) : [404, errorBody([404, 'notFound', 'not found'])];
    res.writeHead(status, { 'Content-Type': 'application/json' });
    // A refused push is an array too.
    res.end(JSON.stringify(isStream ? [body] : body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  fake.url = `http://127.0.0.1:${server.address().port}`;
  /** Give this to the adapter as `apiUrl`. */
  fake.apiUrl = `${fake.url}/youtube/v3`;
  fake.close = () => { server.close(); server.closeAllConnections(); };
  return fake;
}

/**
 * For tests that need a typed message to have reached the game before they go on. Call it before the adapter is started.
 * @returns {(name: string, text: string, sentAt?: number) => Promise<void>} types like `fake.say`, and comes back when
 *   the adapter has handed the message over. It must be one the adapter hands over: typed while it listens.
 */
export function typingInto(fake, adapter) {
  let heard = 0;
  let wake = () => {};
  const { start } = adapter;
  adapter.start = (onMessage, onStatus) => start((message) => { onMessage(message); heard += 1; wake(); }, onStatus);
  return async (name, text, sentAt) => {
    const before = heard;
    const arrived = new Promise((resolve) => { wake = resolve; });
    fake.say(name, text, sentAt);
    if (heard === before) await arrived;
  };
}

if (import.meta.main) {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { prepare } = await import('../prepare.ts');
  const { createApp } = await import('../server.ts');
  const { createYouTubeAdapter, quotaDay } = await import('../adapters/youtube.ts');
  prepare();
  const fake = await startFakeYouTube({ pollingIntervalMillis: 5_000 });
  // USED=9950 starts the day's count of quota units there, to see the warning.
  const quotaFile = join(mkdtempSync(join(tmpdir(), 'streamdaddy-fake-youtube-')), 'quota.json');
  if (process.env.USED) writeFileSync(quotaFile, JSON.stringify({ day: quotaDay(Date.now()), used: Number(process.env.USED) }));
  const app = createApp({ adapters: [createYouTubeAdapter({ apiKey: 'fake-key' }, { apiUrl: fake.apiUrl, quotaFile })] });
  await app.listen(Number(process.env.PORT) || 4749);
  const say = (text) => `${fake.url}/fake/chat?name=Viewer1&text=${encodeURIComponent(text)}`;
  process.stdout.write([
    'streamDaddy is running against a FAKE YouTube. Nothing here talks to the real YouTube.',
    `  Open this:           http://127.0.0.1:${app.port}/`,
    '  Choose a game, and under Your chats paste any YouTube link, such as https://youtu.be/FAKEVIDEO01',
    '  Then open one of these in a browser. Change name= and text= as you like:',
    `  A viewer joins:      ${say('!join')}`,
    `  A viewer votes:      ${say('!rock')}`,
    `  The quota runs out:  ${fake.url}/fake/mode?set=quota`,
    `  The stream ends:     ${fake.url}/fake/mode?set=ended`,
    `  The network drops:   ${fake.url}/fake/mode?set=network`,
    `  YouTube won't push:  ${fake.url}/fake/mode?set=refused`,
    `  All is well again:   ${fake.url}/fake/mode?set=ok`,
    '',
  ].join('\n'));
}

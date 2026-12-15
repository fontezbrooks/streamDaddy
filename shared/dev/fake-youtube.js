// A local stand-in for the two YouTube Data API calls the game makes, for tests and for trying
// YouTube chat with no API key and no live stream. It follows the request and response shapes in
// Google's docs (videos.list, liveChatMessages.list and the API's error body). It never checks the key.
//
//   npm run fake-youtube     starts the game wired to this fake
import http from 'node:http';

const LIVE_CHAT_ID = 'FAKECHAT';
/** What the stand-in can be told to do. `network` drops the connection with no answer. */
const MODES = ['ok', 'quota', 'ended', 'offline', 'network', 'down'];
const ERRORS = {
  quota: [403, 'quotaExceeded', 'The request cannot be completed because you have exceeded your quota.'],
  ended: [403, 'liveChatEnded', 'The specified live chat is no longer live.'],
  down: [503, 'backendError', 'Backend Error'],
};

/**
 * @param {{pollingIntervalMillis?: number}} [options] the wait the stand-in asks for between reads
 */
export async function startFakeYouTube({ pollingIntervalMillis = 1_000 } = {}) {
  /** @type {object[]} every chat message so far, as LiveChatMessage resources */
  const messages = [];
  const fake = {
    mode: 'ok',
    /** Every request, in order: { path, params }. */
    requests: [],
    /** The chat reads among them. */
    get reads() { return fake.requests.filter((request) => request.path.endsWith('/liveChat/messages')); },
    /**
     * A viewer types in chat. `sentAt` is the time YouTube says it was sent, which can be well before
     * the read that delivers it.
     */
    say(name, text, sentAt = Date.now()) {
      messages.push({
        kind: 'youtube#liveChatMessage', id: `fake-${messages.length}`,
        snippet: { type: 'textMessageEvent', liveChatId: LIVE_CHAT_ID, publishedAt: new Date(sentAt).toISOString(), hasDisplayContent: true, displayMessage: text, textMessageDetails: { messageText: text } },
        authorDetails: { channelId: `UC-fake-${name.toLowerCase()}`, displayName: name },
      });
    },
  };

  const routes = {
    '/youtube/v3/videos': () => [200, { items: [{ liveStreamingDetails: { activeLiveChatId: LIVE_CHAT_ID } }] }],
    // A page is every message after the page token. The first read, with no token, is the chat's history.
    '/youtube/v3/liveChat/messages': ({ pageToken = '0' }) => [200, {
      kind: 'youtube#liveChatMessageListResponse', pollingIntervalMillis, nextPageToken: String(messages.length), items: messages.slice(Number(pageToken)),
      ...(fake.mode === 'offline' && { offlineAt: new Date().toISOString() }),
    }],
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
    const isApi = url.pathname.startsWith('/youtube/');
    if (isApi) fake.requests.push({ path: url.pathname, params: Object.fromEntries(url.searchParams) });
    if (isApi && fake.mode === 'network') return req.socket.destroy();
    const failure = isApi && ERRORS[fake.mode];
    const route = routes[url.pathname];
    const [status, body] = failure
      ? [failure[0], { error: { code: failure[0], message: failure[2], errors: [{ domain: 'youtube.liveChat', reason: failure[1], message: failure[2] }] } }]
      : route ? route(Object.fromEntries(url.searchParams)) : [404, { error: { code: 404, message: 'not found' } }];
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  fake.url = `http://127.0.0.1:${server.address().port}`;
  /** Give this to the adapter as `apiUrl`. */
  fake.apiUrl = `${fake.url}/youtube/v3`;
  fake.close = () => { server.close(); server.closeAllConnections(); };
  return fake;
}

/**
 * A `sleep` for the adapter that a test moves on by hand, so chat is read exactly when the test says.
 * `step()` lets the adapter do its next read and comes back when that read has been handled.
 */
export function steppedSleep() {
  let wake = null;
  let watchers = [];
  const asleep = () => (wake ? Promise.resolve() : new Promise((resolve) => { watchers = [...watchers, resolve]; }));
  /** Lets the next read go, without waiting to see what comes of it. */
  const release = () => {
    const go = wake;
    wake = null;
    go?.();
  };
  return {
    sleep: () => new Promise((resolve) => {
      wake = resolve;
      for (const watcher of watchers) watcher();
      watchers = [];
    }),
    /** Comes back when the adapter is waiting for its next read. */
    asleep,
    release,
    async step() {
      await asleep();
      release();
      await asleep();
    },
  };
}

if (import.meta.main) {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createApp } = await import('../server.js');
  const { createYouTubeAdapter, quotaDay } = await import('../adapters/youtube.js');
  // Five seconds between reads, as the real YouTube usually asks: a typed message can take that long to arrive.
  const fake = await startFakeYouTube({ pollingIntervalMillis: 5_000 });
  // USED=9950 starts the day's count of quota units there, to see the warning.
  const quotaFile = join(mkdtempSync(join(tmpdir(), 'streamdaddy-fake-youtube-')), 'quota.json');
  if (process.env.USED) writeFileSync(quotaFile, JSON.stringify({ day: quotaDay(Date.now()), used: Number(process.env.USED) }));
  const app = createApp({ adapters: [createYouTubeAdapter({ apiKey: 'fake-key', videoId: 'FAKEVIDEO' }, { apiUrl: fake.apiUrl, quotaFile })] });
  await app.listen(Number(process.env.PORT) || 4749);
  const say = (text) => `${fake.url}/fake/chat?name=Viewer1&text=${encodeURIComponent(text)}`;
  process.stdout.write([
    'streamDaddy is running against a FAKE YouTube. Nothing here talks to the real YouTube.',
    `  Rock paper scissors: http://127.0.0.1:${app.port}/rps`,
    `  Trapdoors:           http://127.0.0.1:${app.port}/dashboard`,
    '  Then open one of these in a browser. Change name= and text= as you like:',
    `  A viewer joins:      ${say('!join')}`,
    `  A viewer votes:      ${say('!rock')}`,
    `  The quota runs out:  ${fake.url}/fake/mode?set=quota`,
    `  The stream ends:     ${fake.url}/fake/mode?set=ended`,
    `  The network drops:   ${fake.url}/fake/mode?set=network`,
    `  All is well again:   ${fake.url}/fake/mode?set=ok`,
    '',
  ].join('\n'));
}

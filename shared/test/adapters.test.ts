import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createSimulator } from '../adapters/simulator.ts';
import { createTwitchAdapter, parseTwitchFrame, type TokenSource } from '../adapters/twitch.ts';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createYouTubeAdapter, parseYouTubeItem, unitsFor, quotaDay, quotaHours, LAST_WAIT_SECONDS, type YouTubeAdapter, type YouTubeDeps } from '../adapters/youtube.ts';
import { startFakeYouTube, type FakeYouTube } from '../dev/fake-youtube.ts';
import { at, expected } from '../read.ts';
import type { ChatMessage, ChatStatus, Fetch, RequestOptions, StreamedAnswer } from '../types.ts';

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
/** Long enough for a request to the stand-in to have been made, if one was going to be. */
const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 40));
const until = async (check: () => unknown, what: string): Promise<void> => {
  for (let i = 0; i < 400; i++) {
    try { if (check()) return; } catch { /* not there yet */ }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${what}`);
};
const json = (body: unknown, status = 200): Response => Response.json(body, { status });
/** What the dashboard was told last. */
const detailOf = (statuses: readonly ChatStatus[]): string => expected(statuses.at(-1)?.detail, 'a detail');

// --- simulator ---

test('simulator sends !join from distinct fake chatters', () => {
  const sim = createSimulator();
  const seen: ChatMessage[] = [];
  sim.start((m) => seen.push(m));
  sim.join(5);
  sim.join(2);
  assert.equal(seen.length, 7);
  assert.equal(new Set(seen.map((m) => m.userId)).size, 7);
  assert.ok(seen.every((m) => m.platform === 'sim' && m.text === '!join' && m.displayName));
});

test('simulator can say anything as a named chatter', () => {
  const sim = createSimulator();
  const seen: ChatMessage[] = [];
  sim.start((m) => seen.push(m));
  sim.say('<b>Mallory</b>', 'hello');
  assert.deepEqual(seen, [{ platform: 'sim', userId: '<b>mallory</b>', displayName: '<b>Mallory</b>', text: 'hello' }]);
});

test('simulator chatters can be put on a side, and the ones it made can cast fake votes', () => {
  const sim = createSimulator();
  const seen: ChatMessage[] = [];
  sim.start((m) => seen.push(m));
  sim.join(3, 'twitch');
  sim.join(2, 'youtube');
  sim.say('Zed', '!rock', 'youtube');
  assert.deepEqual(seen.map((m) => m.side), ['twitch', 'twitch', 'twitch', 'youtube', 'youtube', 'youtube']);
  assert.ok(seen.every((m) => m.platform === 'sim'));
  const joined = seen.splice(0);
  sim.vote();
  assert.deepEqual(seen.map(({ userId, side }) => [userId, side]), joined.slice(0, 5).map(({ userId, side }) => [userId, side]), 'each chatter it made votes once, on its side');
  assert.ok(seen.every((m) => /^!(rock|paper|scissors)$/.test(m.text)));
});

test('simulator remembers only the newest fake chatters', () => {
  const sim = createSimulator();
  const seen: ChatMessage[] = [];
  sim.start((m) => seen.push(m));
  for (let i = 0; i < 5; i++) sim.join(50, 'twitch');
  seen.length = 0;
  sim.vote();
  assert.equal(seen.length, 100);
  assert.equal(seen.at(-1)?.userId, 'fake-249');
});

// --- Twitch: frames below follow the examples in the EventSub WebSocket and chat docs ---

const twitchChatFrame = {
  metadata: { message_id: 'm1', message_type: 'notification', message_timestamp: '2023-11-06T18:11:47.492253549Z', subscription_type: 'channel.chat.message', subscription_version: '1' },
  payload: {
    subscription: { id: '0b7f3361', status: 'enabled', type: 'channel.chat.message', version: '1', condition: { broadcaster_user_id: '12826', user_id: '141981764' } },
    event: {
      broadcaster_user_id: '12826', broadcaster_user_login: 'twitch', broadcaster_user_name: 'Twitch',
      chatter_user_id: '141981764', chatter_user_login: 'twitchdev', chatter_user_name: 'TwitchDev',
      message_id: 'cc106a89-1814-919d-454c-f4f2f970aae7',
      message: { text: '!join', fragments: [{ type: 'text', text: '!join', cheermote: null, emote: null, mention: null }] },
      color: '#00FF7F', badges: [], message_type: 'text',
    },
  },
};
const twitchWelcome = (id = 'SESSION1') => ({
  metadata: { message_id: 'w1', message_type: 'session_welcome', message_timestamp: '2023-07-19T14:56:51.634234626Z' },
  payload: { session: { id, status: 'connected', connected_at: '2023-07-19T14:56:51.616329898Z', keepalive_timeout_seconds: 10, reconnect_url: null } },
});

test('Twitch chat notification becomes a chat message', () => {
  assert.deepEqual(parseTwitchFrame(twitchChatFrame), { platform: 'twitch', userId: '141981764', displayName: 'TwitchDev', text: '!join' });
});

test('Twitch frames that are not chat messages are ignored', () => {
  const keepalive = { metadata: { message_type: 'session_keepalive' }, payload: {} };
  const follow = { metadata: { message_type: 'notification', subscription_type: 'channel.follow' }, payload: { event: { user_id: '1' } } };
  const broken = { metadata: { message_type: 'notification', subscription_type: 'channel.chat.message' }, payload: { event: {} } };
  for (const frame of [keepalive, follow, broken, twitchWelcome(), null, {}]) assert.equal(parseTwitchFrame(frame), null);
});

class FakeSocket {
  static opened: FakeSocket[] = [];
  onmessage: ((message: { readonly data: unknown }) => void) | undefined;
  onclose: (() => void) | undefined;
  onerror: (() => void) | undefined;
  closed = false;
  readonly url: string;
  constructor(url: string) { this.url = url; FakeSocket.opened.push(this); }
  close(): void { this.closed = true; }
  receive(frame: unknown): void { this.onmessage?.({ data: JSON.stringify(frame) }); }
}

const opened = (index: number): FakeSocket => expected(FakeSocket.opened[index], `connection ${index}`);

interface Call { readonly url: string; readonly options?: RequestOptions }
/** The request that subscribes to chat. */
const subscriptionIn = (calls: readonly Call[]): RequestOptions => expected(calls.find((c) => c.url.includes('/eventsub/subscriptions'))?.options, 'a subscription');

const twitchFetch = (calls: Call[]): Fetch => async (url, options = {}) => {
  calls.push({ url: String(url), options });
  if (String(url).includes('/oauth2/validate')) return json({ client_id: 'CLIENT', login: 'streamer', user_id: '777', scopes: ['user:read:chat'], expires_in: 5000 });
  if (String(url).includes('/helix/users')) return json({ data: [{ id: '12826', login: 'twitch' }] });
  if (String(url).includes('/helix/eventsub/subscriptions')) return json({ data: [{ id: 'sub1' }] }, 202);
  throw new Error(`unexpected fetch ${url}`);
};

test('Twitch adapter validates the token, subscribes on welcome, then yields chat', async () => {
  FakeSocket.opened = [];
  const calls: Call[] = [], messages: ChatMessage[] = [], statuses: string[] = [];
  const adapter = createTwitchAdapter({ accessToken: 'TOKEN', channel: 'twitch' }, { fetch: twitchFetch(calls), WebSocket: FakeSocket });
  await adapter.start((m) => messages.push(m), (s) => statuses.push(s.status));

  assert.equal(opened(0).url, 'wss://eventsub.wss.twitch.tv/ws');
  opened(0).receive(twitchWelcome());
  await flush();

  const subscribe = subscriptionIn(calls);
  assert.equal(subscribe.method, 'POST');
  assert.equal(subscribe.headers?.['Client-Id'], 'CLIENT');
  assert.equal(subscribe.headers?.Authorization, 'Bearer TOKEN');
  assert.deepEqual(JSON.parse(String(subscribe.body)), {
    type: 'channel.chat.message', version: '1',
    condition: { broadcaster_user_id: '12826', user_id: '777' },
    transport: { method: 'websocket', session_id: 'SESSION1' },
  });
  assert.equal(statuses.at(-1), 'connected');

  opened(0).receive(twitchChatFrame);
  assert.deepEqual(messages, [{ platform: 'twitch', userId: '141981764', displayName: 'TwitchDev', text: '!join' }]);
  adapter.stop();
  assert.equal(opened(0).closed, true);
});

test('Twitch adapter defaults to the token owner channel', async () => {
  FakeSocket.opened = [];
  const calls: Call[] = [];
  const adapter = createTwitchAdapter({ accessToken: 'TOKEN' }, { fetch: twitchFetch(calls), WebSocket: FakeSocket });
  await adapter.start(() => {}, () => {});
  opened(0).receive(twitchWelcome());
  await flush();
  const body: unknown = JSON.parse(String(subscriptionIn(calls).body));
  assert.equal(at(body, 'condition', 'broadcaster_user_id'), '777');
  assert.ok(!calls.some((c) => c.url.includes('/helix/users')));
  adapter.stop();
});

test('Twitch adapter follows a reconnect message without subscribing again', async () => {
  FakeSocket.opened = [];
  const calls: Call[] = [], messages: ChatMessage[] = [];
  const adapter = createTwitchAdapter({ accessToken: 'TOKEN' }, { fetch: twitchFetch(calls), WebSocket: FakeSocket });
  await adapter.start((m) => messages.push(m), () => {});
  const first = opened(0);
  first.receive(twitchWelcome());
  await flush();

  first.receive({ metadata: { message_type: 'session_reconnect' }, payload: { session: { id: 'SESSION1', status: 'reconnecting', reconnect_url: 'wss://eventsub.wss.twitch.tv/ws?again=1' } } });
  const second = opened(1);
  assert.equal(second.url, 'wss://eventsub.wss.twitch.tv/ws?again=1');
  assert.equal(first.closed, false);
  second.receive(twitchWelcome('SESSION1'));
  await flush();
  assert.equal(first.closed, true);
  assert.equal(calls.filter((c) => c.url.includes('/eventsub/subscriptions')).length, 1);

  second.receive(twitchChatFrame);
  assert.equal(messages.length, 1);
  adapter.stop();
});

test('Twitch adapter reports a token without the chat scope', async () => {
  const statuses: ChatStatus[] = [];
  const fetch = async () => json({ client_id: 'C', login: 's', user_id: '1', scopes: [] });
  const adapter = createTwitchAdapter({ accessToken: 'TOKEN' }, { fetch, WebSocket: FakeSocket });
  await adapter.start(() => {}, (s) => statuses.push(s));
  assert.equal(statuses.at(-1)?.status, 'error');
  assert.match(detailOf(statuses), /user:read:chat/);
  assert.ok(!JSON.stringify(statuses).includes('TOKEN'));
});

// --- Twitch with a renewable sign-in (the Connect Twitch button) ---

const renewable = (log: string[] = []): TokenSource & { readonly log: readonly string[] } => {
  let token = 'OLD';
  return { log, get: () => token, refresh: async () => { log.push('refresh'); token = 'NEW'; }, identified: ({ login }) => log.push(`login:${login}`) };
};

test('Twitch adapter renews a token that would run out before the next hourly check', async () => {
  FakeSocket.opened = [];
  const calls: Call[] = [], tokens = renewable();
  const fetch: Fetch = async (url, options = {}) => {
    if (String(url).includes('/oauth2/validate')) return json({ client_id: 'CLIENT', login: 'streamer', user_id: '777', scopes: ['user:read:chat'], expires_in: 600 });
    return twitchFetch(calls)(url, options);
  };
  const adapter = createTwitchAdapter({ tokens }, { fetch, WebSocket: FakeSocket });
  await adapter.start(() => {}, () => {});
  opened(0).receive(twitchWelcome());
  await flush();
  assert.deepEqual(tokens.log, ['refresh', 'login:streamer']);
  assert.equal(subscriptionIn(calls).headers?.Authorization, 'Bearer NEW');
  adapter.stop();
});

test('Twitch adapter renews the token when Twitch answers 401, then repeats the request', async () => {
  FakeSocket.opened = [];
  const calls: Call[] = [], tokens = renewable();
  const fetch: Fetch = async (url, options = {}) => {
    if (String(url).includes('/eventsub/subscriptions') && options.headers?.Authorization === 'Bearer OLD') { calls.push({ url: 'rejected' }); return json({}, 401); }
    return twitchFetch(calls)(url, options);
  };
  const statuses: string[] = [];
  const adapter = createTwitchAdapter({ tokens }, { fetch, WebSocket: FakeSocket });
  await adapter.start(() => {}, (s) => statuses.push(s.status));
  opened(0).receive(twitchWelcome());
  await flush();
  await flush();
  assert.ok(tokens.log.includes('refresh'));
  assert.equal(statuses.at(-1), 'connected');
  adapter.stop();
});

test('Twitch adapter treats a network failure as temporary and does not show the raw error', async () => {
  const statuses: ChatStatus[] = [];
  const fetch = async () => { throw new TypeError('fetch failed: secret-looking detail'); };
  const adapter = createTwitchAdapter({ tokens: renewable() }, { fetch, WebSocket: FakeSocket });
  await adapter.start(() => {}, (s) => statuses.push(s));
  assert.equal(statuses.at(-1)?.status, 'connecting');
  assert.match(detailOf(statuses), /could not reach twitch/i);
  assert.ok(!JSON.stringify(statuses).includes('secret-looking'));
  adapter.stop();
});

test('Twitch adapter with a pasted token reports a rejected token and stops', async () => {
  const statuses: ChatStatus[] = [];
  const adapter = createTwitchAdapter({ accessToken: 'TOKEN' }, { fetch: async () => json({}, 401), WebSocket: FakeSocket });
  await adapter.start(() => {}, (s) => statuses.push(s));
  assert.equal(statuses.at(-1)?.status, 'error');
  assert.match(detailOf(statuses), /rejected the access token/);
});

test('Twitch adapter checks the sign-in and subscribes again when the subscription loses its token', async () => {
  FakeSocket.opened = [];
  const calls: Call[] = [], statuses: string[] = [];
  const adapter = createTwitchAdapter({ tokens: renewable() }, { fetch: twitchFetch(calls), WebSocket: FakeSocket });
  await adapter.start(() => {}, (s) => statuses.push(s.status));
  opened(0).receive(twitchWelcome());
  await flush();
  opened(0).receive({ metadata: { message_type: 'revocation' }, payload: { subscription: { status: 'authorization_revoked' } } });
  await flush();
  assert.equal(opened(0).closed, true);
  assert.equal(FakeSocket.opened.length, 2);
  opened(1).receive(twitchWelcome('SESSION2'));
  await flush();
  assert.equal(calls.filter((c) => c.url.includes('/eventsub/subscriptions')).length, 2);
  assert.equal(statuses.at(-1), 'connected');
  // A second revocation straight away is not chased in a loop.
  opened(1).receive({ metadata: { message_type: 'revocation' }, payload: { subscription: { status: 'authorization_revoked' } } });
  await flush();
  assert.equal(statuses.at(-1), 'error');
});

test('Twitch adapter can be stopped and started again', async () => {
  FakeSocket.opened = [];
  const statuses: string[] = [];
  const adapter = createTwitchAdapter({ tokens: renewable() }, { fetch: twitchFetch([]), WebSocket: FakeSocket });
  await adapter.start(() => {}, () => {});
  adapter.stop();
  await adapter.start(() => {}, (s) => statuses.push(s.status));
  opened(1).receive(twitchWelcome());
  await flush();
  assert.equal(statuses.at(-1), 'connected');
  adapter.stop();
});

// --- YouTube: items follow the LiveChatMessage resource ---

const ytItem = (overrides: { readonly snippet?: object; readonly authorDetails?: object } = {}) => ({
  kind: 'youtube#liveChatMessage', id: 'msg1',
  snippet: { type: 'textMessageEvent', liveChatId: 'CHAT', authorChannelId: 'UCabc', publishedAt: '2026-12-14T10:00:05.000Z', hasDisplayContent: true, displayMessage: '!join', textMessageDetails: { messageText: '!join' }, ...overrides.snippet },
  authorDetails: { channelId: 'UCabc', displayName: 'Ada', isChatOwner: false, ...overrides.authorDetails },
});

test('YouTube text message becomes a chat message, with the time YouTube says it was sent', () => {
  assert.deepEqual(parseYouTubeItem(ytItem()), { platform: 'youtube', userId: 'UCabc', displayName: 'Ada', text: '!join', sentAt: Date.parse('2026-12-14T10:00:05.000Z') });
});

test('YouTube items that are not text messages are ignored', () => {
  assert.equal(parseYouTubeItem(ytItem({ snippet: { type: 'superChatEvent' } })), null);
  assert.equal(parseYouTubeItem(ytItem({ snippet: { type: 'tombstone' } })), null);
  assert.equal(parseYouTubeItem({ snippet: { type: 'textMessageEvent' } }), null);
  assert.equal(parseYouTubeItem(null), null);
});

test('YouTube adapter reports a video with no live chat, without leaking the key', async () => {
  const statuses: ChatStatus[] = [];
  const fetch = async () => json({ items: [{ liveStreamingDetails: {} }] });
  const adapter = createYouTubeAdapter({ apiKey: 'SECRETKEY', videoId: 'VID' }, { fetch });
  await adapter.start(() => {}, (s) => statuses.push(s));
  assert.equal(statuses.at(-1)?.status, 'error');
  assert.ok(!JSON.stringify(statuses).includes('SECRETKEY'));
});

test('YouTube quota: how many hours the free 10,000 units last', () => {
  // 5 units a connection, and YouTube closes one after about 10 seconds.
  assert.equal(quotaHours(60, 60).toFixed(2), '5.56'); // joining never closes
  assert.equal(quotaHours(60, 130).toFixed(1), '12.0'); // 1 min joining, 1 min round, 10 s winner
  assert.equal(quotaHours(60, 370).toFixed(1), '34.3'); // 5 minute rounds
  assert.equal(quotaHours(60, 130, 5_000).toFixed(1), '6.0', 'half as long when YouTube does not push and is read every 5 seconds');
});

// --- YouTube against the local stand-in for its API (shared/dev/fake-youtube.ts) ---

const KEY = 'SECRETKEY';
const T0 = Date.parse('2026-12-15T18:00:00.000Z');
const STREAM = '/youtube/v3/liveChat/messages/stream';
const LIST = '/youtube/v3/liveChat/messages';

/**
 * The real adapter connected to the stand-in, started and listening. Its clock moves only with `pass()`. Its waits are
 * over at once and are kept in `waits`.
 */
const listeningTo = async (t: TestContext, { mode = 'ok', ...deps }: YouTubeDeps & { readonly mode?: FakeYouTube['mode'] } = {}) => {
  const fake = await startFakeYouTube();
  t.after(() => fake.close());
  let clock = T0;
  const messages: ChatMessage[] = [], statuses: ChatStatus[] = [], waits: number[] = [];
  const sleep = (ms: number): Promise<void> => new Promise((resolve) => { waits.push(ms); setTimeout(resolve, 1); });
  const adapter = createYouTubeAdapter({ apiKey: KEY, videoId: 'VID' }, { apiUrl: fake.apiUrl, sleep, now: () => clock, ...deps });
  t.after(() => adapter.stop());
  await adapter.start((message) => messages.push(message), (status) => statuses.push(status));
  assert.equal(fake.reads.length, 0, 'nothing is read before a game listens');
  fake.mode = mode;
  adapter.setListening?.(true);
  if (mode === 'ok') await until(() => fake.open === 1, 'the connection');
  /** YouTube closes the connection after it was open this long, and the adapter opens the next. */
  const reconnect = async (openFor = 10_000): Promise<void> => {
    const reads = fake.reads.length;
    clock += openFor;
    fake.hangUp();
    await until(() => fake.reads.length === reads + 1 && fake.open === 1, 'the next connection');
  };
  const heard = (count: number): Promise<void> => until(() => messages.length >= count, `${count} messages`);
  return { fake, adapter, messages, statuses, waits, reconnect, heard, pass: (ms: number): void => { clock += ms; } };
};
const texts = (messages: readonly ChatMessage[]): string[] => messages.map((message) => `${message.displayName} ${message.text}`);
const paths = (reads: FakeYouTube['reads']): string[] => reads.map((read) => read.path);

test('YouTube pushes messages over an open connection, and each one reaches the game at once with its send time', async (t) => {
  const { fake, messages, heard } = await listeningTo(t);
  fake.say('Ada', '!join', T0 + 1_000);
  await heard(1);
  fake.say('Ada', '!rock', T0 + 31_000);
  fake.say('Bea', '!paper', T0 + 32_000);
  await heard(3);
  assert.deepEqual(texts(messages), ['Ada !join', 'Ada !rock', 'Bea !paper']);
  assert.deepEqual(messages.map((message) => message.sentAt), [T0 + 1_000, T0 + 31_000, T0 + 32_000]);
  assert.equal(fake.reads.length, 1, 'all over one connection');
  const { path, params } = expected(fake.reads[0], 'a read');
  assert.equal(path, STREAM);
  assert.deepEqual(params, { liveChatId: 'FAKECHAT', part: 'snippet,authorDetails', maxResults: '2000', key: KEY });
});

test('YouTube adapter: what was typed before listening began is history and is skipped', async (t) => {
  const { fake, adapter, messages, heard } = await listeningTo(t);
  adapter.setListening?.(false);
  fake.say('Old', '!join', T0 - 1);
  fake.say('Ada', '!join', T0);
  adapter.setListening?.(true);
  await heard(1);
  assert.deepEqual(texts(messages), ['Ada !join']);
});

test('YouTube adapter: when YouTube closes a connection the next one carries on, with nothing lost and nothing twice', async (t) => {
  const { fake, messages, statuses, waits, reconnect, heard } = await listeningTo(t);
  fake.say('Ada', '!rock', T0 + 1_000);
  await heard(1);
  // Typed in the gap: the connection has ended and the next is not open yet.
  fake.hangUp();
  fake.say('Bea', '!paper', T0 + 2_000);
  await until(() => fake.open === 1, 'the next connection');
  await heard(2);
  await reconnect();
  await reconnect();
  fake.say('Cy', '!scissors', T0 + 25_000);
  await heard(3);
  assert.deepEqual(texts(messages), ['Ada !rock', 'Bea !paper', 'Cy !scissors']);
  assert.deepEqual(fake.reads.map((read) => read.params.pageToken), [undefined, '1', '2', '2'], 'each asks only for what is new');
  assert.deepEqual(statuses.map(({ status }) => status), ['connecting', 'connected'], 'a connection that ends is normal and is not shown');
  assert.deepEqual(waits, [5_000], 'after one that was open for 10 seconds the next opens at once; after one that closed straight away it waits, so it never costs more than the old reads');
});

test('YouTube adapter: a connection that ends with an error after it pushed is an end like any other', async (t) => {
  const { fake, messages, statuses, heard } = await listeningTo(t);
  fake.say('Ada', '!rock', T0 + 1_000);
  await heard(1);
  fake.hangUp([504, 'DEADLINE_EXCEEDED', 'Deadline exceeded']);
  await until(() => fake.reads.length === 2 && fake.open === 1, 'the next connection');
  fake.say('Bea', '!rock', T0 + 2_000);
  await heard(2);
  assert.deepEqual(paths(fake.reads), [STREAM, STREAM]);
  assert.equal(statuses.at(-1)?.status, 'connected');
  assert.equal(texts(messages).length, 2);
});

test('YouTube adapter: a refusal inside an answer that was opened counts like any refusal', async (t) => {
  const { fake, messages, statuses, heard } = await listeningTo(t);
  fake.say('Ada', '!rock', T0 + 1_000);
  await heard(1);
  fake.openingError = [400, 'pageTokenInvalid', 'The page token is not valid.'];
  fake.hangUp();
  await until(() => fake.reads.length === 3 && fake.open === 1, 'a connection with no page token');
  assert.deepEqual(fake.reads.map((read) => read.params.pageToken), [undefined, '1', undefined]);
  // The deadline the docs name is an end like any other, also in a quiet chat.
  fake.openingError = [504, 'deadlineExceeded', 'Deadline exceeded'];
  fake.hangUp();
  await until(() => fake.reads.length === 5 && fake.open === 1, 'the connection after the deadline');
  assert.ok(paths(fake.reads).every((path) => path === STREAM));
  fake.openingError = [403, 'forbidden', 'Not here'];
  fake.hangUp();
  fake.say('Bea', '!paper', T0 + 2_000);
  await heard(2);
  assert.equal(fake.reads.at(-1)?.path, LIST, 'and the old reads take over');
  assert.match(detailOf(statuses), /HTTP 403, forbidden/);
  assert.deepEqual(texts(messages), ['Ada !rock', 'Bea !paper']);
});

test('YouTube adapter: a page is read whole however it is cut up on the way, and a message handed over twice counts once', async (t) => {
  const page = (token: string, ...items: readonly object[]): object => ({ nextPageToken: token, items });
  const typed = (id: string, text: string): object => ({ ...ytItem({ snippet: { textMessageDetails: { messageText: text } } }), id });
  const answer = `[${JSON.stringify(page('A', typed('1', '!rock }]{["\\" é 🪨')), null, 2)}\r\n,\r\n${JSON.stringify(page('B', typed('1', '!rock again'), typed('2', '!paper')))}]`;
  const asked: URL[] = [];
  const body = (signal: AbortSignal) => new ReadableStream({
    start(controller) {
      for (const byte of new TextEncoder().encode(answer)) controller.enqueue(Uint8Array.of(byte));
      // Stays open until the adapter hangs up, like the real one.
      signal.addEventListener('abort', () => controller.error(new Error('aborted')));
    },
  });
  const fetch: Fetch<StreamedAnswer> = async (url, { signal }) => {
    asked.push(new URL(url));
    return asked.length === 1 ? json({ items: [{ liveStreamingDetails: { activeLiveChatId: 'CHAT' } }] }) : new Response(body(expected(signal, 'a way to hang up')));
  };
  const messages: ChatMessage[] = [];
  const adapter = createYouTubeAdapter({ apiKey: KEY, videoId: 'VID' }, { fetch, now: () => Date.parse('2026-12-14T10:00:00.000Z') });
  t.after(() => adapter.stop());
  await adapter.start((message) => messages.push(message), () => {});
  adapter.setListening?.(true);
  await until(() => messages.length === 2, 'the messages');
  assert.deepEqual(messages.map(({ text }) => text), ['!rock }]{["\\" é 🪨', '!paper']);
});

test('YouTube adapter: a stopped or idle game holds no connection open and spends nothing', async (t) => {
  const { fake, adapter } = await listeningTo(t);
  const idle = async (what: string): Promise<void> => {
    await until(() => fake.open === 0, `no connection ${what}`);
    const reads = fake.reads.length;
    const { used } = adapter.quota();
    await pause();
    assert.deepEqual([fake.reads.length, adapter.quota().used, fake.open], [reads, used, 0], what);
  };
  adapter.setListening?.(false);
  await idle('when listening stops');
  adapter.setListening?.(true);
  await until(() => fake.open === 1, 'the connection');
  adapter.stop();
  await idle('when the server stops');
});

// --- the wait after the lock ---

/** Asks for the wait after the lock, and says whether it is over. */
const waitingOn = (adapter: YouTubeAdapter): { readonly isOver: boolean; readonly done: Promise<void> } => {
  const wait = { isOver: false, done: Promise.resolve() };
  wait.done = adapter.flush().then(() => { wait.isOver = true; });
  return wait;
};

test('YouTube adapter: the wait after the lock is 3 seconds on an open connection, and late votes are in by then', async (t) => {
  const { fake, adapter, messages, heard, pass } = await listeningTo(t);
  assert.equal(LAST_WAIT_SECONDS, 3);
  const wait = waitingOn(adapter);
  pass(2_000);
  // Typed in time, delivered late, with the earlier send time.
  fake.say('Cy', '!scissors', T0 - 500 + 1_000);
  await heard(1);
  pass(999);
  await pause();
  assert.equal(wait.isOver, false);
  pass(1);
  await wait.done;
  assert.deepEqual(texts(messages), ['Cy !scissors']);
  assert.equal(fake.reads.length, 1, 'it costs no extra read');
});

test('YouTube adapter: when the connection ends during the wait after the lock, the next one is waited for', async (t) => {
  const { fake, adapter, messages, heard, pass } = await listeningTo(t);
  pass(8_000);
  const wait = waitingOn(adapter);
  pass(2_900);
  fake.hangUp();
  await until(() => fake.reads.length === 2 && fake.open === 1, 'the next connection');
  pass(200);
  await pause();
  assert.equal(wait.isOver, false, 'the next connection has said nothing yet: late votes may be on their way');
  fake.say('Cy', '!scissors', T0 + 7_000);
  await heard(1);
  await wait.done;
  assert.deepEqual(texts(messages), ['Cy !scissors']);
});

test('YouTube adapter: a quiet chat holds up the wait after the lock by 1.5 seconds at most', async (t) => {
  const { fake, adapter, pass, reconnect } = await listeningTo(t);
  pass(58_000);
  const wait = waitingOn(adapter);
  await reconnect(2_900);
  // The new connection has nothing to hand over, and says nothing.
  pass(1_499);
  await pause();
  assert.equal(wait.isOver, false);
  pass(1);
  await wait.done;
  assert.equal(fake.reads.length, 2);
});

test('YouTube adapter: the wait after the lock goes on while YouTube has not answered the next connection', async (t) => {
  let isHeld = false;
  const answer: { letGo?: () => void } = {};
  const fetch: Fetch<StreamedAnswer> = async (url, options) => {
    const response = await globalThis.fetch(url, options);
    if (isHeld) await new Promise<void>((resolve) => { answer.letGo = resolve; });
    return response;
  };
  const { fake, adapter, messages, pass } = await listeningTo(t, { fetch });
  pass(58_000);
  const wait = waitingOn(adapter);
  pass(2_000);
  isHeld = true;
  fake.hangUp();
  fake.say('Cy', '!scissors', T0 + 57_000);
  await until(() => answer.letGo, 'the answer on its way');
  pass(4_000);
  await pause();
  assert.equal(wait.isOver, false, 'it has not been open for a moment yet');
  expected(answer.letGo, 'an answer that is held')();
  await wait.done;
  assert.deepEqual(texts(messages), ['Cy !scissors']);
});

test('YouTube adapter: the wait after the lock is over at once when nothing is being read', async (t) => {
  const { fake, adapter } = await listeningTo(t);
  const stopped = waitingOn(adapter);
  adapter.setListening?.(false);
  await stopped.done;
  await adapter.flush();
  adapter.setListening?.(true);
  await until(() => fake.open === 1, 'the connection');
  const failed = waitingOn(adapter);
  fake.mode = 'quota';
  await failed.done;
});

// --- what can go wrong ---

for (const [mode, said] of [['ended', /stream has ended/], ['offline', /stream has ended/], ['quota', /daily allowance is used up.*midnight Pacific/]] as const) {
  test(`YouTube adapter, ${mode}: says so, stops reading and never shows the key`, async (t) => {
    const { fake, adapter, messages, statuses, heard } = await listeningTo(t);
    fake.say('Ada', '!rock', T0 + 1_000);
    await heard(1);
    fake.mode = mode;
    await until(() => statuses.at(-1)?.status === 'error', 'the error');
    assert.match(detailOf(statuses), said);
    assert.doesNotMatch(JSON.stringify(statuses), new RegExp(KEY));
    assert.deepEqual(texts(messages), ['Ada !rock']);
    const reads = fake.reads.length;
    fake.mode = 'ok';
    await pause();
    assert.equal(fake.reads.length, reads, 'it does not keep asking: every request costs quota');
    assert.equal(fake.open, 0);
    await adapter.flush();
    adapter.setListening?.(false);
    assert.equal(statuses.at(-1)?.status, 'error', 'and it stays an error after the match: the next match is played without YouTube chat');
    // Another match, or a Trapdoors round, opens. Asking again would be charged, and the answer would be the same.
    adapter.setListening?.(true);
    await pause();
    assert.equal(fake.reads.length, reads, 'not asked again until the server is restarted');
    assert.equal(statuses.at(-1)?.status, 'error');
    await adapter.flush();
  });
}

test('YouTube adapter, network down: says so, tries again, and carries on where it was', async (t) => {
  const { fake, messages, statuses, heard } = await listeningTo(t);
  fake.say('Ada', '!join', T0 + 1_000);
  await heard(1);
  fake.mode = 'network';
  await until(() => statuses.at(-1)?.status === 'error', 'the error');
  assert.equal(statuses.at(-1)?.detail, 'Could not reach YouTube. Trying again.');
  fake.say('Bea', '!rock', T0 + 2_000);
  const reads = fake.reads.length;
  await until(() => fake.reads.length > reads + 1, 'more tries');
  assert.equal(statuses.filter(({ status }) => status === 'error').length, 1, 'said once, not with every try');
  fake.mode = 'ok';
  await heard(2);
  assert.equal(statuses.at(-1)?.status, 'connected');
  assert.deepEqual(texts(messages), ['Ada !join', 'Bea !rock'], 'nothing typed while it was down is lost');
  assert.deepEqual([fake.reads.at(-1)?.path, fake.reads.at(-1)?.params.pageToken], [STREAM, '1']);
  assert.doesNotMatch(JSON.stringify(statuses), new RegExp(`${KEY}|127\\.0\\.0\\.1`), 'no key and no address in what the dashboard is told');
});

test('YouTube adapter: a network that goes silent without closing anything is noticed, and nothing typed is lost', async (t) => {
  const { fake, messages, statuses, heard } = await listeningTo(t, { maxOpenMs: 60 });
  fake.say('Ada', '!join', T0 + 1_000);
  await heard(1);
  fake.mode = 'stalled';
  fake.say('Bea', '!rock', T0 + 2_000);
  await until(() => statuses.at(-1)?.status === 'error', 'the error');
  assert.equal(statuses.at(-1)?.detail, 'Could not reach YouTube. Trying again.');
  fake.mode = 'ok';
  await heard(2);
  assert.equal(statuses.at(-1)?.status, 'connected');
  assert.deepEqual(texts(messages), ['Ada !join', 'Bea !rock']);
});

test('YouTube adapter: a failure that may pass is forgotten when listening stops, so the next match tries YouTube chat again', async (t) => {
  const { fake, adapter, messages, statuses, heard } = await listeningTo(t);
  fake.mode = 'network';
  await until(() => statuses.at(-1)?.status === 'error', 'the error');
  adapter.setListening?.(false);
  assert.deepEqual(statuses.at(-1), { status: 'connected', detail: 'the last read failed; chat is read again when the next match opens' });
  fake.mode = 'ok';
  adapter.setListening?.(true);
  fake.say('Ada', '!join', T0 + 1_000);
  await heard(1);
  assert.deepEqual(texts(messages), ['Ada !join']);
  assert.deepEqual(statuses.at(-1), { status: 'connected', detail: 'reads chat while joining or a vote is open' });
});

test('YouTube adapter: a page token YouTube no longer takes is dropped, and nothing counts twice', async (t) => {
  const { fake, messages, statuses, reconnect, heard } = await listeningTo(t);
  fake.say('Ada', '!rock', T0 + 1_000);
  await heard(1);
  fake.isForgetful = true;
  fake.hangUp();
  fake.say('Bea', '!paper', T0 + 2_000);
  await heard(2);
  await reconnect();
  assert.deepEqual(texts(messages), ['Ada !rock', 'Bea !paper']);
  assert.deepEqual(fake.reads.map((read) => [read.path, read.params.pageToken]), [[STREAM, undefined], [STREAM, '1'], [STREAM, undefined], [STREAM, '2']]);
  assert.equal(statuses.at(-1)?.status, 'connected');
});

// --- the way back to the old reads ---

const OLD_READS = /would not push chat \(.*\), so it is read every few seconds in this match or round/;

for (const [mode, why] of [['refused', /HTTP 403, forbidden/], ['silent', /it sent nothing/]] as const) {
  test(`YouTube adapter, push ${mode}: goes back to the old reads for this match by itself, and the next match tries again`, async (t) => {
    const { fake, adapter, messages, statuses, heard, pass } = await listeningTo(t, { mode });
    if (mode === 'silent') {
      await until(() => fake.open === 1, 'the silent connection');
      fake.hangUp();
    }
    await until(() => paths(fake.reads).includes(LIST), 'an old read');
    fake.say('Ada', '!join', T0 + 1_000);
    await heard(1);
    assert.equal(statuses.at(-1)?.status, 'connected');
    assert.match(detailOf(statuses), OLD_READS);
    assert.match(detailOf(statuses), why);
    assert.ok(statuses.every(({ status }) => status !== 'error'), 'never shown as a chat that dropped');
    assert.equal(adapter.quota().readMs, 1_000, 'the wait the old read asked for');
    assert.match(expected(adapter.quota().oldReads, 'why the old reads are used'), OLD_READS);

    // The wait after the lock is the old one: a read that started after it was asked for.
    const wait = waitingOn(adapter);
    await pause();
    assert.equal(wait.isOver, false);
    pass(1);
    fake.say('Cy', '!scissors', T0 + 500);
    await wait.done;
    assert.deepEqual(texts(messages), ['Ada !join', 'Cy !scissors']);
    assert.equal(paths(fake.reads).filter((path) => path === STREAM).length, 1, 'pushing is not asked for again in this match');

    adapter.setListening?.(false);
    fake.mode = 'ok';
    adapter.setListening?.(true);
    await until(() => fake.open === 1, 'the pushing connection of the next match');
    fake.say('Bea', '!join', T0 + 2_000);
    await heard(3);
    assert.equal(adapter.quota().oldReads, null);
    assert.deepEqual(statuses.at(-1), { status: 'connected', detail: 'reads chat while joining or a vote is open' });
  });
}

test('YouTube adapter: refused in the middle of a match, the old reads carry on where pushing stopped', async (t) => {
  const { fake, messages, heard } = await listeningTo(t);
  fake.say('Ada', '!rock', T0 + 1_000);
  await heard(1);
  fake.mode = 'refused';
  fake.say('Bea', '!paper', T0 + 2_000);
  await heard(2);
  assert.deepEqual(texts(messages), ['Ada !rock', 'Bea !paper']);
  const firstOld = expected(fake.reads.find((read) => read.path === LIST), 'an old read');
  assert.equal(firstOld.params.pageToken, '1');
});

test('YouTube adapter, YouTube has a fault: both ways fail, so chat is down; it comes back by itself', async (t) => {
  const { fake, messages, statuses, heard } = await listeningTo(t);
  fake.say('Ada', '!join', T0 + 1_000);
  await heard(1);
  fake.mode = 'down';
  await until(() => statuses.at(-1)?.status === 'error', 'the error');
  assert.equal(statuses.at(-1)?.detail, 'YouTube API answered HTTP 503. Trying again.');
  fake.say('Bea', '!rock', T0 + 2_000);
  fake.mode = 'ok';
  await heard(2);
  assert.deepEqual(texts(messages), ['Ada !join', 'Bea !rock']);
  assert.equal(statuses.at(-1)?.status, 'connected');
});

test('YouTube adapter, a refused key: the old read is refused too, and then it stops asking', async (t) => {
  const asked: string[] = [];
  const refused = { error: { code: 400, errors: [{ reason: 'badRequest' }], message: `API key not valid: ${KEY}` } };
  const fetch: Fetch<StreamedAnswer> = async (url) => {
    const { pathname } = new URL(url);
    asked.push(pathname);
    return pathname.endsWith('/videos') ? json({ items: [{ liveStreamingDetails: { activeLiveChatId: 'CHAT' } }] }) : json(pathname.endsWith('/stream') ? [refused] : refused, 400);
  };
  const statuses: ChatStatus[] = [];
  const adapter = createYouTubeAdapter({ apiKey: KEY, videoId: 'VID' }, { fetch, sleep: async () => {} });
  await adapter.start(() => {}, (status) => statuses.push(status));
  adapter.setListening?.(true);
  await until(() => statuses.at(-1)?.status === 'error', 'the error');
  await pause();
  assert.deepEqual(asked.slice(1), ['/youtube/v3/liveChat/messages/stream', '/youtube/v3/liveChat/messages']);
  assert.equal(statuses.at(-1)?.detail, 'YouTube API answered HTTP 400.');
  assert.doesNotMatch(JSON.stringify(statuses), new RegExp(KEY));
});

// --- quota ---

test('YouTube adapter counts the quota units it uses, by Google\'s price list', async (t) => {
  const { fake, adapter, statuses, reconnect } = await listeningTo(t);
  // videos.list is 1 unit; a connection of liveChatMessages.streamList is 5, however much it pushes.
  assert.deepEqual(adapter.quota(), { used: 6, readMs: 10_000, oldReads: null });
  fake.say('Ada', '!join', T0 + 1_000);
  await reconnect();
  assert.equal(adapter.quota().used, 11);
  fake.mode = 'network';
  await until(() => statuses.at(-1)?.status === 'error', 'the error');
  assert.equal(adapter.quota().used, 11, 'a request that never arrived is not charged');
  fake.mode = 'quota';
  await until(() => /allowance/.test(detailOf(statuses)), 'the refusal');
  assert.equal(adapter.quota().used, 16, 'a request YouTube refuses is');
});

test('YouTube adapter: the figures follow how long YouTube really keeps a connection open', async (t) => {
  const { fake, adapter, statuses, pass, reconnect } = await listeningTo(t);
  await reconnect(12_300);
  assert.equal(adapter.quota().readMs, 12_000);
  await reconnect(1_000);
  assert.equal(adapter.quota().readMs, 5_000, 'never more often than the old reads');
  await reconnect(10_000);
  pass(2_000);
  fake.mode = 'network';
  await until(() => statuses.at(-1)?.status === 'error', 'the error');
  assert.equal(adapter.quota().readMs, 10_000, 'one that broke says nothing about YouTube');
});

test('YouTube adapter keeps the day\'s count in a file, and starts again on a new Pacific day', async (t) => {
  const quotaFile = join(mkdtempSync(join(tmpdir(), 'streamdaddy-quota-')), 'quota.json');
  let clock = T0;
  const { fake, adapter } = await listeningTo(t, { quotaFile, now: () => clock });
  fake.hangUp();
  await until(() => at(JSON.parse(readFileSync(quotaFile, 'utf8')), 'used') === 11, 'the count in the file');
  const kept = readFileSync(quotaFile, 'utf8');
  assert.deepEqual(JSON.parse(kept), { day: '2026-12-15', used: 11 });
  assert.doesNotMatch(kept, new RegExp(KEY));
  adapter.stop();

  const again = createYouTubeAdapter({ apiKey: KEY, videoId: 'VID' }, { quotaFile, now: () => clock });
  assert.equal(again.quota().used, 11, 'a restart does not forget what the day has cost');
  // 07:59 UTC on the 16th is still the 15th in California; 08:00 is midnight there.
  clock = Date.parse('2026-12-16T07:59:00.000Z');
  assert.equal(again.quota().used, 11);
  clock = Date.parse('2026-12-16T08:00:00.000Z');
  assert.equal(again.quota().used, 0, 'the quota resets at midnight Pacific time');

  writeFileSync(quotaFile, '{"day":"2026-12-16","used":"lots"}');
  assert.equal(createYouTubeAdapter({ apiKey: KEY, videoId: 'VID' }, { quotaFile, now: () => clock }).quota().used, 0, 'a damaged file is ignored');
});

test('YouTube quota: the Pacific day, and what listening for a while costs', () => {
  assert.equal(quotaDay(Date.parse('2026-07-01T06:59:00.000Z')), '2026-06-30', 'summer time: midnight is 07:00 UTC');
  assert.equal(quotaDay(Date.parse('2026-07-01T07:00:00.000Z')), '2026-07-01');
  // A connection lasts about 10 seconds and costs 5 units.
  assert.equal(unitsFor(30), 15);
  assert.equal(unitsFor(31), 20);
  assert.equal(unitsFor(60, 5_000), 60, 'the old reads');
});

// --- the stream's link: set and changed while the game runs ---

/** The real adapter with no stream yet, against the stand-in. `paste` is what the server does with a new link. */
const withoutStream = async (t: TestContext) => {
  const fake = await startFakeYouTube();
  const messages: ChatMessage[] = [], statuses: ChatStatus[] = [];
  const adapter = createYouTubeAdapter({ apiKey: KEY }, { apiUrl: fake.apiUrl, sleep: () => new Promise((resolve) => setTimeout(resolve, 1)) });
  t.after(() => { adapter.stop(); fake.close(); });
  const start = () => adapter.start((message) => messages.push(message), (status) => statuses.push(status));
  const paste = (videoId: string | null): void | Promise<void> => { adapter.setVideo(videoId); return start(); };
  await start();
  return { fake, adapter, messages, statuses, paste };
};

test('YouTube adapter with no stream link yet: it is off, asks YouTube nothing and waits for a link', async (t) => {
  const { fake, adapter, statuses, paste } = await withoutStream(t);
  assert.equal(adapter.video, null);
  assert.deepEqual(statuses, [{ status: 'off', detail: 'no stream link yet' }]);
  adapter.setListening?.(true);
  await adapter.flush();
  assert.equal(fake.requests.length, 0);
  // The link comes while a round is open: the chat is read at once.
  await paste('FIRSTVIDEO1');
  assert.equal(adapter.video, 'FIRSTVIDEO1');
  assert.equal(statuses.at(-1)?.status, 'connected');
  assert.equal(fake.requests[0]?.params.id, 'FIRSTVIDEO1');
  await until(() => fake.open === 1, 'the connection');
});

test('YouTube adapter: a new link replaces the old stream, and what the old one answers late is ignored', async (t) => {
  const { fake, adapter, messages, statuses, paste } = await withoutStream(t);
  adapter.setListening?.(true);
  await paste('FIRSTVIDEO1');
  await until(() => fake.open === 1, 'the first connection');
  fake.videos.set('ENDEDVIDEO1', { liveStreamingDetails: { actualEndTime: '2026-12-14T10:00:00Z' } });
  // Two links, one right after the other: only the last one counts, whichever is answered last.
  await Promise.all([paste('ENDEDVIDEO1'), paste('SECONDVIDEO')]);
  await until(() => fake.open === 1 && fake.reads.length === 2, 'the old connection closed and a new one open');
  assert.equal(statuses.at(-1)?.status, 'connected');
  fake.say('Ada', '!join', Date.now() + 1_000);
  await until(() => messages.length > 0, 'the message');
  await pause();
  assert.equal(messages.length, 1, 'read once, not by both');

  await paste(null);
  assert.deepEqual(statuses.at(-1), { status: 'off', detail: 'no stream link yet' });
  await until(() => fake.open === 0, 'the connection to be closed');
});

test('YouTube adapter: why a stream has no chat, in words that say what to do', async (t) => {
  const { fake, adapter, statuses, paste } = await withoutStream(t);
  fake.videos.set('ENDEDVIDEO1', { liveStreamingDetails: { actualStartTime: '2026-12-14T09:00:00Z', actualEndTime: '2026-12-14T10:00:00Z' } });
  fake.videos.set('NOTLIVEYET1', { liveStreamingDetails: { scheduledStartTime: '2026-12-16T10:00:00Z' } });
  fake.videos.set('JUSTAVIDEO1', {});
  fake.videos.set('NOSUCHVIDEO', null);
  for (const [id, said] of [
    ['ENDEDVIDEO1', /stream has ended\. Paste the link of the new one/],
    ['NOTLIVEYET1', /not live yet, or its chat is off/],
    ['JUSTAVIDEO1', /not a live stream/],
    ['NOSUCHVIDEO', /no video|found no/i],
  ] as const) {
    await paste(id);
    assert.equal(statuses.at(-1)?.status, 'error', id);
    assert.match(detailOf(statuses), said);
  }
  // The same link again is how the streamer tries again, once live.
  fake.videos.delete('NOTLIVEYET1');
  await paste('NOTLIVEYET1');
  assert.equal(statuses.at(-1)?.status, 'connected');
  // After a failure that lasts, such as the end of the stream, a new link starts afresh.
  adapter.setListening?.(true);
  await until(() => fake.open === 1, 'the connection');
  fake.mode = 'ended';
  await until(() => statuses.at(-1)?.status === 'error', 'the end');
  assert.match(detailOf(statuses), /stream has ended\. Paste the link of the new one/);
  fake.mode = 'ok';
  await paste('NEXTSTREAM1');
  await until(() => fake.open === 1, 'the new stream to be read');
  assert.equal(statuses.at(-1)?.status, 'connected');
});

test('YouTube adapter: a key Google does not know is named as the trouble, and is not shown', async () => {
  // The body Google sends: the reason is badRequest, and the details say it is the key.
  const body = { error: { code: 400, message: `API key not valid: ${KEY}`, errors: [{ reason: 'badRequest' }], details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }] } };
  const statuses: ChatStatus[] = [];
  const adapter = createYouTubeAdapter({ apiKey: KEY, videoId: 'VID' }, { fetch: async () => json(body, 400) });
  await adapter.start(() => {}, (status) => statuses.push(status));
  assert.match(detailOf(statuses), /API key is not valid.*YOUTUBE_API_KEY.*\.env/);
  assert.doesNotMatch(JSON.stringify(statuses), new RegExp(KEY));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSimulator } from '../adapters/simulator.ts';
import { createTwitchAdapter, parseTwitchFrame, type TokenSource } from '../adapters/twitch.ts';
import { at, expected } from '../read.ts';
import type { ChatMessage, ChatStatus, Fetch, RequestOptions } from '../types.ts';

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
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

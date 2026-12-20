import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createSimulator } from '../adapters/simulator.ts';
import { createTwitchAdapter, parseTwitchFrame, type TokenSource, type TwitchConfig, type TwitchDeps } from '../adapters/twitch.ts';
import { at, expected } from '../read.ts';
import { detailOf, json, serviceThatHangs, SHORT_MS, until, WAYS_TO_HANG } from './helpers.ts';
import type { ChatMessage, ChatStatus, Fetch, RequestOptions } from '../types.ts';

/** Everything that was already on its way has happened. */
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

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
const twitchWelcome = (id = 'SESSION1', keepaliveSeconds = 10) => ({
  metadata: { message_id: 'w1', message_type: 'session_welcome', message_timestamp: '2023-07-19T14:56:51.634234626Z' },
  payload: { session: { id, status: 'connected', connected_at: '2023-07-19T14:56:51.616329898Z', keepalive_timeout_seconds: keepaliveSeconds, reconnect_url: null } },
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

/** A connection to Twitch that the test speaks for. */
class FakeSocket {
  onmessage: ((message: { readonly data: unknown }) => void) | undefined;
  onclose: (() => void) | undefined;
  onerror: (() => void) | undefined;
  closed = false;
  readonly url: string;
  constructor(url: string) { this.url = url; }
  close(): void { this.closed = true; }
  receive(frame: unknown): void { this.onmessage?.({ data: JSON.stringify(frame) }); }
  /** Twitch closes it, or the network does. */
  drop(): void { this.closed = true; this.onclose?.(); }
}

interface Call { readonly url: string; readonly options: RequestOptions }
/** What Twitch answers when all is well. */
const usualAnswer = (url: string): Response => {
  if (url.includes('/oauth2/validate')) return json({ client_id: 'CLIENT', login: 'streamer', user_id: '777', scopes: ['user:read:chat'], expires_in: 5000 });
  if (url.includes('/helix/users')) return json({ data: [{ id: '12826', login: 'twitch' }] });
  if (url.includes('/helix/eventsub/subscriptions')) return json({ data: [{ id: 'sub1' }] }, 202);
  throw new Error(`unexpected fetch ${url}`);
};

/**
 * The real adapter, and a Twitch whose answers and connections are the test's. `answer` can step in for the usual
 * answer to a request.
 */
const twitchFor = (t: TestContext, config: TwitchConfig, answer: (url: string, options: RequestOptions) => Response | Promise<Response> | undefined = () => undefined, deps: TwitchDeps = {}) => {
  const calls: Call[] = [], opened: FakeSocket[] = [], messages: ChatMessage[] = [], statuses: ChatStatus[] = [];
  const fetch: Fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return answer(String(url), options) ?? usualAnswer(String(url));
  };
  class WebSocket extends FakeSocket {
    constructor(url: string) { super(url); opened.push(this); }
  }
  const adapter = createTwitchAdapter(config, { fetch, WebSocket, ...deps });
  t.after(() => adapter.stop());
  const socket = (index: number): FakeSocket => expected(opened[index], `connection ${index}`);
  return {
    adapter, opened, messages, statuses, socket,
    start: async (): Promise<void> => adapter.start((message) => messages.push(message), (status) => statuses.push(status)),
    /** Twitch greets the adapter on this connection, and the adapter does what it does then. */
    async welcome(index: number, id?: string, keepaliveSeconds?: number): Promise<void> {
      socket(index).receive(twitchWelcome(id, keepaliveSeconds));
      await flush();
    },
    /** The requests to an address with this in it. */
    callsTo: (part: string): readonly Call[] => calls.filter(({ url }) => url.includes(part)),
  };
};
const SUBSCRIBE = '/eventsub/subscriptions';
const VALIDATE = '/oauth2/validate';

test('Twitch adapter validates the token, subscribes on welcome, then yields chat', async (t) => {
  const { adapter, messages, statuses, socket, start, welcome, callsTo } = twitchFor(t, { accessToken: 'TOKEN', channel: 'twitch' });
  await start();

  assert.equal(socket(0).url, 'wss://eventsub.wss.twitch.tv/ws');
  await welcome(0);

  const subscribe = expected(callsTo(SUBSCRIBE)[0], 'a subscription').options;
  assert.equal(subscribe.method, 'POST');
  assert.equal(subscribe.headers?.['Client-Id'], 'CLIENT');
  assert.equal(subscribe.headers?.Authorization, 'Bearer TOKEN');
  assert.deepEqual(JSON.parse(String(subscribe.body)), {
    type: 'channel.chat.message', version: '1',
    condition: { broadcaster_user_id: '12826', user_id: '777' },
    transport: { method: 'websocket', session_id: 'SESSION1' },
  });
  assert.equal(statuses.at(-1)?.status, 'connected');

  socket(0).receive(twitchChatFrame);
  assert.deepEqual(messages, [{ platform: 'twitch', userId: '141981764', displayName: 'TwitchDev', text: '!join' }]);
  adapter.stop();
  assert.equal(socket(0).closed, true);
});

test('Twitch adapter defaults to the token owner channel', async (t) => {
  const { start, welcome, callsTo } = twitchFor(t, { accessToken: 'TOKEN' });
  await start();
  await welcome(0);
  const body: unknown = JSON.parse(String(callsTo(SUBSCRIBE)[0]?.options.body));
  assert.equal(at(body, 'condition', 'broadcaster_user_id'), '777');
  assert.equal(callsTo('/helix/users').length, 0);
});

test('Twitch adapter follows a reconnect message without subscribing again', async (t) => {
  const { messages, socket, start, welcome, callsTo } = twitchFor(t, { accessToken: 'TOKEN' });
  await start();
  await welcome(0);

  socket(0).receive({ metadata: { message_type: 'session_reconnect' }, payload: { session: { id: 'SESSION1', status: 'reconnecting', reconnect_url: 'wss://eventsub.wss.twitch.tv/ws?again=1' } } });
  assert.equal(socket(1).url, 'wss://eventsub.wss.twitch.tv/ws?again=1');
  assert.equal(socket(0).closed, false);
  await welcome(1);
  assert.equal(socket(0).closed, true);
  assert.equal(callsTo(SUBSCRIBE).length, 1);

  socket(1).receive(twitchChatFrame);
  assert.equal(messages.length, 1);
});

test('Twitch adapter reports a token without the chat scope', async (t) => {
  const { statuses, start } = twitchFor(t, { accessToken: 'TOKEN' }, () => json({ client_id: 'C', login: 's', user_id: '1', scopes: [] }));
  await start();
  assert.equal(statuses.at(-1)?.status, 'error');
  assert.match(detailOf(statuses), /user:read:chat/);
  assert.ok(!JSON.stringify(statuses).includes('TOKEN'));
});

// --- Twitch with a renewable sign-in (the Connect Twitch button) ---

const renewable = (log: string[] = []): TokenSource & { readonly log: readonly string[] } => {
  let token = 'OLD';
  return { log, get: () => token, refresh: async () => { log.push('refresh'); token = 'NEW'; }, identified: ({ login }) => log.push(`login:${login}`) };
};

test('Twitch adapter renews a token that would run out before the next hourly check', async (t) => {
  const tokens = renewable();
  const { start, welcome, callsTo } = twitchFor(t, { tokens }, (url) => (
    url.includes(VALIDATE) ? json({ client_id: 'CLIENT', login: 'streamer', user_id: '777', scopes: ['user:read:chat'], expires_in: 600 }) : undefined
  ));
  await start();
  await welcome(0);
  assert.deepEqual(tokens.log, ['refresh', 'login:streamer']);
  assert.equal(callsTo(SUBSCRIBE)[0]?.options.headers?.Authorization, 'Bearer NEW');
});

test('Twitch adapter renews the token when Twitch answers 401, then repeats the request', async (t) => {
  const tokens = renewable();
  const { statuses, start, welcome } = twitchFor(t, { tokens }, (url, { headers }) => (
    url.includes(SUBSCRIBE) && headers?.Authorization === 'Bearer OLD' ? json({}, 401) : undefined
  ));
  await start();
  await welcome(0);
  await flush();
  assert.ok(tokens.log.includes('refresh'));
  assert.equal(statuses.at(-1)?.status, 'connected');
});

test('Twitch adapter treats a network failure as temporary and does not show the raw error', async (t) => {
  const { statuses, start } = twitchFor(t, { tokens: renewable() }, () => { throw new TypeError('fetch failed: secret-looking detail'); });
  await start();
  assert.equal(statuses.at(-1)?.status, 'connecting');
  assert.match(detailOf(statuses), /could not reach twitch/i);
  assert.ok(!JSON.stringify(statuses).includes('secret-looking'));
});

test('Twitch adapter with a pasted token reports a rejected token and stops', async (t) => {
  const { statuses, start } = twitchFor(t, { accessToken: 'TOKEN' }, () => json({}, 401));
  await start();
  assert.equal(statuses.at(-1)?.status, 'error');
  assert.match(detailOf(statuses), /rejected the access token/);
});

test('Twitch adapter checks the sign-in and subscribes again when the subscription loses its token', async (t) => {
  const { opened, statuses, socket, start, welcome, callsTo } = twitchFor(t, { tokens: renewable() });
  await start();
  await welcome(0);
  socket(0).receive({ metadata: { message_type: 'revocation' }, payload: { subscription: { status: 'authorization_revoked' } } });
  await flush();
  assert.equal(socket(0).closed, true);
  assert.equal(opened.length, 2);
  await welcome(1, 'SESSION2');
  assert.equal(callsTo(SUBSCRIBE).length, 2);
  assert.equal(statuses.at(-1)?.status, 'connected');
  // A second revocation straight away is not chased in a loop.
  socket(1).receive({ metadata: { message_type: 'revocation' }, payload: { subscription: { status: 'authorization_revoked' } } });
  await flush();
  assert.equal(statuses.at(-1)?.status, 'error');
});

test('Twitch adapter can be stopped and started again', async (t) => {
  const { adapter, statuses, start, welcome } = twitchFor(t, { tokens: renewable() });
  await start();
  adapter.stop();
  await start();
  await welcome(1);
  assert.equal(statuses.at(-1)?.status, 'connected');
});

// --- when Twitch goes away: the clock is the test's ---

const SECOND = 1_000;
const HOUR = 3_600 * SECOND;
/** Twitch says something at least every 10 seconds, as its welcome here promises. The adapter allows 5 seconds more. */
const SILENCE_MS = 15 * SECOND;
const KEEPALIVE = { metadata: { message_type: 'session_keepalive' }, payload: {} };
const LOST = { status: 'connecting', detail: 'connection lost, retrying' };
const UNREACHABLE = { status: 'connecting', detail: 'Could not reach Twitch. Trying again.' };

/** Connected to a Twitch that can go away: `network.isUp` says whether it can be reached. */
const connectedToTwitch = async (t: TestContext, config: TwitchConfig = { accessToken: 'TOKEN' }) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  const network = { isUp: true, isSignedIn: true };
  const made = twitchFor(t, config, (url) => {
    if (!network.isUp) throw new TypeError('fetch failed');
    return url.includes(VALIDATE) && !network.isSignedIn ? json({}, 401) : undefined;
  });
  await made.start();
  await made.welcome(0);
  assert.deepEqual(made.statuses.at(-1), { status: 'connected', detail: '#streamer' });
  const pass = async (ms: number): Promise<void> => { t.mock.timers.tick(ms); await flush(); };
  return {
    ...made,
    network,
    pass,
    /** Lets this much time go by with Twitch saying now and then that it is still there. */
    async passOnline(ms: number): Promise<void> {
      for (let left = ms; left > 0; left -= 10 * SECOND) {
        made.socket(0).receive(KEEPALIVE);
        await pass(Math.min(left, 10 * SECOND));
      }
    },
  };
};

test('Twitch closes the connection: the dashboard is told, a second later it is opened again, and chat goes on', async (t) => {
  const { opened, messages, statuses, socket, welcome, pass } = await connectedToTwitch(t);
  socket(0).drop();
  assert.deepEqual(statuses.at(-1), LOST);
  await pass(SECOND - 1);
  assert.equal(opened.length, 1, 'not before the second is over');
  await pass(1);
  assert.equal(opened.length, 2);
  await welcome(1, 'SESSION2');
  assert.deepEqual(statuses.at(-1), { status: 'connected', detail: '#streamer' });
  socket(1).receive(twitchChatFrame);
  assert.deepEqual(messages.map(({ text }) => text), ['!join']);
});

test('Twitch goes silent: after 15 seconds the connection counts as lost, and a new one is opened', async (t) => {
  const { opened, statuses, socket, welcome, pass } = await connectedToTwitch(t);
  await pass(SILENCE_MS - 1);
  assert.equal(statuses.at(-1)?.status, 'connected');
  await pass(1);
  assert.deepEqual(statuses.at(-1), LOST);
  assert.equal(socket(0).closed, true, 'the old one is let go');
  await pass(SECOND);
  assert.equal(opened.length, 2);
  await welcome(1, 'SESSION2');
  assert.equal(statuses.at(-1)?.status, 'connected');
});

test('a quiet chat is not a silent Twitch: its sign of life every 10 seconds is enough', async (t) => {
  const { opened, statuses, passOnline } = await connectedToTwitch(t);
  await passOnline(5 * 60 * SECOND);
  assert.equal(opened.length, 1);
  assert.equal(statuses.at(-1)?.status, 'connected');
});

test('Twitch cannot be reached three times in a row: the pauses grow, and once it answers chat is connected', async (t) => {
  const { network, opened, statuses, socket, welcome, callsTo, pass } = await connectedToTwitch(t);
  network.isUp = false;
  socket(0).drop();
  const before = callsTo(VALIDATE).length;
  for (const [tries, seconds] of [[1, 1], [2, 2], [3, 4]] as const) {
    await pass(seconds * SECOND - 1);
    assert.equal(callsTo(VALIDATE).length, before + tries - 1, `try ${tries} waits for ${seconds} s`);
    await pass(1);
    assert.equal(callsTo(VALIDATE).length, before + tries, `try ${tries} comes after ${seconds} s`);
    assert.deepEqual(statuses.at(-1), UNREACHABLE);
  }
  assert.equal(opened.length, 1, 'no connection is opened without a checked sign-in');
  network.isUp = true;
  await pass(8 * SECOND - 1);
  assert.equal(opened.length, 1);
  await pass(1);
  await welcome(1, 'SESSION2');
  assert.equal(statuses.at(-1)?.status, 'connected');
  // The next trouble starts from the shortest pause again.
  socket(1).drop();
  await pass(SECOND);
  assert.equal(opened.length, 3);
});

type Connected = Awaited<ReturnType<typeof connectedToTwitch>>;
const waysToLoseTwitch: readonly (readonly [what: string, lose: (chat: Connected) => void | Promise<void>])[] = [
  ['closes the connection', ({ socket }) => socket(0).drop()],
  ['goes silent', ({ pass }) => pass(SILENCE_MS)],
  ['takes the subscription back', ({ socket }) => socket(0).receive({ metadata: { message_type: 'revocation' }, payload: { subscription: { status: 'authorization_revoked' } } })],
];
for (const [what, lose] of waysToLoseTwitch) {
  test(`Twitch ${what} and cannot be reached: the tries come 1, 3, 7 and 15 seconds later`, async (t) => {
    const chat = await connectedToTwitch(t, { tokens: renewable() });
    chat.network.isUp = false;
    await lose(chat);
    await flush();
    assert.equal(chat.statuses.at(-1)?.status, 'connecting');
    const tries: number[] = [];
    for (let second = 1; second <= 30; second++) {
      const before = chat.callsTo(VALIDATE).length;
      await chat.pass(SECOND);
      if (chat.callsTo(VALIDATE).length > before) tries.push(second);
    }
    assert.deepEqual(tries, [1, 3, 7, 15]);
  });
}

test('a connection that came back is watched too: 15 seconds of silence, and it counts as lost', async (t) => {
  const { opened, statuses, socket, welcome, pass } = await connectedToTwitch(t);
  socket(0).drop();
  await pass(SECOND);
  await welcome(1, 'SESSION2');
  await pass(SILENCE_MS - 1);
  assert.equal(statuses.at(-1)?.status, 'connected');
  await pass(1);
  assert.deepEqual(statuses.at(-1), LOST);
  assert.equal(socket(1).closed, true);
  await pass(SECOND);
  assert.equal(opened.length, 3);
});

test('Twitch cannot be reached when the game starts: it goes on trying, and never waits for more than 30 seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  const { statuses, start, callsTo } = twitchFor(t, { accessToken: 'TOKEN' }, () => { throw new TypeError('fetch failed'); });
  await start();
  for (const [index, seconds] of [1, 2, 4, 8, 16, 30, 30].entries()) {
    t.mock.timers.tick(seconds * SECOND - 1);
    await flush();
    assert.equal(callsTo(VALIDATE).length, index + 1, `not before ${seconds} s`);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(callsTo(VALIDATE).length, index + 2, `after ${seconds} s`);
  }
  assert.deepEqual(statuses.at(-1), UNREACHABLE);
});

test('the sign-in is checked every hour, as Twitch asks for, and chat goes on meanwhile', async (t) => {
  const { opened, statuses, callsTo, passOnline } = await connectedToTwitch(t);
  for (const hours of [1, 2]) {
    await passOnline(HOUR - SECOND);
    assert.equal(callsTo(VALIDATE).length, hours, 'not before the hour is over');
    await passOnline(SECOND);
    assert.equal(callsTo(VALIDATE).length, hours + 1, `after ${hours} h`);
  }
  assert.equal(opened.length, 1);
  assert.equal(statuses.at(-1)?.status, 'connected');
});

test('an hourly check that finds the sign-in gone ends the chat and says so', async (t) => {
  const { network, statuses, socket, passOnline } = await connectedToTwitch(t);
  network.isSignedIn = false;
  await passOnline(HOUR);
  assert.deepEqual(statuses.at(-1), { status: 'error', detail: 'Twitch rejected the access token (expired or invalid).' });
  assert.equal(socket(0).closed, true);
});

test('an hourly check that cannot reach Twitch changes nothing, and the next hour it is made again', async (t) => {
  const { network, opened, statuses, callsTo, passOnline } = await connectedToTwitch(t);
  network.isUp = false;
  await passOnline(HOUR);
  assert.equal(callsTo(VALIDATE).length, 2);
  assert.deepEqual(statuses.at(-1), { status: 'connected', detail: '#streamer' });
  network.isUp = true;
  await passOnline(HOUR);
  assert.equal(callsTo(VALIDATE).length, 3);
  assert.equal(opened.length, 1);
});

test('a chat that was stopped asks Twitch nothing more: no new connection and no hourly check', async (t) => {
  const { adapter, opened, socket, callsTo, pass } = await connectedToTwitch(t);
  adapter.stop();
  socket(0).drop();
  await pass(2 * HOUR);
  assert.equal(opened.length, 1);
  assert.equal(callsTo(VALIDATE).length, 1);
});

// --- when Twitch takes a request and then hangs ---

const USERS = '/helix/users';

/** The chat of another channel, so that all three requests are made, with a short limit and a Twitch that hangs at `stuck.at`. */
const twitchStuckAt = async (t: TestContext, part: string, status?: number, config: TwitchConfig = { accessToken: 'TOKEN', channel: 'twitch' }) => {
  const stuck = { at: part };
  const { network, fetchOr } = await serviceThatHangs(t, status);
  network.hangs = true;
  const hang = fetchOr<Response>(async () => { throw new Error('it hangs all the time'); });
  return { ...twitchFor(t, config, (url, options) => (stuck.at && url.includes(stuck.at) ? hang(url, options) : undefined), { limitMs: SHORT_MS }), stuck };
};

for (const [what, status] of WAYS_TO_HANG) {
  for (const [request, part] of [['the check of the sign-in', VALIDATE], ['the search for the channel', USERS]] as const) {
    test(`Twitch ${what} at ${request}: the dashboard is told, and the next try gets through`, async (t) => {
      const { opened, statuses, stuck, start, welcome } = await twitchStuckAt(t, part, status);
      void start();
      await until(() => statuses.length > 1, 'word of the trouble');
      assert.deepEqual(statuses.at(-1), UNREACHABLE);
      assert.equal(opened.length, 0);
      stuck.at = '';
      await until(() => opened.length === 1, 'a connection');
      await welcome(0);
      assert.deepEqual(statuses.at(-1), { status: 'connected', detail: '#twitch' });
    });
  }
}

test('Twitch never answers when the chat is subscribed to: the connection is given up and the next one gets through', async (t) => {
  const { opened, statuses, stuck, socket, start, welcome, callsTo } = await twitchStuckAt(t, SUBSCRIBE);
  await start();
  await welcome(0);
  await until(() => socket(0).closed, 'the end of the connection');
  assert.deepEqual(statuses.at(-1), UNREACHABLE);
  stuck.at = '';
  await until(() => opened.length === 2, 'a new connection');
  await welcome(1, 'SESSION2');
  assert.equal(callsTo(SUBSCRIBE).length, 2);
  assert.deepEqual(statuses.at(-1), { status: 'connected', detail: '#twitch' });
});

// Here the streamer disconnects and connects again. Twitch closing a connection that nothing is subscribed to, which it
// does after about as long as the limit, leads to the same.
test('a subscription that hangs on a connection that is gone does not take the new connection with it', async (t) => {
  const { adapter, opened, statuses, stuck, socket, start, welcome, callsTo } = await twitchStuckAt(t, SUBSCRIBE);
  await start();
  await welcome(0);
  stuck.at = '';
  adapter.stop();
  await start();
  await welcome(1, 'SESSION2');
  const { signal } = expected(callsTo(SUBSCRIBE)[0], 'the first subscription').options;
  await until(() => expected(signal, 'a limit').aborted, 'the limit');
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  assert.equal(socket(1).closed, false);
  assert.equal(opened.length, 2);
  assert.deepEqual(statuses.at(-1), { status: 'connected', detail: '#twitch' });
});

test('the limit is for requests: a chat that is connected stays connected when it is long over', async (t) => {
  const { messages, statuses, socket, start, welcome, callsTo } = await twitchStuckAt(t, '');
  await start();
  await welcome(0);
  const { signal } = expected(callsTo(SUBSCRIBE)[0], 'the subscription').options;
  await until(() => expected(signal, 'a limit').aborted, 'the limit');
  socket(0).receive(twitchChatFrame);
  assert.equal(socket(0).closed, false);
  assert.equal(statuses.at(-1)?.status, 'connected');
  assert.equal(messages.length, 1);
});

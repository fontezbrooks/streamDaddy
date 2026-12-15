import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSimulator } from '../adapters/simulator.js';
import { createTwitchAdapter, parseTwitchFrame } from '../adapters/twitch.js';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createYouTubeAdapter, parseYouTubeItem, unitsFor, quotaDay } from '../adapters/youtube.js';
import { startFakeYouTube, steppedSleep } from '../dev/fake-youtube.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));
/** Long enough for a request to the stand-in to have been made, if one was going to be. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 40));
const until = async (check, what) => {
  for (let i = 0; i < 400; i++) {
    try { if (check()) return; } catch { /* not there yet */ }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${what}`);
};
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });

// --- simulator ---

test('simulator sends !join from distinct fake chatters', () => {
  const sim = createSimulator();
  const seen = [];
  sim.start((m) => seen.push(m));
  sim.join(5);
  sim.join(2);
  assert.equal(seen.length, 7);
  assert.equal(new Set(seen.map((m) => m.userId)).size, 7);
  assert.ok(seen.every((m) => m.platform === 'sim' && m.text === '!join' && m.displayName));
});

test('simulator can say anything as a named chatter', () => {
  const sim = createSimulator();
  const seen = [];
  sim.start((m) => seen.push(m));
  sim.say('<b>Mallory</b>', 'hello');
  assert.deepEqual(seen, [{ platform: 'sim', userId: '<b>mallory</b>', displayName: '<b>Mallory</b>', text: 'hello' }]);
});

test('simulator chatters can be put on a side, and the ones it made can cast fake votes', () => {
  const sim = createSimulator();
  const seen = [];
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
  const seen = [];
  sim.start((m) => seen.push(m));
  for (let i = 0; i < 5; i++) sim.join(50, 'twitch');
  seen.length = 0;
  sim.vote();
  assert.equal(seen.length, 100);
  assert.equal(seen.at(-1).userId, 'fake-249');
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
  static opened = [];
  constructor(url) { this.url = url; this.closed = false; FakeSocket.opened.push(this); }
  close() { this.closed = true; }
  receive(frame) { this.onmessage?.({ data: JSON.stringify(frame) }); }
}

const twitchFetch = (calls) => async (url, options = {}) => {
  calls.push({ url: String(url), options });
  if (String(url).includes('/oauth2/validate')) return json({ client_id: 'CLIENT', login: 'streamer', user_id: '777', scopes: ['user:read:chat'], expires_in: 5000 });
  if (String(url).includes('/helix/users')) return json({ data: [{ id: '12826', login: 'twitch' }] });
  if (String(url).includes('/helix/eventsub/subscriptions')) return json({ data: [{ id: 'sub1' }] }, 202);
  throw new Error(`unexpected fetch ${url}`);
};

test('Twitch adapter validates the token, subscribes on welcome, then yields chat', async () => {
  FakeSocket.opened = [];
  const calls = [], messages = [], statuses = [];
  const adapter = createTwitchAdapter({ accessToken: 'TOKEN', channel: 'twitch' }, { fetch: twitchFetch(calls), WebSocket: FakeSocket });
  await adapter.start((m) => messages.push(m), (s) => statuses.push(s.status));

  assert.equal(FakeSocket.opened[0].url, 'wss://eventsub.wss.twitch.tv/ws');
  FakeSocket.opened[0].receive(twitchWelcome());
  await flush();

  const subscribe = calls.find((c) => c.url.includes('/eventsub/subscriptions'));
  assert.equal(subscribe.options.method, 'POST');
  assert.equal(subscribe.options.headers['Client-Id'], 'CLIENT');
  assert.equal(subscribe.options.headers.Authorization, 'Bearer TOKEN');
  assert.deepEqual(JSON.parse(subscribe.options.body), {
    type: 'channel.chat.message', version: '1',
    condition: { broadcaster_user_id: '12826', user_id: '777' },
    transport: { method: 'websocket', session_id: 'SESSION1' },
  });
  assert.equal(statuses.at(-1), 'connected');

  FakeSocket.opened[0].receive(twitchChatFrame);
  assert.deepEqual(messages, [{ platform: 'twitch', userId: '141981764', displayName: 'TwitchDev', text: '!join' }]);
  adapter.stop();
  assert.equal(FakeSocket.opened[0].closed, true);
});

test('Twitch adapter defaults to the token owner channel', async () => {
  FakeSocket.opened = [];
  const calls = [];
  const adapter = createTwitchAdapter({ accessToken: 'TOKEN' }, { fetch: twitchFetch(calls), WebSocket: FakeSocket });
  await adapter.start(() => {}, () => {});
  FakeSocket.opened[0].receive(twitchWelcome());
  await flush();
  const body = JSON.parse(calls.find((c) => c.url.includes('/eventsub/subscriptions')).options.body);
  assert.equal(body.condition.broadcaster_user_id, '777');
  assert.ok(!calls.some((c) => c.url.includes('/helix/users')));
  adapter.stop();
});

test('Twitch adapter follows a reconnect message without subscribing again', async () => {
  FakeSocket.opened = [];
  const calls = [], messages = [];
  const adapter = createTwitchAdapter({ accessToken: 'TOKEN' }, { fetch: twitchFetch(calls), WebSocket: FakeSocket });
  await adapter.start((m) => messages.push(m), () => {});
  const [first] = FakeSocket.opened;
  first.receive(twitchWelcome());
  await flush();

  first.receive({ metadata: { message_type: 'session_reconnect' }, payload: { session: { id: 'SESSION1', status: 'reconnecting', reconnect_url: 'wss://eventsub.wss.twitch.tv/ws?again=1' } } });
  const second = FakeSocket.opened[1];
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
  const statuses = [];
  const fetch = async () => json({ client_id: 'C', login: 's', user_id: '1', scopes: [] });
  const adapter = createTwitchAdapter({ accessToken: 'TOKEN' }, { fetch, WebSocket: FakeSocket });
  await adapter.start(() => {}, (s) => statuses.push(s));
  assert.equal(statuses.at(-1).status, 'error');
  assert.match(statuses.at(-1).detail, /user:read:chat/);
  assert.ok(!JSON.stringify(statuses).includes('TOKEN'));
});

// --- Twitch with a renewable sign-in (the Connect Twitch button) ---

const renewable = (log = []) => {
  let token = 'OLD';
  return { log, get: () => token, refresh: async () => { log.push('refresh'); token = 'NEW'; }, identified: ({ login }) => log.push(`login:${login}`) };
};

test('Twitch adapter renews a token that would run out before the next hourly check', async () => {
  FakeSocket.opened = [];
  const calls = [], tokens = renewable();
  const fetch = async (url, options = {}) => {
    if (String(url).includes('/oauth2/validate')) return json({ client_id: 'CLIENT', login: 'streamer', user_id: '777', scopes: ['user:read:chat'], expires_in: 600 });
    return twitchFetch(calls)(url, options);
  };
  const adapter = createTwitchAdapter({ tokens }, { fetch, WebSocket: FakeSocket });
  await adapter.start(() => {}, () => {});
  FakeSocket.opened[0].receive(twitchWelcome());
  await flush();
  assert.deepEqual(tokens.log, ['refresh', 'login:streamer']);
  assert.equal(calls.find((c) => c.url.includes('/eventsub/subscriptions')).options.headers.Authorization, 'Bearer NEW');
  adapter.stop();
});

test('Twitch adapter renews the token when Twitch answers 401, then repeats the request', async () => {
  FakeSocket.opened = [];
  const calls = [], tokens = renewable();
  const fetch = async (url, options = {}) => {
    if (String(url).includes('/eventsub/subscriptions') && options.headers.Authorization === 'Bearer OLD') { calls.push({ url: 'rejected' }); return json({}, 401); }
    return twitchFetch(calls)(url, options);
  };
  const statuses = [];
  const adapter = createTwitchAdapter({ tokens }, { fetch, WebSocket: FakeSocket });
  await adapter.start(() => {}, (s) => statuses.push(s.status));
  FakeSocket.opened[0].receive(twitchWelcome());
  await flush();
  await flush();
  assert.ok(tokens.log.includes('refresh'));
  assert.equal(statuses.at(-1), 'connected');
  adapter.stop();
});

test('Twitch adapter treats a network failure as temporary and does not show the raw error', async () => {
  const statuses = [];
  const fetch = async () => { throw new TypeError('fetch failed: secret-looking detail'); };
  const adapter = createTwitchAdapter({ tokens: renewable() }, { fetch, WebSocket: FakeSocket });
  await adapter.start(() => {}, (s) => statuses.push(s));
  assert.equal(statuses.at(-1).status, 'connecting');
  assert.match(statuses.at(-1).detail, /could not reach twitch/i);
  assert.ok(!JSON.stringify(statuses).includes('secret-looking'));
  adapter.stop();
});

test('Twitch adapter with a pasted token reports a rejected token and stops', async () => {
  const statuses = [];
  const adapter = createTwitchAdapter({ accessToken: 'TOKEN' }, { fetch: async () => json({}, 401), WebSocket: FakeSocket });
  await adapter.start(() => {}, (s) => statuses.push(s));
  assert.equal(statuses.at(-1).status, 'error');
  assert.match(statuses.at(-1).detail, /rejected the access token/);
});

test('Twitch adapter checks the sign-in and subscribes again when the subscription loses its token', async () => {
  FakeSocket.opened = [];
  const calls = [], statuses = [];
  const adapter = createTwitchAdapter({ tokens: renewable() }, { fetch: twitchFetch(calls), WebSocket: FakeSocket });
  await adapter.start(() => {}, (s) => statuses.push(s.status));
  FakeSocket.opened[0].receive(twitchWelcome());
  await flush();
  FakeSocket.opened[0].receive({ metadata: { message_type: 'revocation' }, payload: { subscription: { status: 'authorization_revoked' } } });
  await flush();
  assert.equal(FakeSocket.opened[0].closed, true);
  assert.equal(FakeSocket.opened.length, 2);
  FakeSocket.opened[1].receive(twitchWelcome('SESSION2'));
  await flush();
  assert.equal(calls.filter((c) => c.url.includes('/eventsub/subscriptions')).length, 2);
  assert.equal(statuses.at(-1), 'connected');
  // A second revocation straight away is not chased in a loop.
  FakeSocket.opened[1].receive({ metadata: { message_type: 'revocation' }, payload: { subscription: { status: 'authorization_revoked' } } });
  await flush();
  assert.equal(statuses.at(-1), 'error');
});

test('Twitch adapter can be stopped and started again', async () => {
  FakeSocket.opened = [];
  const statuses = [];
  const adapter = createTwitchAdapter({ tokens: renewable() }, { fetch: twitchFetch([]), WebSocket: FakeSocket });
  await adapter.start(() => {}, () => {});
  adapter.stop();
  await adapter.start(() => {}, (s) => statuses.push(s.status));
  FakeSocket.opened[1].receive(twitchWelcome());
  await flush();
  assert.equal(statuses.at(-1), 'connected');
  adapter.stop();
});

// --- YouTube: items follow the LiveChatMessage resource ---

const ytItem = (overrides = {}) => ({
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

test('YouTube adapter polls only while listening and skips chat history', async () => {
  const calls = [], messages = [], statuses = [];
  const pages = [
    { pollingIntervalMillis: 1, nextPageToken: 'P2', items: [
      ytItem({ snippet: { publishedAt: '2026-12-14T09:59:00.000Z' }, authorDetails: { channelId: 'UCold', displayName: 'Old' } }),
      ytItem(),
    ] },
    { pollingIntervalMillis: 1, nextPageToken: 'P3', items: [ytItem({ authorDetails: { channelId: 'UCnew', displayName: 'Bea' } })] },
  ];
  let adapter;
  const fetch = async (url) => {
    const u = new URL(url);
    calls.push(u);
    if (u.pathname.endsWith('/videos')) return json({ items: [{ liveStreamingDetails: { activeLiveChatId: 'CHAT' } }] });
    const page = pages.shift();
    if (!pages.length) adapter.setListening(false);
    return json(page);
  };
  adapter = createYouTubeAdapter({ apiKey: 'KEY', videoId: 'VID' }, { fetch, now: () => Date.parse('2026-12-14T10:00:00.000Z'), sleep: async () => {} });
  await adapter.start((m) => messages.push(m), (s) => statuses.push(s.status));
  assert.equal(calls.length, 1, 'no chat polling before joining opens');
  assert.equal(calls[0].searchParams.get('id'), 'VID');

  await adapter.setListening(true);
  assert.deepEqual(messages.map((m) => m.displayName), ['Ada', 'Bea']);
  const polls = calls.slice(1);
  assert.equal(polls.length, 2);
  assert.equal(polls[0].pathname, '/youtube/v3/liveChat/messages');
  assert.equal(polls[0].searchParams.get('liveChatId'), 'CHAT');
  assert.equal(polls[0].searchParams.get('part'), 'snippet,authorDetails');
  assert.equal(polls[0].searchParams.get('pageToken'), null);
  assert.equal(polls[1].searchParams.get('pageToken'), 'P2');
  assert.ok(statuses.includes('connected'));
});

test('YouTube adapter reports a video with no live chat, without leaking the key', async () => {
  const statuses = [];
  const fetch = async () => json({ items: [{ liveStreamingDetails: {} }] });
  const adapter = createYouTubeAdapter({ apiKey: 'SECRETKEY', videoId: 'VID' }, { fetch });
  await adapter.start(() => {}, (s) => statuses.push(s));
  assert.equal(statuses.at(-1).status, 'error');
  assert.ok(!JSON.stringify(statuses).includes('SECRETKEY'));
});

test('YouTube quota: how many hours the free 10,000 units last', async () => {
  const { quotaHours } = await import('../adapters/youtube.js');
  // 5 units a read, a read every 5 seconds while joining is open.
  assert.equal(quotaHours(60, 60).toFixed(2), '2.78'); // joining never closes
  assert.equal(quotaHours(60, 130).toFixed(1), '6.0'); // 1 min joining, 1 min round, 10 s winner
  assert.equal(quotaHours(60, 370).toFixed(1), '17.1'); // 5 minute rounds
});

// --- YouTube against the local stand-in for its API (shared/dev/fake-youtube.js) ---

const KEY = 'SECRETKEY';
const T0 = Date.parse('2026-12-15T18:00:00.000Z');

/** The real adapter reading the stand-in, started and listening. The test moves each read on with `step()`. */
const listeningTo = async (t, deps = {}) => {
  const fake = await startFakeYouTube();
  t.after(() => fake.close());
  const stepped = steppedSleep();
  const messages = [], statuses = [];
  const adapter = createYouTubeAdapter({ apiKey: KEY, videoId: 'VID' }, { apiUrl: fake.apiUrl, sleep: stepped.sleep, now: () => T0, ...deps });
  t.after(() => adapter.stop());
  await adapter.start((message) => messages.push(message), (status) => statuses.push(status));
  adapter.setListening(true);
  await stepped.asleep();
  return { fake, adapter, messages, statuses, ...stepped };
};
const texts = (messages) => messages.map((message) => `${message.displayName} ${message.text}`);

test('YouTube adapter keeps reading while it is listening, and each message carries its send time', async (t) => {
  const { fake, adapter, messages, step, release } = await listeningTo(t);
  assert.equal(fake.reads.length, 1, 'the first read is at once');
  fake.say('Ada', '!join', T0 + 1_000);
  await step();
  fake.say('Ada', '!rock', T0 + 31_000);
  fake.say('Bea', '!paper', T0 + 32_000);
  await step();
  assert.deepEqual(texts(messages), ['Ada !join', 'Ada !rock', 'Bea !paper']);
  assert.deepEqual(messages.map((message) => message.sentAt), [T0 + 1_000, T0 + 31_000, T0 + 32_000]);
  assert.deepEqual(fake.reads.map((read) => read.params.pageToken), [undefined, '0', '1'], 'each read asks only for what is new');
  assert.ok(fake.reads.every((read) => read.params.maxResults === '2000'), 'the biggest page, so one read is always enough');

  adapter.setListening(false);
  release();
  await pause();
  assert.equal(fake.reads.length, 3, 'no reading once listening stops');
});

test('YouTube adapter: the read after the lock waits for a read that started after it was asked for', async (t) => {
  const { fake, adapter, messages, step } = await listeningTo(t);
  let isDone = false;
  const last = adapter.flush().then(() => { isDone = true; });
  // Typed in time, delivered late: YouTube lists it only now, with the earlier send time.
  fake.say('Cy', '!scissors', T0 + 500);
  await flush();
  assert.equal(isDone, false, 'the reads before it was asked for do not count');
  await step();
  await last;
  assert.deepEqual(texts(messages), ['Cy !scissors']);
  assert.equal(messages[0].sentAt, T0 + 500);
  assert.equal(fake.reads.length, 2, 'one more read, not more');
});

test('YouTube adapter: the read after the lock does not hang when nothing is being read', async (t) => {
  const { fake, adapter, release } = await listeningTo(t);
  adapter.setListening(false);
  await adapter.flush();
  adapter.setListening(true);
  await until(() => fake.reads.length === 2, 'the first read of the new listening');
  await pause();
  fake.mode = 'quota';
  const last = adapter.flush();
  release();
  await last;
});

for (const [mode, said] of [['ended', /stream has ended/], ['offline', /stream has ended/], ['quota', /daily allowance is used up.*midnight Pacific/]]) {
  test(`YouTube adapter, ${mode}: says so, stops reading and never shows the key`, async (t) => {
    const { fake, adapter, messages, statuses, release } = await listeningTo(t);
    fake.say('Ada', '!rock', T0 + 1_000);
    fake.mode = mode;
    release();
    await until(() => statuses.at(-1).status === 'error', 'the error');
    assert.match(statuses.at(-1).detail, said);
    assert.doesNotMatch(JSON.stringify(statuses), new RegExp(KEY));
    // A stream that went offline still hands over the page it came with.
    assert.deepEqual(texts(messages), mode === 'offline' ? ['Ada !rock'] : []);
    const reads = fake.reads.length;
    fake.mode = 'ok';
    release();
    await pause();
    assert.equal(fake.reads.length, reads, 'it does not keep asking: every request costs quota');
    await adapter.flush();
    adapter.setListening(false);
    assert.equal(statuses.at(-1).status, 'error', 'and it stays an error after the match: the next match is played without YouTube chat');
    // Another match, or a Trapdoors round, opens. Asking again would be charged, and the answer would be the same.
    adapter.setListening(true);
    await pause();
    assert.equal(fake.reads.length, reads, 'not asked again until the server is restarted');
    assert.equal(statuses.at(-1).status, 'error');
    await adapter.flush();
  });
}

test('YouTube adapter: a failure that may pass is forgotten when listening stops, so the next match tries YouTube chat again', async (t) => {
  const { fake, adapter, messages, statuses, step } = await listeningTo(t);
  fake.mode = 'network';
  await step();
  assert.equal(statuses.at(-1).status, 'error');
  adapter.setListening(false);
  assert.deepEqual(statuses.at(-1), { status: 'connected', detail: 'the last read failed; chat is read again when the next match opens' });
  fake.mode = 'ok';
  const reads = fake.reads.length;
  adapter.setListening(true);
  await until(() => fake.reads.length === reads + 1, 'the first read of the next match');
  await pause();
  fake.say('Ada', '!join', T0 + 1_000);
  await step();
  assert.deepEqual(texts(messages), ['Ada !join']);
  assert.equal(statuses.at(-1).status, 'connected');
});

for (const mode of ['network', 'down']) {
  test(`YouTube adapter, ${mode}: says so, tries again, and carries on where it was`, async (t) => {
    const { fake, messages, statuses, step } = await listeningTo(t);
    fake.say('Ada', '!join', T0 + 1_000);
    await step();
    fake.mode = mode;
    fake.say('Bea', '!rock', T0 + 2_000);
    await step();
    assert.equal(statuses.at(-1).status, 'error');
    assert.match(statuses.at(-1).detail, /Trying again/);
    assert.doesNotMatch(JSON.stringify(statuses), new RegExp(`${KEY}|127\\.0\\.0\\.1`), 'no key and no address in what the dashboard is told');
    await step();
    assert.equal(statuses.at(-1).status, 'error', 'still down');
    fake.mode = 'ok';
    await step();
    assert.equal(statuses.at(-1).status, 'connected');
    assert.deepEqual(texts(messages), ['Ada !join', 'Bea !rock'], 'nothing typed while it was down is lost');
    assert.equal(fake.reads.at(-1).params.pageToken, '1');
  });
}

test('YouTube adapter counts the quota units it uses, by Google\'s price list', async (t) => {
  const { fake, adapter, step } = await listeningTo(t);
  // videos.list is 1 unit; liveChatMessages.list is 5.
  assert.deepEqual(adapter.quota(), { used: 6, pollMs: 1_000 });
  await step();
  assert.equal(adapter.quota().used, 11);
  fake.mode = 'down';
  await step();
  assert.equal(adapter.quota().used, 16, 'a request YouTube refuses is still charged');
  fake.mode = 'network';
  await step();
  assert.equal(adapter.quota().used, 16, 'a request that never arrived is not');
});

test('YouTube adapter keeps the day\'s count in a file, and starts again on a new Pacific day', async (t) => {
  const quotaFile = join(mkdtempSync(join(tmpdir(), 'streamdaddy-quota-')), 'quota.json');
  let clock = T0;
  const { adapter, step } = await listeningTo(t, { quotaFile, now: () => clock });
  await step();
  await until(() => JSON.parse(readFileSync(quotaFile, 'utf8')).used === 11, 'the count in the file');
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
  // A read every 5 seconds unless YouTube asks for another wait; 5 units a read.
  assert.equal(unitsFor(30), 30);
  assert.equal(unitsFor(28), 30);
  assert.equal(unitsFor(60, 2_000), 150);
});

// The YouTube connection, most of it against the local stand-in for its API (shared/dev/fake-youtube.ts).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createYouTubeAdapter, parseYouTubeItem, unitsFor, quotaDay, quotaHours, LAST_WAIT_SECONDS, type YouTubeAdapter, type YouTubeDeps } from '../adapters/youtube.ts';
import { startFakeYouTube, type FakeYouTube } from '../dev/fake-youtube.ts';
import { at, expected } from '../read.ts';
import type { ChatMessage, ChatStatus, Fetch, StreamedAnswer } from '../types.ts';
import { detailOf, json, serviceThatHangs, SHORT_MS, tempFile, tick, until, WAYS_TO_HANG, within } from './helpers.ts';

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
 *
 * The stand-in knows of a connection before the adapter has its answer, on a busy computer long before. A test that went
 * on in between moved the clock too early, and then waited for ever on a clock that stood still. So every wait for a
 * connection here is one for both sides.
 */
const listeningTo = async (t: TestContext, { mode = 'ok', ...deps }: YouTubeDeps & { readonly mode?: FakeYouTube['mode'] } = {}) => {
  const fake = await startFakeYouTube();
  t.after(() => fake.close());
  let clock = T0;
  const messages: ChatMessage[] = [], statuses: ChatStatus[] = [], waits: number[] = [];
  const sleep = (ms: number): Promise<void> => { waits.push(ms); return tick(1); };
  let asked = 0, answered = 0;
  const ask: Fetch<StreamedAnswer> = deps.fetch ?? globalThis.fetch;
  const fetch: Fetch<StreamedAnswer> = async (url, options) => {
    asked += 1;
    try { return await ask(url, options); } finally { answered += 1; }
  };
  const adapter = createYouTubeAdapter({ apiKey: KEY, videoId: 'VID' }, { apiUrl: fake.apiUrl, sleep, now: () => clock, ...deps, fetch });
  t.after(() => adapter.stop());
  await adapter.start((message) => messages.push(message), (status) => statuses.push(status));
  assert.equal(fake.reads.length, 0, 'nothing is read before a game listens');
  fake.mode = mode;
  /** It comes back when the adapter has stopped reading. After that nothing more is asked. */
  let reading = adapter.setListening?.(true);
  const listenAgain = (): void => { reading = adapter.setListening?.(true); };
  const hasStopped = (): Promise<void> => within(Promise.resolve(reading), 'the reading to stop');
  /** At least this many reads were asked for, and the last one is a connection that is open on both sides. */
  const connected = (reads: number): Promise<void> => until(() => fake.reads.length >= reads && fake.open === 1 && answered === asked, `read ${reads} to be an open connection`);
  if (mode === 'ok') await connected(1);
  /** YouTube closes the connection after it was open this long, and the adapter opens the next. */
  const reconnect = async (openFor = 10_000): Promise<void> => {
    const reads = fake.reads.length;
    clock += openFor;
    fake.hangUp();
    await connected(reads + 1);
  };
  const heard = (count: number): Promise<void> => until(() => messages.length >= count, `${count} messages`);
  return { fake, adapter, messages, statuses, waits, connected, reconnect, heard, listenAgain, hasStopped, pass: (ms: number): void => { clock += ms; } };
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
  const { fake, messages, statuses, waits, connected, reconnect, heard } = await listeningTo(t);
  fake.say('Ada', '!rock', T0 + 1_000);
  await heard(1);
  // Typed in the gap: the connection has ended and the next is not open yet.
  fake.hangUp();
  fake.say('Bea', '!paper', T0 + 2_000);
  await connected(2);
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
  const { fake, messages, statuses, connected, heard } = await listeningTo(t);
  fake.say('Ada', '!rock', T0 + 1_000);
  await heard(1);
  fake.hangUp([504, 'DEADLINE_EXCEEDED', 'Deadline exceeded']);
  await connected(2);
  fake.say('Bea', '!rock', T0 + 2_000);
  await heard(2);
  assert.deepEqual(paths(fake.reads), [STREAM, STREAM]);
  assert.equal(statuses.at(-1)?.status, 'connected');
  assert.equal(texts(messages).length, 2);
});

test('YouTube adapter: a refusal inside an answer that was opened counts like any refusal', async (t) => {
  const { fake, messages, statuses, connected, heard } = await listeningTo(t);
  fake.say('Ada', '!rock', T0 + 1_000);
  await heard(1);
  fake.openingError = [400, 'pageTokenInvalid', 'The page token is not valid.'];
  fake.hangUp();
  await connected(3);
  assert.deepEqual(fake.reads.map((read) => read.params.pageToken), [undefined, '1', undefined], 'the third asks with no page token');
  // The deadline the docs name is an end like any other, also in a quiet chat.
  fake.openingError = [504, 'deadlineExceeded', 'Deadline exceeded'];
  fake.hangUp();
  await connected(5);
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
  const { fake, adapter, connected, listenAgain, hasStopped } = await listeningTo(t);
  const idle = async (reads: number, used: number, what: string): Promise<void> => {
    await hasStopped();
    await until(() => fake.open === 0, `no connection ${what}`);
    assert.deepEqual([fake.reads.length, adapter.quota().used], [reads, used], what);
  };
  adapter.setListening?.(false);
  await idle(1, 6, 'when listening stops');
  listenAgain();
  await connected(2);
  adapter.stop();
  await idle(2, 11, 'when the server stops');
});

// --- the wait after the lock ---

/**
 * Asks for the wait after the lock. The adapter looks at its clock, sleeps for a moment and looks again: `hasLooked()`
 * comes back when it has looked once more since it was called, and `isOver()` then says what it made of it.
 */
const waitingOn = ({ adapter, waits }: { readonly adapter: YouTubeAdapter; readonly waits: readonly number[] }) => {
  let isOver = false;
  const done = adapter.flush().then(() => { isOver = true; });
  // The reading sleeps for a second or more.
  const looks = (): number => waits.filter((ms) => ms < 1_000).length;
  return {
    isOver: (): boolean => isOver,
    done: (): Promise<void> => within(done, 'the wait after the lock to be over'),
    hasLooked: async (): Promise<void> => {
      const before = looks();
      await until(() => isOver || looks() > before, 'another look at the clock');
    },
  };
};

test('YouTube adapter: the wait after the lock is 3 seconds on an open connection, and late votes are in by then', async (t) => {
  const { fake, adapter, messages, waits, heard, pass } = await listeningTo(t);
  assert.equal(LAST_WAIT_SECONDS, 3);
  const wait = waitingOn({ adapter, waits });
  pass(2_000);
  // Typed in time, delivered late, with the earlier send time.
  fake.say('Cy', '!scissors', T0 - 500 + 1_000);
  await heard(1);
  pass(999);
  await wait.hasLooked();
  assert.equal(wait.isOver(), false);
  pass(1);
  await wait.done();
  assert.deepEqual(texts(messages), ['Cy !scissors']);
  assert.equal(fake.reads.length, 1, 'it costs no extra read');
});

test('YouTube adapter: when the connection ends during the wait after the lock, the next one is waited for', async (t) => {
  const { fake, adapter, messages, waits, connected, heard, pass } = await listeningTo(t);
  pass(8_000);
  const wait = waitingOn({ adapter, waits });
  pass(2_900);
  fake.hangUp();
  await connected(2);
  pass(200);
  await wait.hasLooked();
  assert.equal(wait.isOver(), false, 'the next connection has said nothing yet: late votes may be on their way');
  fake.say('Cy', '!scissors', T0 + 7_000);
  await heard(1);
  await wait.done();
  assert.deepEqual(texts(messages), ['Cy !scissors']);
});

test('YouTube adapter: a quiet chat holds up the wait after the lock by 1.5 seconds at most', async (t) => {
  const { fake, adapter, waits, pass, reconnect } = await listeningTo(t);
  pass(58_000);
  const wait = waitingOn({ adapter, waits });
  await reconnect(2_900);
  // The new connection has nothing to hand over, and says nothing.
  pass(1_499);
  await wait.hasLooked();
  assert.equal(wait.isOver(), false);
  pass(1);
  await wait.done();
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
  const { fake, adapter, messages, waits, pass } = await listeningTo(t, { fetch });
  pass(58_000);
  const wait = waitingOn({ adapter, waits });
  pass(2_000);
  isHeld = true;
  fake.hangUp();
  fake.say('Cy', '!scissors', T0 + 57_000);
  await until(() => answer.letGo, 'the answer on its way');
  pass(4_000);
  await wait.hasLooked();
  assert.equal(wait.isOver(), false, 'it has not been open for a moment yet');
  expected(answer.letGo, 'an answer that is held')();
  await wait.done();
  assert.deepEqual(texts(messages), ['Cy !scissors']);
});

test('YouTube adapter: the wait after the lock is over at once when nothing is being read', async (t) => {
  const { fake, adapter, waits, connected } = await listeningTo(t);
  const stopped = waitingOn({ adapter, waits });
  adapter.setListening?.(false);
  await stopped.done();
  await waitingOn({ adapter, waits }).done();
  adapter.setListening?.(true);
  await connected(2);
  const failed = waitingOn({ adapter, waits });
  fake.mode = 'quota';
  await failed.done();
});

// --- what can go wrong ---

for (const [mode, said] of [['ended', /stream has ended/], ['offline', /stream has ended/], ['quota', /daily allowance is used up.*midnight Pacific/]] as const) {
  test(`YouTube adapter, ${mode}: says so, stops reading and never shows the key`, async (t) => {
    const { fake, adapter, messages, statuses, waits, heard, listenAgain, hasStopped } = await listeningTo(t);
    fake.say('Ada', '!rock', T0 + 1_000);
    await heard(1);
    fake.mode = mode;
    await until(() => statuses.at(-1)?.status === 'error', 'the error');
    assert.match(detailOf(statuses), said);
    assert.doesNotMatch(JSON.stringify(statuses), new RegExp(KEY));
    assert.deepEqual(texts(messages), ['Ada !rock']);
    const reads = fake.reads.length;
    fake.mode = 'ok';
    await hasStopped();
    assert.equal(fake.reads.length, reads, 'it does not keep asking: every request costs quota');
    await until(() => fake.open === 0, 'no connection');
    await waitingOn({ adapter, waits }).done();
    adapter.setListening?.(false);
    assert.equal(statuses.at(-1)?.status, 'error', 'and it stays an error after the match: the next match is played without YouTube chat');
    // Another match, or a Trapdoors round, opens. Asking again would be charged, and the answer would be the same.
    listenAgain();
    await hasStopped();
    assert.equal(fake.reads.length, reads, 'not asked again until the server is restarted');
    assert.equal(statuses.at(-1)?.status, 'error');
    await waitingOn({ adapter, waits }).done();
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
  // Real time, and long enough for an answer on a busy computer: with less, no connection would ever count as open.
  const { fake, messages, statuses, heard } = await listeningTo(t, { maxOpenMs: 500 });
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

for (const [what, status] of WAYS_TO_HANG) {
  test(`YouTube ${what} when the chat is looked for: says so, counts it once, does not repeat it, and a press tries again`, async (t) => {
    const { network, asked, fetchOr } = await serviceThatHangs(t, status);
    const statuses: ChatStatus[] = [];
    const well = async () => json({ items: [{ liveStreamingDetails: { activeLiveChatId: 'CHAT' } }] });
    const adapter = createYouTubeAdapter({ apiKey: KEY, videoId: 'VID' }, { fetch: fetchOr<StreamedAnswer>(well), limitMs: SHORT_MS });
    t.after(() => adapter.stop());
    const press = (): Promise<void> => within(Promise.resolve(adapter.start(() => {}, (said) => statuses.push(said))), 'an end to the search');
    network.hangs = true;
    await press();
    assert.deepEqual(statuses, [{ status: 'connecting' }, { status: 'error', detail: 'Could not reach YouTube.' }]);
    await tick(3 * SHORT_MS);
    assert.deepEqual([asked.length, adapter.quota().used], [1, 1], 'YouTube may have had it and charged for it');
    network.hangs = false;
    await press();
    assert.equal(statuses.at(-1)?.status, 'connected');
    assert.equal(adapter.quota().used, 2);
  });
}

test('YouTube adapter: the limit for finding the chat does not close the chat connection', async (t) => {
  const limitMs = 500; // real time, and long enough to find the chat on a busy computer
  const { fake, messages, heard } = await listeningTo(t, { limitMs });
  await tick(limitMs + 100);
  fake.say('Ada', '!join', T0 + 1_000);
  await heard(1);
  assert.deepEqual(texts(messages), ['Ada !join']);
  assert.equal(fake.reads.length, 1);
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

/** A match that began with a pushing connection YouTube refused, or left silent. Ada's message came with an old read. */
const readingTheOldWay = async (t: TestContext, mode: 'refused' | 'silent') => {
  const made = await listeningTo(t, { mode });
  if (mode === 'silent') {
    await made.connected(1);
    made.fake.hangUp();
  }
  await until(() => paths(made.fake.reads).includes(LIST), 'an old read');
  made.fake.say('Ada', '!join', T0 + 1_000);
  await made.heard(1);
  /** Comes back when this many more old reads were begun. */
  const readsMore = (count: number): Promise<void> => {
    const reads = made.fake.reads.length;
    return until(() => made.fake.reads.length >= reads + count, `${count} more reads`);
  };
  return { ...made, readsMore };
};

for (const [mode, why] of [['refused', /HTTP 403, forbidden/], ['silent', /it sent nothing/]] as const) {
  test(`YouTube adapter, push ${mode}: goes back to the old reads by itself, and chat never looks as if it dropped`, async (t) => {
    const { messages, statuses } = await readingTheOldWay(t, mode);
    assert.deepEqual(texts(messages), ['Ada !join']);
    assert.equal(statuses.at(-1)?.status, 'connected');
    assert.ok(statuses.every(({ status }) => status !== 'error'), 'never shown as a chat that dropped');
  });

  test(`YouTube adapter, push ${mode}: the dashboard is told why, and how often the old reads come`, async (t) => {
    const { adapter, statuses } = await readingTheOldWay(t, mode);
    assert.match(detailOf(statuses), OLD_READS);
    assert.match(detailOf(statuses), why);
    assert.equal(adapter.quota().readMs, 1_000, 'the wait the old read asked for');
    assert.match(expected(adapter.quota().oldReads, 'why the old reads are used'), OLD_READS);
  });

  test(`YouTube adapter, push ${mode}: the wait after the lock is for a read that started after it was asked for`, async (t) => {
    const { fake, adapter, messages, waits, pass, readsMore } = await readingTheOldWay(t, mode);
    const wait = waitingOn({ adapter, waits });
    await readsMore(2);
    await wait.hasLooked();
    assert.equal(wait.isOver(), false, 'those started at the moment it was asked for, not after it');
    pass(1);
    fake.say('Cy', '!scissors', T0 + 500);
    await wait.done();
    assert.deepEqual(texts(messages), ['Ada !join', 'Cy !scissors']);
  });

  test(`YouTube adapter, push ${mode}: pushing is not asked for again in this match`, async (t) => {
    const { fake, readsMore } = await readingTheOldWay(t, mode);
    await readsMore(3);
    assert.equal(paths(fake.reads).filter((path) => path === STREAM).length, 1);
  });

  test(`YouTube adapter, push ${mode}: the next match tries pushing again`, async (t) => {
    const { fake, adapter, messages, statuses, heard, pass } = await readingTheOldWay(t, mode);
    adapter.setListening?.(false);
    fake.mode = 'ok';
    pass(60_000);
    adapter.setListening?.(true);
    await until(() => fake.open === 1, 'the pushing connection of the next match');
    fake.say('Bea', '!join', T0 + 61_000);
    await heard(2);
    assert.deepEqual(texts(messages), ['Ada !join', 'Bea !join']);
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
  const reading = adapter.setListening?.(true);
  await until(() => statuses.at(-1)?.status === 'error', 'the error');
  await within(Promise.resolve(reading), 'the reading to stop');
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
  const quotaFile = tempFile('quota.json');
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
  const adapter = createYouTubeAdapter({ apiKey: KEY }, { apiUrl: fake.apiUrl, sleep: () => tick(1) });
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
  await within(adapter.flush(), 'the wait after the lock to be over');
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
  fake.say('Bea', '!join', Date.now() + 1_000);
  await until(() => messages.length > 1, 'the message after it');
  assert.deepEqual(texts(messages), ['Ada !join', 'Bea !join'], 'each read once, not by both');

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

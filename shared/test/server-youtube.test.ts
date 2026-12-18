// The server with YouTube chat: in a match, when it drops, what it costs, and the link of the stream.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, type AppOptions } from '../server.ts';
import { createYouTubeAdapter, LAST_WAIT_SECONDS, type YouTubeDeps } from '../adapters/youtube.ts';
import { startFakeYouTube, typingInto } from '../dev/fake-youtube.ts';
import { at, expected, textAt } from '../read.ts';
import { publicState } from '../ui/stream.ts';
import type { PublicState, StateOf } from '../messages.ts';
import type { ChatAdapter, ChatState, ChatStatus, RealChat } from '../types.ts';
import type { Result } from '../../games/rock-paper-scissors/types.ts';

type App = ReturnType<typeof createApp>;
const TOKEN = 'test-token';

/** The selected game, in a test that knows which one it is. */
const trapdoorsIn = ({ game }: App) => {
  if ('pick' in game) throw new Error('Expected Trapdoors to be selected.');
  return game;
};
const rpsIn = ({ game }: App) => {
  if (!('pick' in game)) throw new Error('Expected rock paper scissors to be selected.');
  return game;
};
const resultIn = (from: App): Result => expected(rpsIn(from).state.result, 'a result');
/** The same for a message of /events. */
const rpsOf = (state: PublicState): StateOf<'rps'> => {
  if (state.game !== 'rps') throw new Error('Expected a message of rock paper scissors.');
  return state;
};
/** The first message in what /events sent. */
const stateIn = (text: string): PublicState => publicState(JSON.parse(expected(text.match(/^data: (.*)$/m)?.[1], 'a message')));
/** A text that has to be there. */
const said = (text: string | null | undefined): string => expected(text, 'a text');
/** Why an action was refused. */
const reasonOf = async (res: Response): Promise<string> => said(textAt(await res.json(), 'error'));

const errorOf = async (res: Response): Promise<readonly [status: number, error: string]> => [res.status, await reasonOf(res)];

const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check: () => boolean | Promise<boolean>, what: string): Promise<void> => {
  for (let i = 0; i < 400; i++) { if (await check()) return; await tick(); }
  assert.fail(`timed out waiting for ${what}`);
};

const tempFile = (name: string): string => join(mkdtempSync(join(tmpdir(), 'streamdaddy-')), name);
const appWith = async (t: TestContext, options?: AppOptions) => {
  const made = createApp({ token: TOKEN, seed: 3, ...options });
  await made.listen(0);
  t.after(() => made.close());
  const send = (path: string, body: object = {}): Promise<Response> => fetch(`http://127.0.0.1:${made.port}/api/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Token': TOKEN }, body: JSON.stringify(body),
  });
  const state = async (): Promise<PublicState> => {
    const reader = expected((await fetch(`http://127.0.0.1:${made.port}/events`)).body, 'a stream').getReader();
    const { value } = await reader.read();
    await reader.cancel();
    return stateIn(new TextDecoder().decode(value));
  };
  return { app: made, send, state };
};

/** A chat adapter that says what it is told to: `report` sets its status, `say` is a chat message. */
interface StubChat extends ChatAdapter {
  report(status: ChatStatus): void;
  say(userId: string, text: string, extra?: { readonly sentAt: number }): void;
}
const stubChat = (platform: RealChat, status: ChatStatus['status'] = 'connected'): StubChat => {
  const chat: StubChat = { platform, report: () => {}, say: () => {}, start() {}, stop() {}, setListening() {} };
  chat.start = (onMessage, report) => {
    chat.report = report;
    chat.say = (userId, text, extra) => onMessage({ platform, userId, displayName: userId, text, ...extra });
    report({ status });
  };
  return chat;
};

// --- rock paper scissors: real YouTube chat ---

const SECOND = 1000;
const rpsWith = async (t: TestContext, options: AppOptions) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const made = await appWith(t, options);
  await made.send('settings', { game: 'rps' });
  return made;
};
/** A stub chat that also records when it is told to listen. */
const listeningChat = (platform: RealChat, status?: ChatStatus['status']): StubChat & { readonly listening: readonly boolean[] } => {
  const chat = stubChat(platform, status);
  const listening: boolean[] = [];
  chat.setListening = (on) => { listening.push(on); };
  return Object.assign(chat, { listening });
};

test('YouTube chat is read while joining, the vote and the lock are on, and not during the reveal', async (t) => {
  const twitch = stubChat('twitch');
  const youtube = listeningChat('youtube');
  const { app: made, send } = await rpsWith(t, { adapters: [twitch, youtube] });
  assert.deepEqual(youtube.listening, []);
  await send('open');
  twitch.say('tess', '!join');
  youtube.say('yuri', '!join');
  t.mock.timers.tick(30 * SECOND);
  twitch.say('tess', '!rock');
  youtube.say('yuri', '!rock');
  assert.equal(made.game.state.phase, 'vote');
  t.mock.timers.tick(20 * SECOND);
  assert.equal(made.game.state.phase, 'lock');
  assert.deepEqual(youtube.listening, [true], 'one unbroken listen from the join to the end of the lock');
  t.mock.timers.tick(8 * SECOND);
  assert.equal(made.game.state.phase, 'reveal');
  assert.deepEqual(youtube.listening, [true, false], 'nothing typed during the reveal counts, so nothing is read');
  // A draw: the replay is listened to as well.
  t.mock.timers.tick(8 * SECOND);
  assert.equal(made.game.state.phase, 'vote');
  assert.deepEqual(youtube.listening, [true, false, true]);
  await send('end');
  assert.deepEqual(youtube.listening, [true, false, true, false]);
});

test('YouTube chat is not read in a match it is not in: every read costs quota', async (t) => {
  const twitch = stubChat('twitch');
  const youtube = listeningChat('youtube', 'error');
  const { app: made, send, state } = await rpsWith(t, { adapters: [twitch, youtube] });
  await send('open');
  assert.deepEqual(rpsOf(await state()).sides, ['twitch', 'streamer']);
  twitch.say('tess', '!join');
  t.mock.timers.tick(30 * SECOND);
  assert.equal(made.game.state.phase, 'vote');
  assert.deepEqual(youtube.listening, []);
});

test('after the lock the server waits for what YouTube chat hands over late, and counts votes by when they were sent', async (t) => {
  const twitch = stubChat('twitch');
  const youtube = stubChat('youtube');
  let lastRead = (): void => {};
  const asked: number[] = [];
  youtube.flush = () => new Promise((resolve) => { asked.push(Date.now()); lastRead = resolve; });
  const { app: made, send } = await rpsWith(t, { adapters: [twitch, youtube] });
  await send('open');
  twitch.say('tess', '!join');
  youtube.say('yuri', '!join');
  t.mock.timers.tick(30 * SECOND);
  twitch.say('tess', '!rock');
  t.mock.timers.tick(28 * SECOND);
  const lockEnded = Date.now();
  assert.deepEqual(asked, [lockEnded], 'asked for once, when the lock ends');
  assert.equal(made.game.state.phase, 'lock', 'no reveal before the last read is in');
  t.mock.timers.tick(2 * SECOND);
  assert.deepEqual(asked, [lockEnded], 'and not asked for again while it waits');
  // The read brings one vote typed in time and one typed too late. A Twitch vote that arrives now is too late too.
  const sayAt = (userId: string, text: string, sentAt: number): void => youtube.say(userId, text, { sentAt });
  sayAt('yuri', '!paper', lockEnded - 1);
  sayAt('yana', '!scissors', lockEnded + 1);
  twitch.say('tom', '!scissors');
  assert.deepEqual(rpsIn(made).state.voters, { twitch: 1, youtube: 1 });
  lastRead();
  await until(() => made.game.state.phase === 'reveal', 'the reveal');
  assert.deepEqual(resultIn(made).hands, { twitch: 'rock', youtube: 'paper' });
});

test('a last read that never comes back does not hold the match up for ever', async (t) => {
  const youtube = stubChat('youtube');
  youtube.flush = () => new Promise(() => {});
  const { app: made, send } = await rpsWith(t, { adapters: [youtube], lastReadMs: 30 });
  await send('open');
  youtube.say('yuri', '!join');
  t.mock.timers.tick(30 * SECOND);
  youtube.say('yuri', '!rock');
  t.mock.timers.tick(28 * SECOND);
  assert.equal(made.game.state.phase, 'lock');
  await until(() => made.game.state.phase === 'reveal', 'the reveal');
  assert.equal(resultIn(made).hands.youtube, 'rock');
});

test('the disconnect rule: a chat that drops with no votes in gets the round replayed once, then the match ends', async (t) => {
  const twitch = stubChat('twitch');
  const youtube = stubChat('youtube');
  const { app: made, send, state } = await rpsWith(t, { adapters: [twitch, youtube] });
  await send('settings', { auto: true });
  await send('open');
  twitch.say('tess', '!join');
  youtube.say('yuri', '!join');
  t.mock.timers.tick(30 * SECOND);
  twitch.say('tess', '!rock');
  youtube.report({ status: 'error', detail: 'Could not reach YouTube. Trying again.' });
  t.mock.timers.tick(28 * SECOND);
  const replay = rpsOf(await state());
  assert.equal(replay.phase, 'vote');
  assert.equal(replay.result, null, 'Twitch chat\'s hand is not shown');
  assert.match(said(replay.notice), /^YouTube chat is disconnected and had no votes in\. The round is played again\.$/);
  twitch.say('tess', '!rock');
  t.mock.timers.tick(28 * SECOND);
  const ended = await state();
  assert.equal(ended.phase, 'idle');
  assert.equal(ended.winner, null);
  assert.equal(ended.settings.auto, false);
  assert.match(said(ended.notice), /no winner, because YouTube chat is still disconnected/);
});

test('the disconnect rule: votes already in stand, and a chat that comes back plays on', async (t) => {
  const twitch = stubChat('twitch');
  const youtube = stubChat('youtube');
  const { app: made, send } = await rpsWith(t, { adapters: [twitch, youtube] });
  await send('open');
  twitch.say('tess', '!join');
  youtube.say('yuri', '!join');
  t.mock.timers.tick(30 * SECOND);
  twitch.say('tess', '!rock');
  youtube.say('yuri', '!rock');
  youtube.report({ status: 'error', detail: 'gone' });
  t.mock.timers.tick(28 * SECOND);
  assert.equal(resultIn(made).outcome, 'draw', 'the vote from before the drop counted');
  // The draw's replay: YouTube chat is still down and has no votes, so that round is replayed. Then it comes back.
  t.mock.timers.tick(8 * SECOND);
  twitch.say('tess', '!rock');
  t.mock.timers.tick(18 * SECOND);
  assert.equal(made.game.state.phase, 'vote');
  assert.match(said(made.game.state.notice), /played again/);
  youtube.report({ status: 'connected' });
  twitch.say('tess', '!rock');
  youtube.say('yuri', '!paper');
  t.mock.timers.tick(28 * SECOND);
  assert.equal(resultIn(made).outcome, 'youtube');
  assert.equal(made.game.state.notice, null);
});

test('the disconnect rule is for a chat that was connected in this match, not for one that never was', async (t) => {
  // Fake chatters stand in for YouTube chat while the real one is not live. Nobody on that side votes.
  const youtube = stubChat('youtube', 'error');
  const { app: made, send } = await rpsWith(t, { adapters: [youtube] });
  await send('open', { versus: 'chats' });
  await send('sim-join', { count: 1, side: 'twitch' });
  await send('sim-join', { count: 1, side: 'youtube' });
  t.mock.timers.tick(30 * SECOND);
  await send('sim-say', { name: 'Tess', side: 'twitch', text: '!rock' });
  t.mock.timers.tick(28 * SECOND);
  assert.equal(resultIn(made).outcome, 'twitch', 'the usual rule: nobody voted on one side');
});

const KEY = 'SECRET-YOUTUBE-KEY';
/**
 * The real YouTube adapter connected to the local stand-in for YouTube's API. Its waits are over at once; how long it
 * waits after the lock goes by the test's clock. `type()` comes back when the message has reached the game.
 */
const withFakeYouTube = async (t: TestContext, deps: YouTubeDeps = {}) => {
  const fake = await startFakeYouTube();
  t.after(() => fake.close());
  const sleep = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 1));
  const adapter = createYouTubeAdapter({ apiKey: KEY, videoId: 'VID' }, { apiUrl: fake.apiUrl, sleep, ...deps });
  return { fake, adapter, type: typingInto(fake, adapter) };
};
type ReadState = () => Promise<PublicState>;
const youtubeIn = async (state: ReadState): Promise<ChatState> => expected((await state()).chats.find((chat) => chat.platform === 'youtube'), 'the chat of YouTube');
const youtubeIs = (state: ReadState, status: ChatStatus['status']): Promise<void> => until(async () => (await youtubeIn(state)).status === status, `YouTube chat to be ${status}`);
const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 40));

test('a whole match of real YouTube chat against the streamer: join, votes, votes delivered after the lock, and the reveal', async (t) => {
  const { fake, adapter, type } = await withFakeYouTube(t);
  const { app: made, send, state } = await rpsWith(t, { adapters: [adapter] });
  await youtubeIs(state, 'connected');
  await pause();
  assert.equal(fake.reads.length, 0, 'an idle game holds no connection open');
  await send('open');
  assert.deepEqual(rpsOf(await state()).sides, ['streamer', 'youtube']);
  await type('Yuri', '!join');
  assert.deepEqual(rpsOf(await state()).joined, { streamer: 0, youtube: 1 });
  t.mock.timers.tick(30 * SECOND);
  await type('Yuri', '!rock');
  await type('Yana', '!rock');
  assert.deepEqual(rpsOf(await state()).voters, { streamer: 0, youtube: 2 }, 'a first vote also joins');
  // YouTube closes the connection every 10 seconds or so. What is typed in between is in the next one.
  fake.hangUp();
  await type('Yves', '!paper');
  assert.equal((await send('pick', { hand: 'rock' })).status, 200);
  t.mock.timers.tick(28 * SECOND);
  assert.equal(made.game.state.phase, 'lock', 'waiting for late votes');
  // Two viewers switch to paper just before the lock ends; YouTube hands the messages over after it. One more is too late.
  await type('Yuri', '!paper', Date.now() - 200);
  await type('Yana', '!paper', Date.now() - 100);
  await type('Yoko', '!scissors', Date.now() + 100);
  t.mock.timers.tick(LAST_WAIT_SECONDS * SECOND - 1);
  await pause();
  assert.equal(made.game.state.phase, 'lock', 'not a moment too early');
  t.mock.timers.tick(1);
  await until(() => made.game.state.phase === 'reveal', 'the reveal');
  const result = expected(rpsOf(await state()).result, 'a result');
  assert.deepEqual(result.split, { youtube: { rock: 0, paper: 3, scissors: 0 } });
  assert.deepEqual(result.hands, { streamer: 'rock', youtube: 'paper' });
  assert.equal(result.outcome, 'youtube');
  await until(() => fake.open === 0, 'the connection to be closed');
  await pause();
  assert.equal(fake.reads.length, 2, 'two connections for the whole match, and none during the reveal');
});

test('real YouTube chat drops for good in the middle of a vote: the round is replayed, then the match ends, and no more is read', async (t) => {
  const { fake, adapter, type } = await withFakeYouTube(t);
  const twitch = stubChat('twitch');
  const { app: made, send, state } = await rpsWith(t, { adapters: [twitch, adapter] });
  await youtubeIs(state, 'connected');
  await send('open');
  twitch.say('tess', '!join');
  await type('Yuri', '!join');
  t.mock.timers.tick(30 * SECOND);
  twitch.say('tess', '!rock');
  fake.mode = 'ended';
  await youtubeIs(state, 'error');
  assert.match(said((await youtubeIn(state)).detail), /stream has ended/);
  const reads = fake.reads.length;
  t.mock.timers.tick(28 * SECOND);
  assert.equal(made.game.state.phase, 'vote', 'no waiting for late votes from a chat that is down');
  assert.match(said(made.game.state.notice), /YouTube chat is disconnected/);
  t.mock.timers.tick(28 * SECOND);
  assert.equal(made.game.state.phase, 'idle');
  assert.match(said(made.game.state.notice), /YouTube chat is still disconnected/);
  assert.equal(fake.reads.length, reads, 'a stream that has ended is not asked again: every request costs quota');
});

test('the network is cut during a vote and comes back: the round is replayed once and YouTube chat plays it', async (t) => {
  const { fake, adapter, type } = await withFakeYouTube(t);
  const twitch = stubChat('twitch');
  const { app: made, send, state } = await rpsWith(t, { adapters: [twitch, adapter] });
  await youtubeIs(state, 'connected');
  await send('open');
  twitch.say('tess', '!join');
  await type('Yuri', '!join');
  t.mock.timers.tick(30 * SECOND);
  twitch.say('tess', '!rock');
  fake.mode = 'network';
  await youtubeIs(state, 'error');
  t.mock.timers.tick(28 * SECOND);
  assert.match(said(made.game.state.notice), /YouTube chat is disconnected.*played again/);
  fake.mode = 'ok';
  await youtubeIs(state, 'connected');
  twitch.say('tess', '!rock');
  await type('Yuri', '!paper');
  t.mock.timers.tick(28 * SECOND);
  t.mock.timers.tick(LAST_WAIT_SECONDS * SECOND);
  await until(() => made.game.state.phase === 'reveal', 'the reveal');
  assert.equal(resultIn(made).outcome, 'youtube');
});

/** The app with YouTube chat connected and this many units already counted today. Finding the chat costs 1 more. */
async function appWithUnitsUsed(t: TestContext, used: number) {
  const quotaFile = tempFile('quota.json');
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(Date.now());
  writeFileSync(quotaFile, JSON.stringify({ day, used }));
  const { adapter } = await withFakeYouTube(t, { quotaFile });
  const made = await appWith(t, { adapters: [adapter] });
  await until(async () => (await made.state()).chats.find((chat) => chat.platform === 'youtube')?.status === 'connected', 'YouTube chat to connect');
  return made;
}

test('Trapdoors says what its own join countdown costs of the YouTube allowance, how many rounds are left, and warns when it is low', async (t) => {
  const fresh = await appWithUnitsUsed(t, 0);
  const early = await fresh.state();
  // Default: a 60 s join countdown, one connection every 10 s, 5 units each. Chat is not read during the round itself.
  assert.equal(early.youtubeNote, 'YouTube chat: this app has used about 1 of YouTube\'s 10,000 free units today. A round uses about 30, or 150 when the countdown runs 5 times because too few players join. That is enough for about 333 more rounds today.');
  assert.equal(early.youtubeWarning, null);
  await fresh.send('settings', { joinSeconds: 120, roundSeconds: 3600 });
  assert.match(said((await fresh.state()).youtubeNote), /A round uses about 60, or 300 when .* about 166 more rounds today\.$/, 'it follows the countdown, not the round length');
  await fresh.send('settings', { game: 'rps' });
  assert.match(said((await fresh.state()).youtubeNote), /A match of one round uses about 35, or 125 /, 'and a match keeps its own figures');

  const enough = await appWithUnitsUsed(t, 9_849);
  assert.equal((await enough.state()).youtubeWarning, null, 'exactly enough for the longest wait for players');

  const late = await appWithUnitsUsed(t, 9_950);
  await late.send('settings', { auto: true, joinSeconds: 300 });
  const warned = await late.state();
  assert.equal(warned.youtubeWarning, 'YouTube\'s free daily allowance is nearly used up: about 49 units are left by this app\'s count, and a round can use 750. If it runs out during a round, YouTube chat drops out. It resets at midnight Pacific time.', 'this comes before the warning about auto rounds');
  assert.match(said(warned.youtubeNote), /about 0 more rounds today/);
  await late.send('settings', { auto: false, joinSeconds: 60 });
  assert.match(said((await late.state()).youtubeNote), /about 1 more round today/);
});

test('the quota warning: the dashboard is told what a match costs, and warned before a match could run out', async (t) => {
  const fresh = await appWithUnitsUsed(t, 0);
  await fresh.send('settings', { game: 'rps' });
  const early = await fresh.state();
  // Finding the chat cost 1 unit. Defaults: a 30 s join, then a 20 s vote, an 8 s lock and 3 s for late votes. One connection every 10 s.
  // The most: 75 for five countdowns, 20 for the vote and 15 for each of two draw replays.
  assert.equal(early.youtubeNote, 'YouTube chat: this app has used about 1 of YouTube\'s 10,000 free units today. A match of one round uses about 35, or 125 with two draw replays and when the countdown runs 5 times because too few players join. That is enough for about 285 more matches today.');
  assert.equal(early.youtubeWarning, null);
  await fresh.send('settings', { joinSeconds: 60, voteSeconds: 60, graceSeconds: 30 });
  assert.match(said((await fresh.state()).youtubeNote), /one round uses about 80, or 250 with two draw replays/);

  // Best of three, back at the default times: a 15-unit join, then 20 units a round and 15 for each draw replay.
  await fresh.send('settings', { joinSeconds: 30, voteSeconds: 20, graceSeconds: 8, pointsToWin: 2 });
  assert.match(said((await fresh.state()).youtubeNote), /A match to 2 points uses about 55 to 75, or up to 225 when every round is drawn twice first and the countdown runs 5 times because too few players join\. That is enough for about 133 more matches today\./);
  await fresh.send('settings', { pointsToWin: 3 });
  assert.match(said((await fresh.state()).youtubeNote), /A match to 3 points uses about 75 to 115, or up to 325 /);

  const longer = await appWithUnitsUsed(t, 9_874);
  await longer.send('settings', { game: 'rps' });
  assert.equal((await longer.state()).youtubeWarning, null, 'exactly enough for the longest match to one point');
  await longer.send('settings', { pointsToWin: 2 });
  assert.match(said((await longer.state()).youtubeWarning), /about 125 units are left by this app's count, and a match can use 225/);

  const late = await appWithUnitsUsed(t, 9_950);
  await late.send('settings', { game: 'rps' });
  const warned = await late.state();
  assert.equal(warned.youtubeWarning, 'YouTube\'s free daily allowance is nearly used up: about 49 units are left by this app\'s count, and a match can use 125. If it runs out during a match, YouTube chat drops out. It resets at midnight Pacific time.');
  assert.match(said(warned.youtubeNote), /about 1 more match today/);
  assert.doesNotMatch(JSON.stringify(warned) + JSON.stringify(early), new RegExp(KEY), 'the key is never in what the pages are sent');

  const none = await appWith(t);
  await none.send('settings', { game: 'rps' });
  const without = await none.state();
  assert.deepEqual([without.youtubeNote, without.youtubeWarning], [null, null], 'YouTube is not set up');
});

test('YouTube will not push: the match is played with the old reads, and the dashboard says so with the higher cost', async (t) => {
  const { fake, adapter, type } = await withFakeYouTube(t);
  fake.mode = 'refused';
  const { app: made, send, state } = await rpsWith(t, { adapters: [adapter] });
  await youtubeIs(state, 'connected');
  await send('open');
  await type('Yuri', '!join');
  t.mock.timers.tick(30 * SECOND);
  await type('Yuri', '!rock');
  assert.equal((await youtubeIn(state)).status, 'connected');
  t.mock.timers.tick(28 * SECOND);
  await type('Yana', '!rock', Date.now() - 100);
  t.mock.timers.tick(1);
  await until(() => made.game.state.phase === 'reveal', 'the reveal');
  assert.deepEqual(resultIn(made).split, { youtube: { rock: 2, paper: 0, scissors: 0 } });
  const { youtubeNote } = await state();
  // The stand-in asks for a second between old reads.
  assert.match(said(youtubeNote), /A match of one round uses about 305,.* YouTube would not push chat \(HTTP 403, forbidden\), so it is read every few seconds/);
});

// --- the YouTube link ---

const VIDEO = 'dQw4w9WgXcQ';
const NEXT_VIDEO = 'abcdefghij-';

/** The whole app with the real YouTube adapter, a key and no stream yet, as main() makes it. */
const appWithKey = async (t: TestContext, options: AppOptions = {}) => {
  const fake = await startFakeYouTube();
  t.after(() => fake.close());
  const made = await appWith(t, { adapters: [createYouTubeAdapter({ apiKey: KEY }, { apiUrl: fake.apiUrl })], ...options });
  return { fake, ...made };
};

test('a pasted YouTube link takes effect without a restart, is replaced by the next one and survives a restart', async (t) => {
  const settingsFile = tempFile('settings.json');
  const { fake, send, state } = await appWithKey(t, { settingsFile });
  assert.deepEqual((await state()).youtube, { hasKey: true, videoId: null });
  assert.equal((await youtubeIn(state)).status, 'off');
  assert.equal(fake.requests.length, 0);

  assert.equal((await send('youtube-link', { link: `https://www.youtube.com/live/${VIDEO}?feature=share` })).status, 200);
  await youtubeIs(state, 'connected');
  assert.deepEqual((await state()).youtube, { hasKey: true, videoId: VIDEO });
  assert.equal(fake.requests.at(-1)?.params.id, VIDEO);

  for (const link of ['https://www.youtube.com/@name/live', 'hello', undefined]) {
    const [status, error] = await errorOf(await send('youtube-link', { link }));
    assert.equal(status, 409);
    assert.match(error, /[Pp]aste/);
  }
  assert.equal((await state()).youtube.videoId, VIDEO, 'a refused link changes nothing');

  await send('youtube-link', { link: `youtu.be/${NEXT_VIDEO}` });
  await until(() => fake.requests.at(-1)?.params.id === NEXT_VIDEO, 'the new stream to be asked for');
  assert.equal(at(JSON.parse(readFileSync(settingsFile, 'utf8')), 'youtubeVideoId'), NEXT_VIDEO);

  // A restart during the stream keeps it, and asks for that stream at once.
  const again = await appWithKey(t, { settingsFile });
  await youtubeIs(again.state, 'connected');
  assert.equal(again.fake.requests[0]?.params.id, NEXT_VIDEO);

  // The next day: the saved stream has ended.
  const ended = { liveStreamingDetails: { actualEndTime: '2026-12-15T10:00:00Z' } };
  const nextDay = await startFakeYouTube();
  t.after(() => nextDay.close());
  nextDay.videos.set(NEXT_VIDEO, ended);
  const late = await appWith(t, { settingsFile, adapters: [createYouTubeAdapter({ apiKey: KEY }, { apiUrl: nextDay.apiUrl })] });
  await youtubeIs(late.state, 'error');
  assert.match(said((await youtubeIn(late.state)).detail), /stream has ended\. Paste the link of the new one/);
  assert.doesNotMatch(JSON.stringify(await late.state()) + readFileSync(settingsFile, 'utf8'), new RegExp(KEY));

  // Disconnect forgets the stream.
  assert.equal((await late.send('youtube-disconnect')).status, 200);
  assert.deepEqual((await late.state()).youtube, { hasKey: true, videoId: null });
  assert.equal((await youtubeIn(late.state)).status, 'off');
  assert.ok(!('youtubeVideoId' in JSON.parse(readFileSync(settingsFile, 'utf8'))));
});

test('the YouTube link is a control action, and without an API key it says how to add one', async (t) => {
  const settingsFile = tempFile('settings.json');
  writeFileSync(settingsFile, JSON.stringify({ joinSeconds: 45, youtubeVideoId: VIDEO }));
  const { app: made, send, state } = await appWith(t, { settingsFile });
  assert.equal(made.game.state.settings.joinSeconds, 45, 'the settings in the same file still load');
  assert.equal((await state()).youtube.hasKey, false);
  const [status, error] = await errorOf(await send('youtube-link', { link: VIDEO }));
  assert.equal(status, 409);
  assert.match(error, /YOUTUBE_API_KEY.*\.env/);
  for (const path of ['youtube-link', 'youtube-disconnect']) {
    const res = await fetch(`http://127.0.0.1:${made.port}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ link: VIDEO }) });
    assert.equal(res.status, 403, path);
  }
  // The stream is kept for when the key is there. A saved id that is not one is forgotten, and the settings stay.
  await send('settings', { joinSeconds: 50 });
  assert.equal(at(JSON.parse(readFileSync(settingsFile, 'utf8')), 'youtubeVideoId'), VIDEO);
  writeFileSync(settingsFile, JSON.stringify({ joinSeconds: 45, youtubeVideoId: '../../etc' }));
  const odd = await appWithKey(t, { settingsFile });
  assert.equal(odd.app.game.state.settings.joinSeconds, 45);
  assert.deepEqual((await odd.state()).youtube, { hasKey: true, videoId: null });
});

test('a link pasted during a round: that round hears the new stream', async (t) => {
  const { fake, app: made, send, state } = await appWithKey(t);
  await send('open');
  await send('youtube-link', { link: VIDEO });
  await youtubeIs(state, 'connected');
  await until(() => fake.open === 1, 'the connection');
  fake.say('Yuri', '!join', Date.now() + 1_000);
  await until(() => trapdoorsIn(made).state.players.length === 1, 'the player');
  assert.deepEqual((await state()).realChats, ['youtube']);
});

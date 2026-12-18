// The server with either game: choosing one, its settings, its stages, and rock paper scissors against the streamer.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, type AppOptions } from '../server.ts';
import { at, expected, textAt } from '../read.ts';
import { publicState } from '../ui/stream.ts';
import type { PublicState, StateOf } from '../messages.ts';
import type { ChatAdapter, ChatStatus, RealChat } from '../types.ts';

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
type ReadState = () => Promise<PublicState>;

// --- the Game setting: Trapdoors or rock paper scissors ---

test('Trapdoors is the game until the Game setting says otherwise, and the stream says which game it is', async (t) => {
  const { app: made, send, state } = await appWith(t);
  assert.equal((await state()).game, 'trapdoors');
  assert.equal((await send('settings', { game: 'chess' })).status, 409);
  assert.equal((await send('settings', { game: 'rps', voteSeconds: 5 })).status, 409, 'a refused setting does not switch the game');
  assert.equal((await state()).game, 'trapdoors');

  assert.equal((await send('settings', { game: 'rps', voteSeconds: 15 })).status, 200);
  const rps = await state();
  assert.equal(rps.game, 'rps');
  assert.deepEqual(rps.settings, { joinSeconds: 30, voteSeconds: 15, graceSeconds: 8, pointsToWin: 1, auto: false });
  assert.equal((await send('settings', { maxPlayers: 10 })).status, 409, 'Trapdoors settings belong to Trapdoors');

  await send('open');
  assert.equal(made.game.state.phase, 'joining');
  const res = await send('settings', { game: 'trapdoors' });
  assert.equal(res.status, 409);
  assert.match(await reasonOf(res), /End the match/);
  await send('end');
  assert.equal((await send('settings', { game: 'trapdoors' })).status, 200);
  assert.deepEqual((await state()).settings, { joinSeconds: 60, roundSeconds: 300, maxPlayers: 50, auto: false });
});

test('a whole rock paper scissors match runs through the dashboard actions with fake chatters', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const { app: made, send, state } = await appWith(t);
  await send('settings', { game: 'rps' });
  await send('open');
  assert.equal((await send('sim-join', { count: 3, side: 'twitch' })).status, 200);
  assert.equal((await send('sim-join', { count: 2, side: 'kick' })).status, 409);
  assert.equal((await send('start')).status, 409, 'nobody on the other side yet');
  await send('sim-join', { count: 2, side: 'youtube' });
  assert.deepEqual(rpsOf(await state()).joined, { twitch: 3, youtube: 2 });
  assert.equal((await send('start')).status, 200);
  assert.equal((await send('sim-vote')).status, 200);
  await send('sim-say', { name: 'Zed', side: 'youtube', text: '!rock' });
  assert.deepEqual(rpsOf(await state()).voters, { twitch: 3, youtube: 3 });
  t.mock.timers.tick(20_000);
  t.mock.timers.tick(8_000);
  const reveal = await state();
  assert.equal(reveal.phase, 'reveal');
  assert.equal(Object.values(expected(rpsOf(reveal).result?.split.twitch, 'a split')).reduce((sum, count) => sum + count), 3);
  // A draw is replayed; keep the fake votes coming until the match is over.
  for (let i = 0; i < 12 && made.game.state.phase !== 'finished'; i++) {
    if (made.game.state.phase === 'vote') await send('sim-vote');
    t.mock.timers.tick(10_000);
  }
  assert.equal(made.game.state.phase, 'finished');
});

// --- rock paper scissors: one chat against the streamer ---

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

test('Open match makes it the one connected chat against the streamer, and the two chats with both or none', async (t) => {
  const sidesWith = async (adapters: readonly ChatAdapter[], versus?: string): Promise<StateOf<'rps'>['sides']> => {
    const { send, state } = await appWith(t, { adapters });
    await send('settings', { game: 'rps' });
    assert.equal((await send('open', versus ? { versus } : undefined)).status, 200);
    return rpsOf(await state()).sides;
  };
  assert.deepEqual(await sidesWith([stubChat('twitch')]), ['twitch', 'streamer']);
  assert.deepEqual(await sidesWith([stubChat('youtube')]), ['streamer', 'youtube']);
  assert.deepEqual(await sidesWith([stubChat('twitch'), stubChat('youtube')]), ['twitch', 'youtube']);
  assert.deepEqual(await sidesWith([]), ['twitch', 'youtube'], 'no chat connected: fake chatters play the two chats');
  assert.deepEqual(await sidesWith([stubChat('twitch'), stubChat('youtube', 'error')]), ['twitch', 'streamer'], 'a chat that is set up but not connected does not count');
  // The dashboard can ask for a kind, so fake chatters can play both whatever is connected.
  assert.deepEqual(await sidesWith([], 'streamer'), ['twitch', 'streamer']);
  assert.deepEqual(await sidesWith([stubChat('youtube')], 'streamer'), ['streamer', 'youtube']);
  assert.deepEqual(await sidesWith([stubChat('twitch')], 'chats'), ['twitch', 'youtube']);
  assert.deepEqual(await sidesWith([stubChat('twitch')], 'auto'), ['twitch', 'streamer']);

  const { send, state } = await appWith(t);
  await send('settings', { game: 'rps' });
  const refused = await send('open', { versus: 'everyone' });
  assert.equal(refused.status, 409);
  assert.equal((await state()).phase, 'idle');
});

test('the kind of match is fixed when it opens: a chat that connects or drops later does not change it', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const twitch = stubChat('twitch');
  const youtube = stubChat('youtube', 'connecting');
  const { app: made, send, state } = await appWith(t, { adapters: [twitch, youtube] });
  await send('settings', { game: 'rps' });
  await send('open');
  youtube.report({ status: 'connected' });
  twitch.say('tess', '!join');
  youtube.say('yuri', '!join');
  assert.deepEqual(rpsOf(await state()).joined, { twitch: 1, streamer: 0 }, 'YouTube chat connected too late for this match');
  t.mock.timers.tick(30_000);
  assert.equal(made.game.state.phase, 'vote');
  twitch.say('tess', '!scissors');
  twitch.report({ status: 'error', detail: 'gone' });
  assert.equal((await send('pick', { hand: 'rock' })).status, 200);
  t.mock.timers.tick(28_000);
  const reveal = rpsOf(await state());
  assert.deepEqual(reveal.sides, ['twitch', 'streamer']);
  assert.equal(reveal.result?.outcome, 'streamer', 'the chat dropped, and its vote so far stands');
  t.mock.timers.tick(8_000);
  // The next match is decided afresh: now only YouTube is connected.
  await send('open');
  assert.deepEqual(rpsOf(await state()).sides, ['streamer', 'youtube']);
});

test('a whole match against the streamer runs through the dashboard actions: a pick, then the house', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const { app: made, send, state } = await appWith(t);
  const picked = async (): Promise<unknown> => at(await (await send('picked')).json(), 'data');
  await send('settings', { game: 'rps' });
  assert.equal((await send('pick', { hand: 'rock' })).status, 409, 'no match');
  await send('open', { versus: 'streamer' });
  assert.equal((await send('start')).status, 409, 'nobody in the chat yet');
  await send('sim-join', { count: 2, side: 'youtube' });
  assert.equal((await send('start')).status, 409, 'YouTube chat is not in this match');
  await send('sim-join', { count: 2, side: 'twitch' });
  assert.equal((await send('start')).status, 200);

  await send('sim-say', { name: 'Zed', side: 'twitch', text: '!scissors' });
  assert.deepEqual(await picked(), { picked: false });
  const answer = await send('pick', { hand: 'rock' });
  assert.equal(answer.status, 200);
  assert.deepEqual(await answer.json(), { success: true, data: null, error: null }, 'the answer does not say which hand');
  assert.deepEqual(await picked(), { picked: true });
  assert.equal((await send('pick', { hand: 'spock' })).status, 409);
  const voting = rpsOf(await state());
  assert.deepEqual(voting.voters, { twitch: 1, streamer: 0 }, 'the pick is not counted where viewers can see it');
  t.mock.timers.tick(28_000);
  const reveal = expected(rpsOf(await state()).result, 'a result');
  assert.deepEqual(reveal.hands, { twitch: 'scissors', streamer: 'rock' });
  assert.equal(reveal.house, false);
  t.mock.timers.tick(8_000);
  assert.equal((await state()).winner, 'streamer');

  // The rematch: nobody picks, so the house does.
  await send('open', { versus: 'streamer' });
  await send('sim-join', { count: 1, side: 'twitch' });
  await send('start');
  await send('sim-say', { name: 'Zed', side: 'twitch', text: '!scissors' });
  assert.deepEqual(await picked(), { picked: false }, 'a new round starts with no pick');
  t.mock.timers.tick(28_000);
  const house = expected(rpsOf(await state()).result, 'a result');
  assert.equal(house.house, true);
  assert.match(said(house.hands.streamer), /^(rock|paper|scissors)$/);
  assert.equal(made.game.state.phase, 'reveal');
});

// --- both games: what is kept across a restart, and every stage ---

test('the game and both games\' settings are kept across a restart, in the same file as before', async (t) => {
  const settingsFile = tempFile('settings.json');
  const first = await appWith(t, { settingsFile });
  await first.send('settings', { maxPlayers: 20 });
  await first.send('settings', { game: 'rps', graceSeconds: 3 });
  await until(() => at(JSON.parse(readFileSync(settingsFile, 'utf8')), 'game') === 'rps', 'the game saved');
  assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')), {
    joinSeconds: 60, roundSeconds: 300, maxPlayers: 20, auto: false,
    game: 'rps', rps: { joinSeconds: 30, voteSeconds: 20, graceSeconds: 3, pointsToWin: 1, auto: false },
  });
  const second = await appWith(t, { settingsFile });
  assert.equal((await second.state()).game, 'rps');
  assert.equal(rpsIn(second.app).state.settings.graceSeconds, 3);
  await second.send('settings', { game: 'trapdoors' });
  assert.equal(trapdoorsIn(second.app).state.settings.maxPlayers, 20);
});

test('both games start with auto off, also when it was on at the last stop', async (t) => {
  const settingsFile = tempFile('settings.json');
  writeFileSync(settingsFile, '{"joinSeconds":45,"auto":true,"game":"trapdoors","rps":{"joinSeconds":50,"auto":true}}');
  const { app: made, send } = await appWith(t, { settingsFile });
  assert.deepEqual([made.game.state.settings.joinSeconds, made.game.state.settings.auto], [45, false]);
  await send('settings', { game: 'rps' });
  assert.deepEqual([made.game.state.settings.joinSeconds, made.game.state.settings.auto], [50, false]);
});

test('in every stage of a Trapdoors round, End round stops it and what auto would open, and Open round works at once', async (t) => {
  const { app: made, send } = await appWith(t);
  const trapdoors = trapdoorsIn(made);
  for (const stage of ['idle', 'joining', 'running', 'finished']) {
    await send('settings', { auto: true });
    if (stage !== 'idle') await send('open');
    if (stage === 'running' || stage === 'finished') {
      await send('sim-join', { count: 2 });
      await send('start');
    }
    if (stage === 'finished') {
      const { startedAt, durationMs } = expected(trapdoors.state.round, 'a round');
      trapdoors.tick(startedAt + durationMs);
      assert.ok(trapdoors.state.reopenAt, 'auto is waiting to open the next round');
    }
    assert.equal(trapdoors.state.phase, stage);
    assert.equal((await send('end')).status, 200, stage);
    const { phase, joinEndsAt, reopenAt, settings } = trapdoors.state;
    assert.deepEqual([phase, joinEndsAt, reopenAt, settings.auto], ['idle', null, null, false], stage);
    trapdoors.tick(Date.now() + 60 * 60 * 1000);
    assert.equal(trapdoors.state.phase, 'idle', `nothing opens by itself after ${stage}`);
    assert.equal((await send('open')).status, 200, stage);
    assert.equal(trapdoors.state.phase, 'joining', stage);
    await send('end');
  }
});

test('in every stage of a match the split is answered, End match stops it and what auto would open, and Open match works at once', async (t) => {
  const { app: made, send } = await appWith(t);
  await send('settings', { game: 'rps' });
  const rps = rpsIn(made);
  const stages = ['idle', 'joining', 'vote', 'lock', 'reveal', 'finished'];
  for (const stage of stages) {
    await send('settings', { auto: true });
    if (stage !== 'idle') await send('open', { versus: 'chats' });
    if (stage !== 'idle' && stage !== 'joining') {
      for (const side of ['twitch', 'youtube']) await send('sim-join', { count: 1, side });
      await send('start');
      await send('sim-say', { name: 'Ann', text: '!rock', side: 'twitch' });
      await send('sim-say', { name: 'Bob', text: '!paper', side: 'youtube' });
    }
    while (rps.state.phase !== stage) rps.tick(expected(rps.state.endsAt, 'an end of the stage'));
    const split = await send('split');
    assert.equal(split.status, 200, stage);
    assert.deepEqual(Object.keys(expected(at(await split.json(), 'data'), 'a split')), ['twitch', 'youtube'], stage);
    assert.equal((await send('end')).status, 200, stage);
    assert.deepEqual([rps.state.phase, rps.state.endsAt, rps.state.settings.auto], ['idle', null, false], stage);
    rps.tick(Date.now() + 60 * 60 * 1000);
    assert.equal(rps.state.phase, 'idle', `nothing opens by itself after ${stage}`);
    assert.equal((await send('open', { versus: 'chats' })).status, 200, stage);
    assert.equal(rps.state.phase, 'joining', stage);
    await send('end');
  }
});

test('a settings file saved before there were two games still loads, and a bad game part is ignored', async (t) => {
  const old = tempFile('settings.json');
  writeFileSync(old, '{"joinSeconds":45,"roundSeconds":120,"maxPlayers":0,"auto":false}');
  const { app: made, state } = await appWith(t, { settingsFile: old });
  assert.equal((await state()).game, 'trapdoors');
  assert.equal(made.game.state.settings.joinSeconds, 45);

  for (const content of ['{"game":"chess"}', '{"game":"rps","rps":{"voteSeconds":1}}', '{"game":"rps","rps":[1]}']) {
    const settingsFile = tempFile('settings.json');
    writeFileSync(settingsFile, content);
    assert.equal((await (await appWith(t, { settingsFile })).state()).game, 'trapdoors', content);
  }
});

// --- choosing a game ---

const errorOf = async (res: Response): Promise<readonly [status: number, error: string]> => [res.status, await reasonOf(res)];

test('choosing the other game while a round is on is refused, and only a request that says so ends the round', async (t) => {
  const { send, state } = await appWith(t);
  assert.equal((await state()).isOn, false);
  await send('settings', { auto: true });
  await send('open');
  assert.equal((await state()).isOn, true);
  const [status, error] = await errorOf(await send('settings', { game: 'rps' }));
  assert.equal(status, 409);
  assert.match(error, /End the match or round/);
  assert.equal((await send('settings', { game: 'rps', end: 'yes' })).status, 409, 'only true ends it');
  assert.equal((await send('settings', { game: 'rps', end: true, voteSeconds: 1 })).status, 409);
  assert.equal((await state()).phase, 'joining', 'a refused change ends nothing');

  assert.equal((await send('settings', { game: 'rps', end: true })).status, 200);
  const rps = await state();
  assert.deepEqual([rps.game, rps.phase, rps.isOn], ['rps', 'idle', false]);
  await send('open');
  assert.equal((await send('settings', { game: 'rps', end: true })).status, 200);
  assert.equal((await state()).phase, 'joining', 'choosing the game that is already on ends nothing');
  await send('settings', { game: 'trapdoors', end: true });
  const back = await state();
  assert.deepEqual([back.game, back.phase, back.settings.auto], ['trapdoors', 'idle', false], 'ended as End round does');
});

test('a round that is over is not "on": the other game can be chosen without asking, unless auto is about to open the next one', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const { app: made, send, state } = await appWith(t);
  const finish = async (): Promise<void> => {
    await send('open');
    await send('sim-join', { count: 2 });
    await send('start');
    t.mock.timers.tick(60_000);
    assert.equal(made.game.state.phase, 'finished');
  };
  await finish();
  assert.equal((await state()).isOn, false);
  await send('settings', { auto: true });
  assert.equal((await state()).isOn, true, 'the next round opens by itself');
  assert.equal((await send('settings', { game: 'rps' })).status, 409);
  await send('settings', { auto: false });
  assert.equal((await send('settings', { game: 'rps' })).status, 200);
  await send('settings', { game: 'trapdoors' });
  assert.equal((await state()).phase, 'idle');
});

test('the pages are told which real chats are in the round or the match', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const real = async (state: ReadState): Promise<PublicState['realChats']> => (await state()).realChats;
  const none = await appWith(t);
  await none.send('open');
  assert.deepEqual(await real(none.state), [], 'fake chatters are not a real chat');

  const twitch = stubChat('twitch');
  const youtube = stubChat('youtube', 'error');
  const { app: made, send, state } = await appWith(t, { adapters: [twitch, youtube] });
  assert.deepEqual(await real(state), [], 'no round is on');
  await send('open');
  assert.deepEqual(await real(state), ['twitch']);
  youtube.report({ status: 'connected' });
  assert.deepEqual(await real(state), ['twitch', 'youtube'], 'connected while joining is open');
  await send('end');
  youtube.report({ status: 'error' });
  await send('open');
  await send('sim-join', { count: 2 });
  await send('start');
  youtube.report({ status: 'connected' });
  assert.equal(made.game.state.phase, 'running');
  assert.deepEqual(await real(state), ['twitch'], 'too late for this round');

  await send('settings', { game: 'rps', end: true });
  await send('open');
  assert.deepEqual(await real(state), ['twitch', 'youtube']);
  twitch.report({ status: 'error' });
  assert.deepEqual(await real(state), ['twitch', 'youtube'], 'a chat that dropped is still in the match');
  await send('end');
  await send('open');
  twitch.report({ status: 'connected' });
  assert.deepEqual(rpsOf(await state()).sides, ['streamer', 'youtube']);
  assert.deepEqual(await real(state), ['youtube'], 'Twitch chat is not a side of this match');
});

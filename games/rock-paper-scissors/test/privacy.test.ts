// The hard rule: votes are private until the reveal (docs/specs/rock-paper-scissors.md).
// This plays one round twice through the real server, with the same voters at the same
// times but different votes, and compares everything the public event stream sent.
// It also proves that the one request that tells the split, the dashboard's Show the split, is
// refused without the control token in every stage and leaves no trace on the public event stream.
// The streamer's pick, in a match of one chat against the streamer, is covered by the same rule: the same
// round with a different pick, a changed pick and no pick sends the same public event stream before the reveal.
// Votes from real YouTube chat are covered too: the same round is played with YouTube's voters typing through
// the real YouTube reader, against a local stand-in for YouTube's API, with votes delivered after the lock.
// A match of several rounds is covered too: the score, the clutch pick's name and everything else that comes from
// a round's votes is the same on the public event stream until that round's reveal.
// Never skip or weaken this test.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../../shared/server.ts';
import { createYouTubeAdapter, LAST_WAIT_SECONDS } from '../../../shared/adapters/youtube.ts';
import { startFakeYouTube, typingInto } from '../../../shared/dev/fake-youtube.ts';
import { at, expected } from '../../../shared/read.ts';
import { publicState } from '../../../shared/ui/stream.ts';
import type { StateOf } from '../../../shared/messages.ts';
import type { Result } from '../types.ts';

const TOKEN = 'test-token';
const YOUTUBE_KEY = 'SECRET-YOUTUBE-KEY';
const HAND_WORDS = /rock|paper|scissors/i;
const SECOND = 1000;

/** A message of the public event stream, without the id of the run. */
type Message = Omit<StateOf<'rps'>, 'bootId'>;
/** What the voters type: Ann, Bob, Cy, Dee, Dee again, and Ann again during the lock. */
type Hands = readonly [ann: string, bob: string, cy: string, dee: string, deeAgain: string, annLate: string];
/** The streamer's picks during the vote and during the lock. */
interface Picks { readonly vote?: string; readonly lock?: string }

/** The first message in what the event stream sent. */
const messageIn = (text: string) => publicState(JSON.parse(expected(text.match(/^data: (.*)$/m)?.[1], 'a message')));

const until = async (check: () => boolean | Promise<boolean>, what: string): Promise<void> => {
  for (let i = 0; i < 400; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${what}`);
};

/** The real YouTube reader connected to a stand-in for YouTube's chat. `type()` comes back when the message has reached the game. */
async function realYouTube() {
  const fake = await startFakeYouTube();
  const sleep = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 1));
  const adapter = createYouTubeAdapter({ apiKey: YOUTUBE_KEY, videoId: 'VID' }, { apiUrl: fake.apiUrl, sleep });
  const type = typingInto(fake, adapter);
  /** Comes back when this many connections were opened and counted. Finding the chat costs 1 unit and each connection 5. */
  const opened = (count: number): Promise<void> => until(() => adapter.quota().used === 1 + 5 * count, `connection ${count} to YouTube chat`);
  return { fake, adapter, type, opened };
}

/** Records the public event stream, the one the overlay and the full view read. It needs no token. */
async function recordEvents(base: string) {
  const events = expected((await fetch(`${base}/events`)).body, 'an event stream').getReader();
  let received = '';
  const reading = (async () => {
    const decoder = new TextDecoder();
    for (;;) {
      const { value, done } = await events.read();
      if (done) return;
      received += decoder.decode(value, { stream: true });
    }
  })().catch(() => {});
  return {
    /** Every message up to the end of the match, in order. */
    async untilFinished(): Promise<Message[]> {
      await until(() => received.includes('"phase":"finished"'), 'the end of the match on the event stream');
      await events.cancel();
      await reading;
      // bootId is a random id for this run of the server, there so the dashboard reloads after a restart.
      // It is made before any vote exists. Everything else, the server's time stamp included, is compared.
      return received.split('\n\n').filter(Boolean).map((frame) => {
        const state = messageIn(frame);
        if (state.game !== 'rps') throw new Error('Expected a message of rock paper scissors.');
        const { bootId, ...message } = state;
        assert.equal(typeof bootId, 'string');
        return message;
      });
    },
  };
}

const STAGES = ['idle', 'joining', 'vote', 'lock', 'reveal', 'finished'];
const NO_VOTES = { rock: 0, paper: 0, scissors: 0 };

/**
 * One round, from Open match to the end of the match. `hands` are what the voters type, in this order:
 * Ann, Bob, Cy, Dee, Dee again, and Ann again during the lock.
 * In every stage the split, a pick and "picked" are asked for without the token, and must be refused.
 * @param splits when given, the split is also asked for with the token in every stage, and kept here by stage
 * @param picks when given, the match is Twitch chat against the streamer, who picks
 *   these hands during the vote and during the lock. YouTube's chatters still type, and are not in the match.
 * @param isRealYouTube YouTube's chatters type in a stand-in for YouTube's chat, which the real YouTube reader
 *   is connected to. Dee's second vote is typed in time and handed over after the lock. So is a first vote by Eli, who
 *   types what Dee first typed. Fay types what Ann typed, after the lock ended: it must not count.
 * @returns every message the public event stream sent, in order
 */
async function recordRound(t: TestContext, hands: Hands, splits?: Record<string, unknown>, picks?: Picks, isRealYouTube = false): Promise<Message[]> {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const youtube = isRealYouTube ? await realYouTube() : null;
  const app = createApp({ token: TOKEN, seed: 7, adapters: youtube ? [youtube.adapter] : [] });
  await app.listen(0);
  t.after(() => { app.close(); youtube?.fake.close(); });
  const base = `http://127.0.0.1:${app.port}`;
  const send = async (path: string, body: object = {}): Promise<void> => {
    const res = await fetch(`${base}/api/${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Token': TOKEN }, body: JSON.stringify(body),
    });
    assert.equal(res.status, 200, path);
  };
  const say = async (name: string, side: string, text: string): Promise<void> => (youtube && side === 'youtube' ? youtube.type(name, text) : send('sim-say', { name, side, text }));
  const connected = async (): Promise<boolean> => {
    const one = expected((await fetch(`${base}/events`)).body, 'an event stream').getReader();
    const { value } = await one.read();
    await one.cancel();
    return messageIn(new TextDecoder().decode(value)).chats.some((chat) => chat.platform === 'youtube' && chat.status === 'connected');
  };
  const ask = (path: string, token: string | null, body: object = {}): Promise<Response> => fetch(`${base}/api/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(token && { 'X-Control-Token': token }) }, body: JSON.stringify(body),
  });
  const askSplit = (token: string | null): Promise<Response> => ask('split', token);
  // What the dashboard gets back for a pick, and for asking whether there is one: neither may say which hand.
  const pick = async (hand: string | undefined): Promise<void> => {
    if (!hand) return;
    const res = await ask('pick', TOKEN, { hand });
    assert.equal(res.status, 200, 'pick');
    assert.deepEqual(await res.json(), { success: true, data: null, error: null }, 'the answer to a pick carries nothing');
    assert.deepEqual(await (await ask('picked', TOKEN)).json(), { success: true, data: { picked: true }, error: null });
  };
  const asked: string[] = [];
  const atStage = async (stage: string): Promise<void> => {
    assert.equal(app.game.state.phase, stage);
    asked.push(stage);
    for (const token of [null, 'wrong-token']) {
      const res = await askSplit(token);
      assert.equal(res.status, 403, `the split without the token, ${stage}`);
      assert.deepEqual(Object.keys(await res.json()).sort(), ['error', 'success'], 'a refusal carries no data');
      for (const [path, body] of [['pick', { hand: 'rock' }], ['picked', {}]] as const) {
        const refused = await ask(path, token, body);
        assert.equal(refused.status, 403, `${path} without the token, ${stage}`);
        assert.deepEqual(Object.keys(await refused.json()).sort(), ['error', 'success'], 'a refusal carries no data');
      }
    }
    if (!splits) return;
    const res = await askSplit(TOKEN);
    assert.equal(res.status, 200, `the split with the token, ${stage}`);
    splits[stage] = at(await res.json(), 'data');
  };

  await send('settings', { game: 'rps' });
  // The recording starts with YouTube chat connected, so every run starts the same.
  if (youtube) await until(connected, 'YouTube chat to connect');
  const events = await recordEvents(base);

  await atStage('idle');
  // With only YouTube chat connected the match would be that chat against the streamer. Here Twitch chat's side is fake chatters.
  await send('open', picks ? { versus: 'streamer' } : youtube ? { versus: 'chats' } : {});
  await youtube?.opened(1);
  await say('Ann', 'twitch', '!join');
  await say('Bob', 'youtube', '!join');
  await atStage('joining');
  t.mock.timers.tick(30 * SECOND);

  const [ann, bob, cy, dee, deeAgain, annLate] = hands;
  t.mock.timers.tick(2 * SECOND);
  await say('Ann', 'twitch', ann);
  t.mock.timers.tick(3 * SECOND);
  await say('Bob', 'youtube', bob);
  await say('Cy', 'twitch', cy);
  await pick(picks?.vote);
  await atStage('vote');
  t.mock.timers.tick(5 * SECOND);
  await say('Dee', 'youtube', dee);
  t.mock.timers.tick(4 * SECOND);
  // Real YouTube chat hands this one over only after the lock.
  const deeTypedAt = Date.now();
  if (!youtube) await say('Dee', 'youtube', deeAgain);
  t.mock.timers.tick(6 * SECOND);
  t.mock.timers.tick(3 * SECOND);
  await say('Ann', 'twitch', annLate);
  await pick(picks?.lock);
  await atStage('lock');
  t.mock.timers.tick(5 * SECOND);
  if (youtube) {
    // The lock is over. The reveal waits for what YouTube hands over late.
    assert.equal(app.game.state.phase, 'lock');
    await youtube.type('Dee', deeAgain, deeTypedAt);
    await youtube.type('Eli', dee, Date.now() - SECOND);
    await youtube.type('Fay', ann, Date.now() + 1);
    t.mock.timers.tick(LAST_WAIT_SECONDS * SECOND);
    await until(() => app.game.state.phase === 'reveal', 'the reveal, after the wait for YouTube chat');
  }
  await atStage('reveal');
  t.mock.timers.tick(8 * SECOND);
  await atStage('finished');
  assert.deepEqual(asked, STAGES);

  return events.untilFinished();
}

/** The rounds or matches of a test, by the name of the run. */
type Runs = Record<string, readonly Message[]>;
type Recorded = readonly Message[] | undefined;
const recorded = (messages: Recorded): readonly Message[] => expected(messages, 'a recorded run');
const beforeReveal = (messages: Recorded): readonly Message[] => recorded(messages).slice(0, recorded(messages).findIndex((message) => message.phase === 'reveal'));
/** The result in the first reveal. */
const resultIn = (messages: Recorded): Result => expected(recorded(messages).find((message) => message.phase === 'reveal')?.result, 'a result');

test('the public event stream is the same before the reveal whatever was voted', async (t) => {
  const rounds: Runs = {};
  await t.test('run 1', async (t) => { rounds.first = await recordRound(t, ['!rock', '!paper', '!rock', '!scissors', '!paper', '!scissors']); });
  await t.test('run 2', async (t) => { rounds.second = await recordRound(t, ['!paper', '!s', '!scissors', '!r', '!rock', '!paper']); });
  const first = beforeReveal(rounds.first);
  const second = beforeReveal(rounds.second);

  // The recording really covers a whole vote: every stage, and the voter counts going up.
  assert.deepEqual([...new Set(first.map((message) => message.phase))], ['idle', 'joining', 'vote', 'lock']);
  assert.ok(first.every((message) => message.game === 'rps'));
  assert.deepEqual(first.at(-1)?.voters, { twitch: 2, youtube: 2 });
  assert.ok(first.filter((message) => message.phase === 'vote').length >= 5);

  assert.deepEqual(first, second, 'a message before the reveal depended on the votes');
  for (const message of [...first, ...second]) {
    assert.doesNotMatch(JSON.stringify(message), HAND_WORDS, 'a message before the reveal names a hand');
  }

  // Run 3 is run 1 again, with the split asked for in every stage, as the dashboard does after Show the split.
  const splits: Record<string, unknown> = {};
  await t.test('run 3', async (t) => { rounds.third = await recordRound(t, ['!rock', '!paper', '!rock', '!scissors', '!paper', '!scissors'], splits); });
  assert.deepEqual(rounds.third, rounds.first, 'asking for the split changed the public event stream');
  // The request really told the split, so the comparison above means something.
  assert.deepEqual(Object.keys(splits), STAGES);
  assert.deepEqual(splits.joining, { twitch: NO_VOTES, youtube: NO_VOTES });
  assert.deepEqual(splits.vote, { twitch: { ...NO_VOTES, rock: 2 }, youtube: { ...NO_VOTES, paper: 1 } });
  assert.deepEqual(splits.lock, { twitch: { rock: 1, paper: 0, scissors: 1 }, youtube: { ...NO_VOTES, paper: 2 } });

  // And the two runs really were different rounds: the reveals differ.
  const reveal = resultIn;
  assert.equal(reveal(rounds.first).hands.youtube, 'paper');
  assert.deepEqual(reveal(rounds.first).split, { twitch: { rock: 1, paper: 0, scissors: 1 }, youtube: { rock: 0, paper: 2, scissors: 0 } });
  assert.deepEqual(reveal(rounds.second).split, { twitch: { rock: 0, paper: 1, scissors: 1 }, youtube: { rock: 1, paper: 0, scissors: 1 } });
});

test('the public event stream is the same before the reveal whatever real YouTube chat voted, on time or delivered late', async (t) => {
  const rounds: Runs = {};
  const splits: Record<string, unknown> = {};
  await t.test('run 1', async (t) => { rounds.first = await recordRound(t, ['!rock', '!paper', '!rock', '!scissors', '!paper', '!scissors'], splits, undefined, true); });
  await t.test('run 2', async (t) => { rounds.second = await recordRound(t, ['!paper', '!s', '!scissors', '!r', '!rock', '!paper'], undefined, undefined, true); });
  const first = beforeReveal(rounds.first);
  const second = beforeReveal(rounds.second);

  // The recording really is a whole vote with YouTube chat connected and voting, the wait after the lock included.
  assert.deepEqual([...new Set(first.map((message) => message.phase))], ['idle', 'joining', 'vote', 'lock']);
  assert.ok(first.every((message) => message.chats.some((chat) => chat.platform === 'youtube' && chat.status === 'connected')));
  assert.match(expected(first.at(-1)?.youtubeNote, 'what YouTube costs'), /this app has used about \d+ of YouTube's/);
  const lockEnded = expected(first.find((message) => message.phase === 'lock')?.endsAt, 'the end of the lock');
  assert.deepEqual(first.at(-1)?.voters, { twitch: 2, youtube: 3 }, 'Bob, Dee and Eli: the vote delivered after the lock is counted');
  assert.equal(first.at(-1)?.now, lockEnded, 'that count went out after the lock had ended');

  assert.deepEqual(first, second, 'a message before the reveal depended on a YouTube vote');
  for (const message of [...recorded(rounds.first), ...recorded(rounds.second)]) assert.doesNotMatch(JSON.stringify(message), new RegExp(YOUTUBE_KEY), 'a message holds the API key');
  for (const message of [...first, ...second]) assert.doesNotMatch(JSON.stringify(message), HAND_WORDS, 'a message before the reveal names a hand');

  // The split the dashboard asked for with the token did hold YouTube's votes, so the comparison above means something.
  assert.deepEqual(at(splits.vote, 'youtube'), { ...NO_VOTES, paper: 1 });
  assert.deepEqual(at(splits.lock, 'youtube'), { rock: 0, paper: 1, scissors: 1 }, 'Dee\'s second vote is not in yet: YouTube has not handed it over');
  // And the two runs really were different rounds. Dee's change and Eli's vote came after the lock; Fay was too late.
  const reveal = resultIn;
  assert.deepEqual(reveal(rounds.first).split.youtube, { rock: 0, paper: 2, scissors: 1 });
  assert.deepEqual(reveal(rounds.second).split.youtube, { rock: 2, paper: 0, scissors: 1 });
  assert.equal(reveal(rounds.first).hands.youtube, 'paper');
  assert.equal(reveal(rounds.second).hands.youtube, 'rock');
});

test('the public event stream is the same before the reveal whatever the streamer picked, changed or did not pick', async (t) => {
  // Twitch chat throws scissors every time. The streamer never ends on scissors here: a draw would be replayed.
  const hands: Hands = ['!scissors', '!paper', '!scissors', '!scissors', '!paper', '!scissors'];
  const picks: Readonly<Record<string, Picks>> = { none: {}, rock: { vote: 'rock' }, paper: { vote: 'paper' }, changed: { vote: 'paper', lock: 'rock' }, late: { lock: 'paper' } };
  const rounds: Runs = {};
  const splits: Record<string, Record<string, unknown>> = {};
  for (const [name, picked] of Object.entries(picks)) {
    splits[name] = {};
    await t.test(name, async (t) => { rounds[name] = await recordRound(t, hands, splits[name], picked); });
  }
  const none = beforeReveal(rounds.none);

  // The recording really is a whole vote of one chat against the streamer.
  assert.deepEqual([...new Set(none.map((message) => message.phase))], ['idle', 'joining', 'vote', 'lock']);
  assert.deepEqual(none.at(-1)?.sides, ['twitch', 'streamer']);
  assert.deepEqual(none.at(-1)?.voters, { twitch: 2, streamer: 0 }, 'the pick is never counted where viewers can see it');

  for (const [name, messages] of Object.entries(rounds)) {
    assert.deepEqual(beforeReveal(messages), none, `a message before the reveal depended on the streamer's pick: ${name}`);
    for (const message of beforeReveal(messages)) assert.doesNotMatch(JSON.stringify(message), HAND_WORDS, 'a message before the reveal names a hand');
    // Show the split is the chat's votes. The pick is not in it, whatever it was and even after the reveal.
    assert.deepEqual(splits[name], splits.none, `the split told something about the streamer's pick: ${name}`);
  }
  assert.deepEqual(splits.none?.vote, { twitch: { ...NO_VOTES, scissors: 2 } });

  // And the runs really were different rounds: the reveals differ.
  const reveal = (name: string): Result => resultIn(rounds[name]);
  assert.deepEqual(Object.fromEntries(['rock', 'paper', 'changed', 'late'].map((name) => [name, reveal(name).hands.streamer])), { rock: 'rock', paper: 'paper', changed: 'rock', late: 'paper' });
  assert.ok(['rock', 'paper', 'changed', 'late'].every((name) => reveal(name).house === false));
  assert.equal(reveal('none').house, true, 'with no pick the house picked, and only the reveal says so');
  assert.match(expected(reveal('none').hands.streamer, 'a hand'), /^(rock|paper)$/);
  assert.equal(reveal('none').hands.twitch, 'scissors');
});

// --- a match of several rounds ---

/** Who votes what in a round. The same four people vote at the same times in every round of every run. */
type Votes = Readonly<Record<'Ann' | 'Cy' | 'Bob' | 'Dee', string>>;
const TWITCH_WINS: Votes = { Ann: '!rock', Cy: '!rock', Bob: '!scissors', Dee: '!scissors' };
const YOUTUBE_WINS: Votes = { Ann: '!rock', Cy: '!rock', Bob: '!paper', Dee: '!paper' };
/** Twitch chat wins again, with the hands and the voters who chose the winning one changed. */
const OTHER_WIN: Votes = { Ann: '!scissors', Cy: '!scissors', Bob: '!paper', Dee: '!paper' };

/**
 * A whole match to 2 points, Twitch chat (fake chatters) against real YouTube chat through the stand-in.
 * In every round Dee's vote is typed in time and handed over after the lock. From round 2 on, Eli's vote
 * from the round before is handed over late, and must not count.
 * @returns every message the public event stream sent, in order
 */
async function recordMatch(t: TestContext, rounds: readonly Votes[]): Promise<Message[]> {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const { fake, adapter, type, opened } = await realYouTube();
  const app = createApp({ token: TOKEN, seed: 7, adapters: [adapter] });
  const isFound = new Promise<void>((resolve) => {
    const { start } = adapter;
    adapter.start = (onMessage, onStatus) => start(onMessage, (status) => { onStatus(status); if (status.status === 'connected') resolve(); });
  });
  await app.listen(0);
  t.after(() => { app.close(); fake.close(); });
  const base = `http://127.0.0.1:${app.port}`;
  const send = async (path: string, body: object = {}): Promise<void> => {
    const res = await fetch(`${base}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Token': TOKEN }, body: JSON.stringify(body) });
    assert.equal(res.status, 200, path);
  };
  const twitch = (name: string, text: string): Promise<void> => send('sim-say', { name, side: 'twitch', text });

  const stage = (): string => app.game.state.phase;

  await isFound;
  await send('settings', { game: 'rps', pointsToWin: 2 });
  const events = await recordEvents(base);
  await send('open', { versus: 'chats' });
  await opened(1);
  await twitch('Ann', '!join');
  await type('Bob', '!join');
  t.mock.timers.tick(30 * SECOND);

  for (const [index, votes] of rounds.entries()) {
    assert.deepEqual([app.game.state.phase, app.game.state.round], ['vote', index + 1]);
    t.mock.timers.tick(2 * SECOND);
    await twitch('Ann', votes.Ann);
    await twitch('Cy', votes.Cy);
    // Eli's goes first: it is not handed on, and by the time Bob's is in, it has been dealt with.
    if (index > 0) fake.say('Eli', expected(rounds[index - 1], 'the round before').Bob, Date.now() - 20 * SECOND);
    await type('Bob', votes.Bob);
    t.mock.timers.tick(17 * SECOND);
    const deeTypedAt = Date.now();
    t.mock.timers.tick(9 * SECOND);
    assert.equal(app.game.state.phase, 'lock', 'waiting for what YouTube hands over late');
    await type('Dee', votes.Dee, deeTypedAt);
    t.mock.timers.tick(LAST_WAIT_SECONDS * SECOND);
    await until(() => app.game.state.phase === 'reveal', 'the reveal');
    t.mock.timers.tick(8 * SECOND);
    if (stage() === 'vote') await opened(index + 2);
  }
  return events.untilFinished();
}

/** The messages before the reveal of this round, counted from 1. Earlier reveals are in them. */
const beforeRevealOf = (messages: Recorded, round: number): readonly Message[] => recorded(messages).slice(0, recorded(messages).findIndex((message) => message.phase === 'reveal' && message.round === round));
/** The result of a reveal, and who its clutch pick names. */
const resultOf = (message: Message | undefined): Result => expected(message?.result, 'a result');
const clutchOf = ({ clutch }: Result): string => expected(clutch, 'a clutch pick').name;

test('a match of several rounds: the public event stream is the same until each reveal, whatever that round\'s votes were', async (t) => {
  const usual = [TWITCH_WINS, YOUTUBE_WINS, TWITCH_WINS];
  const matches: Runs = {};
  const play = (name: string, rounds: readonly Votes[]): Promise<void> => t.test(name, async (t) => { matches[name] = await recordMatch(t, rounds); });
  await play('usual', usual);
  // The same match with the votes of one round changed. Round 1 changes who wins; the others also change the clutch pick.
  await play('round 1 differs', [YOUTUBE_WINS, TWITCH_WINS, TWITCH_WINS]);
  await play('round 2 differs', [TWITCH_WINS, OTHER_WIN]);
  await play('round 3 differs', [TWITCH_WINS, YOUTUBE_WINS, YOUTUBE_WINS]);

  const reveals = (name: string): readonly Message[] => recorded(matches[name]).filter((message) => message.phase === 'reveal');
  for (const round of [1, 2, 3]) {
    const expected = beforeRevealOf(matches.usual, round);
    const changed = beforeRevealOf(matches[`round ${round} differs`], round);
    assert.ok(expected.filter((message) => message.phase === 'vote' && message.round === round).length >= 4, 'the recording covers this round\'s vote');
    assert.deepEqual(changed, expected, `a message before the reveal of round ${round} depended on that round's votes`);
    // The change was a real one: the reveals differ, in the hands and in who is named.
    const [one, other] = [resultOf(reveals('usual')[round - 1]), resultOf(reveals(`round ${round} differs`)[round - 1])];
    assert.notDeepEqual(one.split, other.split);
    assert.notEqual(clutchOf(one), clutchOf(other));
  }
  for (const message of Object.values(matches).flat()) {
    assert.doesNotMatch(JSON.stringify(message), new RegExp(YOUTUBE_KEY), 'a message holds the API key');
    if (message.phase === 'reveal' || message.phase === 'finished') continue;
    assert.equal(message.result, null, 'the last round\'s result is gone when the next vote opens');
    assert.doesNotMatch(JSON.stringify(message), /clutch/i);
    assert.doesNotMatch(JSON.stringify(message), HAND_WORDS);
  }

  // The match itself: every round counted four votes, Dee's late one included and Eli's old one left out.
  assert.deepEqual(reveals('usual').map((message) => message.voters), usual.map(() => ({ twitch: 2, youtube: 2 })));
  assert.deepEqual(reveals('usual').map((message) => message.score), [{ twitch: 1, youtube: 0 }, { twitch: 1, youtube: 1 }, { twitch: 2, youtube: 1 }]);
  assert.equal(matches.usual?.at(-1)?.winner, 'twitch');
  assert.equal(reveals('round 2 differs').length, 2, '2 to 0 ends the match');
});

test('the split is refused while Trapdoors is the selected game', async (t) => {
  const app = createApp({ token: TOKEN });
  await app.listen(0);
  t.after(() => app.close());
  const res = await fetch(`http://127.0.0.1:${app.port}/api/split`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Token': TOKEN }, body: '{}',
  });
  assert.equal(res.status, 409);
});

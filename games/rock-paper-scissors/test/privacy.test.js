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
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../../shared/server.js';
import { createYouTubeAdapter, LAST_WAIT_SECONDS } from '../../../shared/adapters/youtube.ts';
import { startFakeYouTube, typingInto } from '../../../shared/dev/fake-youtube.js';

const TOKEN = 'test-token';
const YOUTUBE_KEY = 'SECRET-YOUTUBE-KEY';
const HAND_WORDS = /rock|paper|scissors/i;
const SECOND = 1000;

const until = async (check, what) => {
  for (let i = 0; i < 400; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${what}`);
};

/** The real YouTube reader connected to a stand-in for YouTube's chat. `type()` comes back when the message has reached the game. */
async function realYouTube() {
  const fake = await startFakeYouTube();
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 1));
  const adapter = createYouTubeAdapter({ apiKey: YOUTUBE_KEY, videoId: 'VID' }, { apiUrl: fake.apiUrl, sleep });
  const type = typingInto(fake, adapter);
  /** Comes back when this many connections were opened and counted. Finding the chat costs 1 unit and each connection 5. */
  const opened = (count) => until(() => adapter.quota().used === 1 + 5 * count, `connection ${count} to YouTube chat`);
  return { fake, adapter, type, opened };
}

/** Records the public event stream, the one the overlay and the full view read. It needs no token. */
async function recordEvents(base) {
  const events = (await fetch(`${base}/events`)).body.getReader();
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
    async untilFinished() {
      await until(() => received.includes('"phase":"finished"'), 'the end of the match on the event stream');
      await events.cancel();
      await reading;
      // bootId is a random id for this run of the server, there so the dashboard reloads after a restart.
      // It is made before any vote exists. Everything else, the server's time stamp included, is compared.
      return received.split('\n\n').filter(Boolean).map((frame) => {
        const { bootId, ...message } = JSON.parse(frame.match(/^data: (.*)$/m)[1]);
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
 * @param {Record<string, object>} [splits] when given, the split is also asked for with the token in every stage, and kept here by stage
 * @param {{vote?: string, lock?: string}} [picks] when given, the match is Twitch chat against the streamer, who picks
 *   these hands during the vote and during the lock. YouTube's chatters still type, and are not in the match.
 * @param {boolean} [isRealYouTube] YouTube's chatters type in a stand-in for YouTube's chat, which the real YouTube reader
 *   is connected to. Dee's second vote is typed in time and handed over after the lock. So is a first vote by Eli, who
 *   types what Dee first typed. Fay types what Ann typed, after the lock ended: it must not count.
 * @returns {Promise<object[]>} every message the public event stream sent, in order
 */
async function recordRound(t, hands, splits, picks, isRealYouTube = false) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const youtube = isRealYouTube ? await realYouTube() : null;
  const app = createApp({ token: TOKEN, seed: 7, adapters: youtube ? [youtube.adapter] : [] });
  await app.listen(0);
  t.after(() => { app.close(); youtube?.fake.close(); });
  const base = `http://127.0.0.1:${app.port}`;
  const send = async (path, body = {}) => {
    const res = await fetch(`${base}/api/${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Token': TOKEN }, body: JSON.stringify(body),
    });
    assert.equal(res.status, 200, path);
  };
  const say = async (name, side, text) => (youtube && side === 'youtube' ? youtube.type(name, text) : send('sim-say', { name, side, text }));
  const connected = async () => {
    const one = (await fetch(`${base}/events`)).body.getReader();
    const { value } = await one.read();
    await one.cancel();
    return JSON.parse(new TextDecoder().decode(value).match(/^data: (.*)$/m)[1]).chats.some((chat) => chat.platform === 'youtube' && chat.status === 'connected');
  };
  const ask = (path, token, body = {}) => fetch(`${base}/api/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(token && { 'X-Control-Token': token }) }, body: JSON.stringify(body),
  });
  const askSplit = (token) => ask('split', token);
  // What the dashboard gets back for a pick, and for asking whether there is one: neither may say which hand.
  const pick = async (hand) => {
    if (!hand) return;
    const res = await ask('pick', TOKEN, { hand });
    assert.equal(res.status, 200, 'pick');
    assert.deepEqual(await res.json(), { success: true, data: null, error: null }, 'the answer to a pick carries nothing');
    assert.deepEqual(await (await ask('picked', TOKEN)).json(), { success: true, data: { picked: true }, error: null });
  };
  const asked = [];
  const atStage = async (stage) => {
    assert.equal(app.game.state.phase, stage);
    asked.push(stage);
    for (const token of [null, 'wrong-token']) {
      const res = await askSplit(token);
      assert.equal(res.status, 403, `the split without the token, ${stage}`);
      assert.deepEqual(Object.keys(await res.json()).sort(), ['error', 'success'], 'a refusal carries no data');
      for (const [path, body] of [['pick', { hand: 'rock' }], ['picked', {}]]) {
        const refused = await ask(path, token, body);
        assert.equal(refused.status, 403, `${path} without the token, ${stage}`);
        assert.deepEqual(Object.keys(await refused.json()).sort(), ['error', 'success'], 'a refusal carries no data');
      }
    }
    if (!splits) return;
    const res = await askSplit(TOKEN);
    assert.equal(res.status, 200, `the split with the token, ${stage}`);
    splits[stage] = (await res.json()).data;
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

const beforeReveal = (messages) => messages.slice(0, messages.findIndex((message) => message.phase === 'reveal'));

test('the public event stream is the same before the reveal whatever was voted', async (t) => {
  const rounds = {};
  await t.test('run 1', async (t) => { rounds.first = await recordRound(t, ['!rock', '!paper', '!rock', '!scissors', '!paper', '!scissors']); });
  await t.test('run 2', async (t) => { rounds.second = await recordRound(t, ['!paper', '!s', '!scissors', '!r', '!rock', '!paper']); });
  const first = beforeReveal(rounds.first);
  const second = beforeReveal(rounds.second);

  // The recording really covers a whole vote: every stage, and the voter counts going up.
  assert.deepEqual([...new Set(first.map((message) => message.phase))], ['idle', 'joining', 'vote', 'lock']);
  assert.ok(first.every((message) => message.game === 'rps'));
  assert.deepEqual(first.at(-1).voters, { twitch: 2, youtube: 2 });
  assert.ok(first.filter((message) => message.phase === 'vote').length >= 5);

  assert.deepEqual(first, second, 'a message before the reveal depended on the votes');
  for (const message of [...first, ...second]) {
    assert.doesNotMatch(JSON.stringify(message), HAND_WORDS, 'a message before the reveal names a hand');
  }

  // Run 3 is run 1 again, with the split asked for in every stage, as the dashboard does after Show the split.
  const splits = {};
  await t.test('run 3', async (t) => { rounds.third = await recordRound(t, ['!rock', '!paper', '!rock', '!scissors', '!paper', '!scissors'], splits); });
  assert.deepEqual(rounds.third, rounds.first, 'asking for the split changed the public event stream');
  // The request really told the split, so the comparison above means something.
  assert.deepEqual(Object.keys(splits), STAGES);
  assert.deepEqual(splits.joining, { twitch: NO_VOTES, youtube: NO_VOTES });
  assert.deepEqual(splits.vote, { twitch: { ...NO_VOTES, rock: 2 }, youtube: { ...NO_VOTES, paper: 1 } });
  assert.deepEqual(splits.lock, { twitch: { rock: 1, paper: 0, scissors: 1 }, youtube: { ...NO_VOTES, paper: 2 } });

  // And the two runs really were different rounds: the reveals differ.
  const reveal = (messages) => messages.find((message) => message.phase === 'reveal').result;
  assert.equal(reveal(rounds.first).hands.youtube, 'paper');
  assert.deepEqual(reveal(rounds.first).split, { twitch: { rock: 1, paper: 0, scissors: 1 }, youtube: { rock: 0, paper: 2, scissors: 0 } });
  assert.deepEqual(reveal(rounds.second).split, { twitch: { rock: 0, paper: 1, scissors: 1 }, youtube: { rock: 1, paper: 0, scissors: 1 } });
});

test('the public event stream is the same before the reveal whatever real YouTube chat voted, on time or delivered late', async (t) => {
  const rounds = {};
  const splits = {};
  await t.test('run 1', async (t) => { rounds.first = await recordRound(t, ['!rock', '!paper', '!rock', '!scissors', '!paper', '!scissors'], splits, undefined, true); });
  await t.test('run 2', async (t) => { rounds.second = await recordRound(t, ['!paper', '!s', '!scissors', '!r', '!rock', '!paper'], undefined, undefined, true); });
  const first = beforeReveal(rounds.first);
  const second = beforeReveal(rounds.second);

  // The recording really is a whole vote with YouTube chat connected and voting, the wait after the lock included.
  assert.deepEqual([...new Set(first.map((message) => message.phase))], ['idle', 'joining', 'vote', 'lock']);
  assert.ok(first.every((message) => message.chats.some((chat) => chat.platform === 'youtube' && chat.status === 'connected')));
  assert.match(first.at(-1).youtubeNote, /this app has used about \d+ of YouTube's/);
  const lockEnded = first.find((message) => message.phase === 'lock').endsAt;
  assert.deepEqual(first.at(-1).voters, { twitch: 2, youtube: 3 }, 'Bob, Dee and Eli: the vote delivered after the lock is counted');
  assert.equal(first.at(-1).now, lockEnded, 'that count went out after the lock had ended');

  assert.deepEqual(first, second, 'a message before the reveal depended on a YouTube vote');
  for (const message of [...rounds.first, ...rounds.second]) assert.doesNotMatch(JSON.stringify(message), new RegExp(YOUTUBE_KEY), 'a message holds the API key');
  for (const message of [...first, ...second]) assert.doesNotMatch(JSON.stringify(message), HAND_WORDS, 'a message before the reveal names a hand');

  // The split the dashboard asked for with the token did hold YouTube's votes, so the comparison above means something.
  assert.deepEqual(splits.vote.youtube, { ...NO_VOTES, paper: 1 });
  assert.deepEqual(splits.lock.youtube, { rock: 0, paper: 1, scissors: 1 }, 'Dee\'s second vote is not in yet: YouTube has not handed it over');
  // And the two runs really were different rounds. Dee's change and Eli's vote came after the lock; Fay was too late.
  const reveal = (messages) => messages.find((message) => message.phase === 'reveal').result;
  assert.deepEqual(reveal(rounds.first).split.youtube, { rock: 0, paper: 2, scissors: 1 });
  assert.deepEqual(reveal(rounds.second).split.youtube, { rock: 2, paper: 0, scissors: 1 });
  assert.equal(reveal(rounds.first).hands.youtube, 'paper');
  assert.equal(reveal(rounds.second).hands.youtube, 'rock');
});

test('the public event stream is the same before the reveal whatever the streamer picked, changed or did not pick', async (t) => {
  // Twitch chat throws scissors every time. The streamer never ends on scissors here: a draw would be replayed.
  const hands = ['!scissors', '!paper', '!scissors', '!scissors', '!paper', '!scissors'];
  const picks = { none: {}, rock: { vote: 'rock' }, paper: { vote: 'paper' }, changed: { vote: 'paper', lock: 'rock' }, late: { lock: 'paper' } };
  const rounds = {};
  const splits = {};
  for (const [name, picked] of Object.entries(picks)) {
    splits[name] = {};
    await t.test(name, async (t) => { rounds[name] = await recordRound(t, hands, splits[name], picked); });
  }
  const none = beforeReveal(rounds.none);

  // The recording really is a whole vote of one chat against the streamer.
  assert.deepEqual([...new Set(none.map((message) => message.phase))], ['idle', 'joining', 'vote', 'lock']);
  assert.deepEqual(none.at(-1).sides, ['twitch', 'streamer']);
  assert.deepEqual(none.at(-1).voters, { twitch: 2, streamer: 0 }, 'the pick is never counted where viewers can see it');

  for (const [name, messages] of Object.entries(rounds)) {
    assert.deepEqual(beforeReveal(messages), none, `a message before the reveal depended on the streamer's pick: ${name}`);
    for (const message of beforeReveal(messages)) assert.doesNotMatch(JSON.stringify(message), HAND_WORDS, 'a message before the reveal names a hand');
    // Show the split is the chat's votes. The pick is not in it, whatever it was and even after the reveal.
    assert.deepEqual(splits[name], splits.none, `the split told something about the streamer's pick: ${name}`);
  }
  assert.deepEqual(splits.none.vote, { twitch: { ...NO_VOTES, scissors: 2 } });

  // And the runs really were different rounds: the reveals differ.
  const reveal = (name) => rounds[name].find((message) => message.phase === 'reveal').result;
  assert.deepEqual(Object.fromEntries(['rock', 'paper', 'changed', 'late'].map((name) => [name, reveal(name).hands.streamer])), { rock: 'rock', paper: 'paper', changed: 'rock', late: 'paper' });
  assert.ok(['rock', 'paper', 'changed', 'late'].every((name) => reveal(name).house === false));
  assert.equal(reveal('none').house, true, 'with no pick the house picked, and only the reveal says so');
  assert.match(reveal('none').hands.streamer, /^(rock|paper)$/);
  assert.equal(reveal('none').hands.twitch, 'scissors');
});

// --- a match of several rounds ---

/** Who votes what in a round. The same four people vote at the same times in every round of every run. */
const TWITCH_WINS = { Ann: '!rock', Cy: '!rock', Bob: '!scissors', Dee: '!scissors' };
const YOUTUBE_WINS = { Ann: '!rock', Cy: '!rock', Bob: '!paper', Dee: '!paper' };
/** Twitch chat wins again, with the hands and the voters who chose the winning one changed. */
const OTHER_WIN = { Ann: '!scissors', Cy: '!scissors', Bob: '!paper', Dee: '!paper' };

/**
 * A whole match to 2 points, Twitch chat (fake chatters) against real YouTube chat through the stand-in.
 * In every round Dee's vote is typed in time and handed over after the lock. From round 2 on, Eli's vote
 * from the round before is handed over late, and must not count.
 * @param {Record<string, string>[]} rounds
 * @returns {Promise<object[]>} every message the public event stream sent, in order
 */
async function recordMatch(t, rounds) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const { fake, adapter, type, opened } = await realYouTube();
  const app = createApp({ token: TOKEN, seed: 7, adapters: [adapter] });
  const isFound = new Promise((resolve) => {
    const { start } = adapter;
    adapter.start = (onMessage, onStatus) => start(onMessage, (status) => { onStatus(status); if (status.status === 'connected') resolve(); });
  });
  await app.listen(0);
  t.after(() => { app.close(); fake.close(); });
  const base = `http://127.0.0.1:${app.port}`;
  const send = async (path, body = {}) => {
    const res = await fetch(`${base}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Token': TOKEN }, body: JSON.stringify(body) });
    assert.equal(res.status, 200, path);
  };
  const twitch = (name, text) => send('sim-say', { name, side: 'twitch', text });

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
    if (index > 0) fake.say('Eli', rounds[index - 1].Bob, Date.now() - 20 * SECOND);
    await type('Bob', votes.Bob);
    t.mock.timers.tick(17 * SECOND);
    const deeTypedAt = Date.now();
    t.mock.timers.tick(9 * SECOND);
    assert.equal(app.game.state.phase, 'lock', 'waiting for what YouTube hands over late');
    await type('Dee', votes.Dee, deeTypedAt);
    t.mock.timers.tick(LAST_WAIT_SECONDS * SECOND);
    await until(() => app.game.state.phase === 'reveal', 'the reveal');
    t.mock.timers.tick(8 * SECOND);
    if (app.game.state.phase === 'vote') await opened(index + 2);
  }
  return events.untilFinished();
}

/** The messages before the reveal of this round, counted from 1. Earlier reveals are in them. */
const beforeRevealOf = (messages, round) => messages.slice(0, messages.findIndex((message) => message.phase === 'reveal' && message.round === round));

test('a match of several rounds: the public event stream is the same until each reveal, whatever that round\'s votes were', async (t) => {
  const usual = [TWITCH_WINS, YOUTUBE_WINS, TWITCH_WINS];
  const matches = {};
  const play = (name, rounds) => t.test(name, async (t) => { matches[name] = await recordMatch(t, rounds); });
  await play('usual', usual);
  // The same match with the votes of one round changed. Round 1 changes who wins; the others also change the clutch pick.
  await play('round 1 differs', [YOUTUBE_WINS, TWITCH_WINS, TWITCH_WINS]);
  await play('round 2 differs', [TWITCH_WINS, OTHER_WIN]);
  await play('round 3 differs', [TWITCH_WINS, YOUTUBE_WINS, YOUTUBE_WINS]);

  const reveals = (name) => matches[name].filter((message) => message.phase === 'reveal');
  for (const round of [1, 2, 3]) {
    const expected = beforeRevealOf(matches.usual, round);
    const changed = beforeRevealOf(matches[`round ${round} differs`], round);
    assert.ok(expected.filter((message) => message.phase === 'vote' && message.round === round).length >= 4, 'the recording covers this round\'s vote');
    assert.deepEqual(changed, expected, `a message before the reveal of round ${round} depended on that round's votes`);
    // The change was a real one: the reveals differ, in the hands and in who is named.
    const [one, other] = ['usual', `round ${round} differs`].map((name) => reveals(name)[round - 1].result);
    assert.notDeepEqual(one.split, other.split);
    assert.notEqual(one.clutch.name, other.clutch.name);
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
  assert.equal(matches.usual.at(-1).winner, 'twitch');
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

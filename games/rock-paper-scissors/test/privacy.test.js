// The hard rule: votes are private until the reveal (docs/specs/rock-paper-scissors.md).
// This plays one round twice through the real server, with the same voters at the same
// times but different votes, and compares everything the public event stream sent.
// It also proves that the one request that tells the split, the dashboard's Show the split, is
// refused without the control token in every stage and leaves no trace on the public event stream.
// Never skip or weaken this test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../../shared/server.js';

const TOKEN = 'test-token';
const HAND_WORDS = /rock|paper|scissors/i;
const SECOND = 1000;

const until = async (check, what) => {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${what}`);
};

const STAGES = ['idle', 'joining', 'vote', 'lock', 'reveal', 'finished'];
const NO_VOTES = { rock: 0, paper: 0, scissors: 0 };

/**
 * One round, from Open match to the end of the match. `hands` are what the voters type, in this order:
 * Ann, Bob, Cy, Dee, Dee again, and Ann again during the lock.
 * In every stage the split is asked for without the token, and must be refused.
 * @param {Record<string, object>} [splits] when given, the split is also asked for with the token in every stage, and kept here by stage
 * @returns {Promise<object[]>} every message the public event stream sent, in order
 */
async function recordRound(t, hands, splits) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const app = createApp({ token: TOKEN, seed: 7 });
  await app.listen(0);
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  const send = async (path, body = {}) => {
    const res = await fetch(`${base}/api/${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Token': TOKEN }, body: JSON.stringify(body),
    });
    assert.equal(res.status, 200, path);
  };
  const say = (name, side, text) => send('sim-say', { name, side, text });
  const askSplit = (token) => fetch(`${base}/api/split`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(token && { 'X-Control-Token': token }) }, body: '{}',
  });
  const asked = [];
  const atStage = async (stage) => {
    assert.equal(app.game.state.phase, stage);
    asked.push(stage);
    for (const token of [null, 'wrong-token']) {
      const res = await askSplit(token);
      assert.equal(res.status, 403, `the split without the token, ${stage}`);
      assert.deepEqual(Object.keys(await res.json()).sort(), ['error', 'success'], 'a refusal carries no data');
    }
    if (!splits) return;
    const res = await askSplit(TOKEN);
    assert.equal(res.status, 200, `the split with the token, ${stage}`);
    splits[stage] = (await res.json()).data;
  };

  await send('settings', { game: 'rps' });
  // No token: this is the stream the overlay and the full view read.
  const reader = (await fetch(`${base}/events`)).body.getReader();
  let received = '';
  const reading = (async () => {
    const decoder = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      received += decoder.decode(value, { stream: true });
    }
  })().catch(() => {});

  await atStage('idle');
  await send('open');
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
  await atStage('vote');
  t.mock.timers.tick(5 * SECOND);
  await say('Dee', 'youtube', dee);
  t.mock.timers.tick(4 * SECOND);
  await say('Dee', 'youtube', deeAgain);
  t.mock.timers.tick(6 * SECOND);
  t.mock.timers.tick(3 * SECOND);
  await say('Ann', 'twitch', annLate);
  await atStage('lock');
  t.mock.timers.tick(5 * SECOND);
  await atStage('reveal');
  t.mock.timers.tick(8 * SECOND);
  await atStage('finished');
  assert.deepEqual(asked, STAGES);

  await until(() => received.includes('"phase":"finished"'), 'the end of the match on the event stream');
  await reader.cancel();
  await reading;
  // bootId is a random id for this run of the server, there so the dashboard reloads after a restart.
  // It is made before any vote exists. Everything else, the server's time stamp included, is compared.
  return received.split('\n\n').filter(Boolean).map((frame) => {
    const { bootId, ...message } = JSON.parse(frame.match(/^data: (.*)$/m)[1]);
    assert.equal(typeof bootId, 'string');
    return message;
  });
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

test('the split is refused while Trapdoors is the selected game', async (t) => {
  const app = createApp({ token: TOKEN });
  await app.listen(0);
  t.after(() => app.close());
  const res = await fetch(`http://127.0.0.1:${app.port}/api/split`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Token': TOKEN }, body: '{}',
  });
  assert.equal(res.status, 409);
});

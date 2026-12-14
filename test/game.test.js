import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRng } from '../src/rng.js';
import { createGame, planRound, sanitizeName, MIN_ROUND_MS, MAX_ROUND_MS } from '../src/game.js';

const chat = (userId, text = '!join', platform = 'twitch', displayName = userId) => ({ platform, userId, displayName, text });

const gameWithPlayers = (count, options = {}) => {
  const game = createGame({ seed: 42, ...options });
  game.openJoining();
  for (let i = 0; i < count; i++) game.handleChat(chat(`user${i}`));
  return game;
};

// --- seedable random source ---

test('same seed gives the same sequence, different seeds differ', () => {
  const a = createRng(7), b = createRng(7), c = createRng(8);
  const take = (rng) => Array.from({ length: 5 }, () => rng());
  const seqA = take(a);
  assert.deepEqual(seqA, take(b));
  assert.notDeepEqual(seqA, take(c));
  assert.ok(seqA.every((n) => n >= 0 && n < 1));
});

// --- round engine ---

const ids = (n) => Array.from({ length: n }, (_, i) => `p${i}`);

test('planRound is repeatable for a given seed', () => {
  assert.deepEqual(planRound(ids(12), createRng(99)), planRound(ids(12), createRng(99)));
});

test('planRound drops everyone except exactly one winner', () => {
  for (const n of [2, 3, 10, 50]) {
    const plan = planRound(ids(n), createRng(n));
    const dropped = plan.events.filter((e) => e.type === 'drop').map((e) => e.playerId);
    assert.equal(dropped.length, n - 1);
    assert.equal(new Set(dropped).size, n - 1);
    assert.ok(!dropped.includes(plan.winnerId));
    assert.ok(ids(n).includes(plan.winnerId));
  }
});

test('planRound lasts 1 to 3 minutes and ends on the final drop', () => {
  for (const n of [2, 10, 30, 50]) {
    const plan = planRound(ids(n), createRng(1));
    assert.ok(plan.durationMs >= MIN_ROUND_MS && plan.durationMs <= MAX_ROUND_MS, `n=${n} ${plan.durationMs}`);
    const times = plan.events.map((e) => e.at);
    assert.deepEqual(times, [...times].sort((x, y) => x - y));
    const last = plan.events.at(-1);
    assert.equal(last.type, 'drop');
    assert.equal(last.at, plan.durationMs);
  }
});

test('planRound never wobbles or drops a player who is already out', () => {
  const plan = planRound(ids(20), createRng(5));
  const out = new Set();
  for (const event of plan.events) {
    assert.ok(!out.has(event.playerId), `${event.playerId} acted after dropping`);
    if (event.type === 'drop') out.add(event.playerId);
  }
});

test('different seeds can produce different winners', () => {
  const winners = new Set(Array.from({ length: 20 }, (_, seed) => planRound(ids(8), createRng(seed)).winnerId));
  assert.ok(winners.size > 1);
});

// --- join rules ---

test('!join is ignored unless joining is open', () => {
  const game = createGame({ seed: 1 });
  assert.equal(game.handleChat(chat('a')), false);
  assert.equal(game.state.players.length, 0);
  game.openJoining();
  assert.equal(game.handleChat(chat('a')), true);
  game.handleChat(chat('b'));
  game.startRound(0);
  assert.equal(game.handleChat(chat('c')), false);
  assert.equal(game.state.players.length, 2);
});

test('a second !join from the same player does nothing', () => {
  const game = createGame({ seed: 1 });
  game.openJoining();
  game.handleChat(chat('a'));
  assert.equal(game.handleChat(chat('a')), false);
  assert.equal(game.state.players.length, 1);
});

test('the same name on two platforms is two players', () => {
  const game = createGame({ seed: 1 });
  game.openJoining();
  game.handleChat(chat('sam', '!join', 'twitch', 'Sam'));
  game.handleChat(chat('sam', '!join', 'youtube', 'Sam'));
  assert.deepEqual(game.state.players.map((p) => p.id), ['twitch:sam', 'youtube:sam']);
});

test('only !join counts, case and spacing tolerated', () => {
  const game = createGame({ seed: 1 });
  game.openJoining();
  assert.equal(game.handleChat(chat('a', 'hello')), false);
  assert.equal(game.handleChat(chat('b', '!joining')), false);
  assert.equal(game.handleChat(chat('c', '  !JOIN  ')), true);
  assert.equal(game.handleChat(chat('d', '!join me please')), true);
  assert.equal(game.handleChat(chat('e', 'x'.repeat(5000))), false);
});

test('players per round are capped', () => {
  const game = gameWithPlayers(5, { maxPlayers: 3 });
  assert.equal(game.state.players.length, 3);
});

test('malformed chat messages are ignored', () => {
  const game = createGame({ seed: 1 });
  game.openJoining();
  for (const bad of [null, {}, { platform: 'twitch', userId: '', displayName: 'x', text: '!join' }, { platform: 'twitch', userId: 'a', displayName: 'x', text: 42 }]) {
    assert.equal(game.handleChat(bad), false);
  }
  assert.equal(game.state.players.length, 0);
});

test('names are untrusted: trimmed, length limited, control characters removed', () => {
  assert.equal(sanitizeName('  Bob  '), 'Bob');
  assert.equal(sanitizeName('a\u0000b‮c\n'), 'abc');
  assert.equal([...sanitizeName('x'.repeat(500))].length, 24);
  assert.equal(sanitizeName(''), 'anon');
  assert.equal(sanitizeName(undefined), 'anon');
  assert.equal(sanitizeName('<img src=x onerror=alert(1)>'), '<img src=x onerror=alert');
});

// --- round lifecycle ---

test('a round needs at least two players', () => {
  const game = gameWithPlayers(1);
  const result = game.startRound(0);
  assert.equal(result.ok, false);
  assert.equal(game.state.phase, 'joining');
});

test('start is refused unless joining is open', () => {
  const game = createGame({ seed: 1 });
  assert.equal(game.startRound(0).ok, false);
});

test('ticking plays the round to one winner', () => {
  const game = gameWithPlayers(6);
  assert.equal(game.startRound(1000).ok, true);
  assert.equal(game.state.phase, 'running');
  assert.equal(game.state.winner, null);

  game.tick(1000 + game.state.round.durationMs / 2);
  assert.equal(game.state.phase, 'running');
  const midway = game.state.players.filter((p) => p.out).length;
  assert.ok(midway < 5);

  game.tick(1000 + game.state.round.durationMs);
  assert.equal(game.state.phase, 'finished');
  assert.equal(game.state.players.filter((p) => !p.out).length, 1);
  assert.equal(game.state.winner.id, game.state.players.find((p) => !p.out).id);
  assert.deepEqual(game.state.lastWinner, game.state.winner);
});

test('the same seed and players give the same winner', () => {
  const play = () => {
    const game = gameWithPlayers(10);
    game.startRound(0);
    game.tick(MAX_ROUND_MS);
    return game.state.winner.id;
  };
  assert.equal(play(), play());
});

test('the public state never reveals drops that have not happened yet', () => {
  const game = gameWithPlayers(6);
  game.startRound(0);
  const json = JSON.stringify(game.state);
  assert.equal(game.state.round.feed.length, 0);
  assert.ok(!json.includes('winnerId') && !json.includes('"events"'));
});

test('end round during play stops it with no winner and keeps the last winner', () => {
  const game = gameWithPlayers(4);
  game.startRound(0);
  game.tick(MAX_ROUND_MS);
  const firstWinner = game.state.winner;

  game.openJoining();
  assert.equal(game.state.players.length, 0);
  game.handleChat(chat('x'));
  game.handleChat(chat('y'));
  game.startRound(0);
  game.endRound();
  assert.equal(game.state.phase, 'idle');
  assert.equal(game.state.winner, null);
  assert.deepEqual(game.state.lastWinner, firstWinner);
  game.tick(MAX_ROUND_MS);
  assert.equal(game.state.phase, 'idle');
});

test('open joining is refused while a round is running', () => {
  const game = gameWithPlayers(3);
  game.startRound(0);
  assert.equal(game.openJoining().ok, false);
  assert.equal(game.state.phase, 'running');
});

test('listeners are told about every change', () => {
  const game = createGame({ seed: 1 });
  let calls = 0;
  game.onChange(() => calls++);
  game.openJoining();
  game.handleChat(chat('a'));
  game.handleChat(chat('a'));
  assert.equal(calls, 2);
});

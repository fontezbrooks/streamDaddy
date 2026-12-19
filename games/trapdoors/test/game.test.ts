import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expected } from '../../../shared/read.ts';
import { createRng } from '../../../shared/rng.ts';
import type { ChatMessage } from '../../../shared/types.ts';
import { createGame, planRound, sanitizeName, MIN_ROUND_MS, MAX_ROUND_MS } from '../game.ts';
import type { Round, Winner } from '../types.ts';

type Game = ReturnType<typeof createGame>;
type Options = Parameters<typeof createGame>[0];
/** The round and the winner, where there has to be one. */
const roundOf = (game: Game): Round => expected(game.state.round, 'a round');
const winnerOf = (game: Game): Winner => expected(game.state.winner, 'a winner');

const chat = (userId: string, text = '!join', platform = 'twitch', displayName = userId): ChatMessage => ({ platform, userId, displayName, text });

const gameWithPlayers = (count: number, options: Options = {}): Game => {
  const game = createGame({ seed: 42, ...options });
  game.openJoining();
  for (let i = 0; i < count; i++) game.handleChat(chat(`user${i}`));
  return game;
};

// --- seedable random source ---

test('same seed gives the same sequence, different seeds differ', () => {
  const a = createRng(7), b = createRng(7), c = createRng(8);
  const take = (rng: () => number): number[] => Array.from({ length: 5 }, () => rng());
  const seqA = take(a);
  assert.deepEqual(seqA, take(b));
  assert.notDeepEqual(seqA, take(c));
  assert.ok(seqA.every((n) => n >= 0 && n < 1));
});

// --- round engine ---

const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `p${i}`);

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

test('planRound lasts 1 to 5 minutes and ends on the final drop', () => {
  for (const n of [2, 10, 30, 50]) {
    const plan = planRound(ids(n), createRng(1));
    assert.ok(plan.durationMs >= MIN_ROUND_MS && plan.durationMs <= MAX_ROUND_MS, `n=${n} ${plan.durationMs}`);
    const times = plan.events.map((e) => e.at);
    assert.deepEqual(times, [...times].sort((x, y) => x - y));
    const last = expected(plan.events.at(-1), 'a last event');
    assert.equal(last.type, 'drop');
    assert.equal(last.at, plan.durationMs);
  }
});

test('planRound never wobbles or drops a player who is already out', () => {
  const plan = planRound(ids(20), createRng(5));
  const out = new Set<string>();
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

  game.tick(1000 + roundOf(game).durationMs / 2);
  assert.equal(game.state.phase, 'running');
  const midway = game.state.players.filter((p) => p.out).length;
  assert.ok(midway < 5);

  game.tick(1000 + roundOf(game).durationMs);
  assert.equal(game.state.phase, 'finished');
  assert.equal(game.state.players.filter((p) => !p.out).length, 1);
  assert.equal(winnerOf(game).id, game.state.players.find((p) => !p.out)?.id);
  assert.deepEqual(game.state.lastWinner, game.state.winner);
});

test('the same seed and players give the same winner', () => {
  const play = (): string => {
    const game = gameWithPlayers(10);
    game.startRound(0);
    game.tick(MAX_ROUND_MS);
    return winnerOf(game).id;
  };
  assert.equal(play(), play());
});

test('the public state never reveals drops that have not happened yet', () => {
  const startedAt = 5000;
  const game = gameWithPlayers(6);
  game.startRound(startedAt);
  const { events } = planRound(game.state.players.map((player) => player.id), createRng(roundOf(game).seed));
  const reveals = (): object => ({
    feed: roundOf(game).feed.map(({ type, playerId }) => ({ type, playerId })),
    out: game.state.players.filter((player) => player.out).length,
    hasWinner: game.state.winner !== null,
  });
  const happened = (count: number): object => {
    const past = events.slice(0, count);
    return {
      feed: past.map(({ type, playerId }) => ({ type, playerId })),
      out: past.filter((event) => event.type === 'drop').length,
      hasWinner: count === events.length,
    };
  };

  for (const [before, { at }] of events.entries()) {
    game.tick(startedAt + at - 1);
    assert.deepEqual(reveals(), happened(before), `one millisecond before ${at}`);
    assert.doesNotMatch(JSON.stringify(game.state), /"(winnerId|events)"/);
    game.tick(startedAt + at);
    assert.deepEqual(reveals(), happened(before + 1), `at ${at}`);
  }
  assert.equal(game.state.phase, 'finished');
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

// --- timed rounds, the player limit, auto rounds, settings ---

const SECOND = 1000;
const join = (game: Game, count: number, now = 0, from = 0): void => { for (let i = from; i < from + count; i++) game.handleChat(chat(`user${i}`), now); };

test('nothing counts down before the streamer opens the round', () => {
  const game = createGame({ seed: 1 });
  assert.equal(game.state.joinEndsAt, null);
  game.tick(10 * 60 * SECOND);
  assert.equal(game.state.phase, 'idle');
});

test('opening the round starts a 60 second countdown that starts the round by itself', () => {
  const game = createGame({ seed: 1 });
  game.openJoining(1000);
  assert.equal(game.state.joinEndsAt, 61_000);
  join(game, 2, 2000);
  game.tick(60_999);
  assert.equal(game.state.phase, 'joining');
  game.tick(61_000);
  assert.equal(game.state.phase, 'running');
  assert.equal(roundOf(game).startedAt, 61_000);
  assert.equal(game.state.joinEndsAt, null);
});

test('the countdown length is a setting', () => {
  const game = createGame({ seed: 1, joinSeconds: 15 });
  game.openJoining(0);
  assert.equal(game.state.joinEndsAt, 15_000);
});

test('reaching the player limit starts the round at once', () => {
  const game = createGame({ seed: 1, maxPlayers: 3 });
  game.openJoining(0);
  join(game, 2, 4000);
  assert.equal(game.state.phase, 'joining');
  join(game, 1, 5000, 2);
  assert.equal(game.state.phase, 'running');
  assert.equal(roundOf(game).startedAt, 5000);
  assert.equal(game.handleChat(chat('late'), 5001), false);
  assert.equal(game.state.players.length, 3);
});

test('a player limit of 0 means no limit', () => {
  const game = createGame({ seed: 1, maxPlayers: 0 });
  game.openJoining(0);
  join(game, 120);
  assert.equal(game.state.players.length, 120);
  assert.equal(game.state.phase, 'joining');
});

test('with fewer than 2 players the countdown restarts and joining stays open', () => {
  const game = createGame({ seed: 1 });
  game.openJoining(0);
  join(game, 1);
  game.tick(60_000);
  assert.equal(game.state.phase, 'joining');
  assert.equal(game.state.joinEndsAt, 120_000);
  assert.equal(game.state.players.length, 1);
  join(game, 1, 70_000, 1);
  game.tick(120_000);
  assert.equal(game.state.phase, 'running');
});

// --- joining closes by itself when nobody joins ---

const MINUTE = 60_000;
/** Lets `count` one-minute countdowns end, starting at `from`, and returns the time afterwards. */
const emptyCountdowns = (game: Game, count: number, from = 0): number => {
  for (let i = 1; i <= count; i++) game.tick(from + i * MINUTE);
  return from + count * MINUTE;
};

test('after 4 countdowns with too few players joining is still open', () => {
  const game = createGame({ seed: 1, auto: true });
  game.openJoining(0);
  join(game, 1);
  emptyCountdowns(game, 4);
  assert.equal(game.state.phase, 'joining');
  assert.equal(game.state.joinEndsAt, 5 * MINUTE);
  assert.equal(game.state.settings.auto, true);
  assert.equal(game.state.notice, null);
});

test('after 5 countdowns with too few players joining closes, auto goes off and the state says why', () => {
  const game = createGame({ seed: 1, auto: true });
  game.openJoining(0);
  join(game, 1);
  emptyCountdowns(game, 5);
  assert.equal(game.state.phase, 'idle');
  assert.equal(game.state.joinEndsAt, null);
  assert.deepEqual(game.state.players, []);
  assert.equal(game.state.settings.auto, false);
  assert.equal(game.state.notice, 'Joining closed and auto rounds are off, because 5 countdowns in a row ended with fewer than 2 players.');
  game.tick(60 * MINUTE);
  assert.equal(game.state.phase, 'idle', 'nothing reopens');
});

test('after joining closed by itself, Open round starts over with a fresh count and no message', () => {
  const game = createGame({ seed: 1 });
  game.openJoining(0);
  const closedAt = emptyCountdowns(game, 5);
  assert.equal(game.state.phase, 'idle');
  assert.deepEqual(game.openJoining(closedAt), { ok: true });
  assert.equal(game.state.phase, 'joining');
  assert.equal(game.state.notice, null);
  emptyCountdowns(game, 4, closedAt);
  assert.equal(game.state.phase, 'joining', 'the earlier 5 tries do not count');
  game.tick(closedAt + 5 * MINUTE);
  assert.equal(game.state.phase, 'idle');
});

test('the count of empty countdowns starts again after a round', () => {
  const game = createGame({ seed: 1, auto: true });
  game.openJoining(0);
  let now = emptyCountdowns(game, 4);
  join(game, 2, now);
  game.tick(now += MINUTE); // the 5th countdown has 2 players: the round starts
  assert.equal(game.state.phase, 'running');
  game.tick(now += MINUTE); // 2 players take one minute
  assert.equal(game.state.phase, 'finished');
  game.tick(now += 10_000); // auto reopens
  assert.equal(game.state.phase, 'joining');
  now = emptyCountdowns(game, 4, now);
  assert.equal(game.state.phase, 'joining', '4 tries before the round plus 4 after do not close it');
  assert.equal(game.state.settings.auto, true);
  game.tick(now + MINUTE);
  assert.equal(game.state.phase, 'idle');
  assert.equal(game.state.settings.auto, false);
});

test('End round by the streamer leaves no message', () => {
  const game = createGame({ seed: 1 });
  game.openJoining(0);
  game.endRound();
  assert.equal(game.state.notice, null);
});

test('End round during the countdown stops it', () => {
  const game = createGame({ seed: 1 });
  game.openJoining(0);
  join(game, 3);
  game.endRound();
  assert.equal(game.state.phase, 'idle');
  assert.equal(game.state.joinEndsAt, null);
  game.tick(60_000);
  assert.equal(game.state.phase, 'idle');
});

const finishedAutoGame = (options: Options = {}): Game => {
  const game = createGame({ seed: 1, auto: true, ...options });
  game.openJoining(0);
  join(game, 2);
  game.tick(60_000);
  game.tick(120_000); // 2 players take one minute
  assert.equal(game.state.phase, 'finished');
  return game;
};

test('auto: the winner shows for about 10 seconds, then joining reopens with its countdown', () => {
  const game = finishedAutoGame();
  const winner = game.state.winner;
  assert.equal(game.state.reopenAt, 130_000);
  game.tick(129_999);
  assert.equal(game.state.phase, 'finished');
  game.tick(130_000);
  assert.equal(game.state.phase, 'joining');
  assert.equal(game.state.joinEndsAt, 190_000);
  assert.deepEqual(game.state.players, []);
  assert.equal(game.state.winner, null);
  assert.deepEqual(game.state.lastWinner, winner);
});

test('auto is off by default: a finished round stays finished', () => {
  const game = finishedAutoGame({ auto: false });
  assert.equal(game.state.reopenAt, null);
  game.tick(10 * 60 * SECOND);
  assert.equal(game.state.phase, 'finished');
});

test('End round switches auto off, so nothing reopens', () => {
  const game = finishedAutoGame();
  game.endRound();
  assert.equal(game.state.settings.auto, false);
  game.tick(10 * 60 * SECOND);
  assert.equal(game.state.phase, 'idle');

  const running = createGame({ seed: 1, auto: true });
  running.openJoining(0);
  join(running, 2);
  running.startRound(0);
  running.endRound();
  assert.equal(running.state.settings.auto, false);
  assert.equal(running.state.winner, null);
});

test('switching auto on or off after a round takes effect at once', () => {
  const game = finishedAutoGame({ auto: false });
  game.setSettings({ auto: true }, 125_000);
  assert.equal(game.state.reopenAt, 135_000);
  game.setSettings({ auto: false }, 126_000);
  assert.equal(game.state.reopenAt, null);
});

test('round length: 30 s plus 3 s a player, at least a minute, never past the configured length', () => {
  const seconds = (count: number, maxMs?: number): number => planRound(ids(count), createRng(1), maxMs).durationMs / SECOND;
  assert.deepEqual([2, 10, 50, 100, 500].map((n) => seconds(n)), [60, 60, 180, 300, 300]);
  assert.equal(seconds(50, 120_000), 120);
  assert.equal(seconds(2, 20_000), 20);
});

test('a round never runs past its configured length and always has a winner by then', () => {
  for (const [roundSeconds, count] of [[300, 200], [20, 5], [10, 40]] as const) {
    const game = createGame({ seed: 7, maxPlayers: 0, roundSeconds });
    game.openJoining(0);
    join(game, count);
    game.startRound(1000);
    assert.ok(roundOf(game).durationMs <= roundSeconds * SECOND);
    game.tick(1000 + roundSeconds * SECOND - 1);
    game.tick(1000 + roundSeconds * SECOND);
    assert.equal(game.state.phase, 'finished', `${count} players, ${roundSeconds} s`);
    assert.equal(game.state.players.filter((p) => !p.out).length, 1);
  }
});

test('settings that make no sense are refused and the old ones kept', () => {
  const game = createGame({ seed: 1 });
  const before = game.state.settings;
  const bad = [{ joinSeconds: 'soon' }, { joinSeconds: 4 }, { joinSeconds: 601 }, { joinSeconds: 1.5 }, { roundSeconds: 9 }, { roundSeconds: 3601 },
    { maxPlayers: 1 }, { maxPlayers: -1 }, { maxPlayers: 1001 }, { auto: 'yes' }, { nope: 1 }, { joinSeconds: 30, maxPlayers: 1 }, null, 'x'];
  for (const patch of bad) {
    const result = game.setSettings(patch, 0);
    assert.equal(result.ok, false, JSON.stringify(patch));
    assert.ok(result.error.length > 10);
    assert.equal(game.state.settings, before);
  }
  assert.deepEqual(before, { joinSeconds: 60, roundSeconds: 300, maxPlayers: 50, auto: false });
  assert.throws(() => createGame({ maxPlayers: 1 }));
});

test('good settings are kept; countdown and round length apply from the next one', () => {
  const game = createGame({ seed: 1 });
  game.openJoining(0);
  assert.equal(game.setSettings({ joinSeconds: 30, roundSeconds: 600, maxPlayers: 0, auto: true }, 0).ok, true);
  assert.deepEqual(game.state.settings, { joinSeconds: 30, roundSeconds: 600, maxPlayers: 0, auto: true });
  assert.equal(game.state.joinEndsAt, 60_000, 'the countdown already running is left alone');
  game.endRound();
  game.openJoining(0);
  assert.equal(game.state.joinEndsAt, 30_000);
});

test('lowering the player limit to the number already in starts the round at once', () => {
  const game = createGame({ seed: 1 });
  game.openJoining(0);
  join(game, 5);
  game.setSettings({ maxPlayers: 4 }, 9000);
  assert.equal(game.state.phase, 'running');
  assert.equal(roundOf(game).startedAt, 9000);
});

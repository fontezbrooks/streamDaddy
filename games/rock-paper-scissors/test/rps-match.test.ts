// Rock paper scissors, a match of one or more rounds: the points, the clutch pick, the streak and the last winner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRps, checkSettings, DEFAULT_SETTINGS, REVEAL_MS, REPLAY_VOTE_MS } from '../rps.ts';
import { expected, textAt } from '../../../shared/read.ts';
import type { ChatMessage } from '../../../shared/types.ts';
import type { Hand, Result, RpsState } from '../types.ts';

const T0 = 1_000_000;
const JOIN_MS = DEFAULT_SETTINGS.joinSeconds * 1000;
const VOTE_MS = DEFAULT_SETTINGS.voteSeconds * 1000;
const GRACE_MS = DEFAULT_SETTINGS.graceSeconds * 1000;

type Game = ReturnType<typeof createRps>;
type Options = Parameters<typeof createRps>[0];
/** What someone types in a round. */
type Line = readonly [userId: string, text: string, platform?: string];

/** What a test needs to be there: the result, the notice, the end of the stage and the reason of a refusal. */
const resultOf = (game: Game): Result => expected(game.state.result, 'a result');
const noticeOf = (game: Game): string => expected(game.state.notice, 'a notice');
const endOf = (game: Game): number => expected(game.state.endsAt, 'an end of the stage');
const errorOf = (answer: unknown): string => expected(textAt(answer, 'error'), 'a reason');

const chat = (userId: string, text: string, platform = 'twitch'): ChatMessage => ({ platform, userId, displayName: userId, text });

/** A match in its vote, with one joined player on each side. `at` is the time the vote opened. */
const inVote = (options: Options = {}): { game: Game; at: number } => {
  const game = createRps({ seed: 1, ...options });
  game.openJoining(T0);
  game.handleChat(chat('tess', '!join', 'twitch'), T0);
  game.handleChat(chat('yuri', '!join', 'youtube'), T0);
  game.tick(T0 + JOIN_MS);
  return { game, at: T0 + JOIN_MS };
};

/** Runs the clock from the open vote to the reveal. Returns the time of the reveal. */
const toReveal = (game: Game, at: number, voteMs = VOTE_MS): number => {
  game.tick(at + voteMs);
  game.tick(at + voteMs + GRACE_MS);
  return at + voteMs + GRACE_MS;
};

const playRound = (votes: readonly Line[], options?: Options): { game: Game; revealedAt: number } => {
  const { game, at } = inVote(options);
  for (const [userId, text, platform] of votes) game.handleChat(chat(userId, text, platform), at + 1000);
  const revealedAt = toReveal(game, at);
  return { game, revealedAt };
};

// --- points to win, the score and the length of a match ---

/**
 * Plays one vote from the open vote to the end of the reveal. `twitch` and `youtube` are hands, or null for no vote.
 * Returns the time the next stage began.
 */
const playVote = (game: Game, at: number, twitch: Hand | null, youtube: Hand | null): number => {
  if (twitch) game.handleChat(chat('tess', `!${twitch}`, 'twitch'), at + 1000);
  if (youtube) game.handleChat(chat('yuri', `!${youtube}`, 'youtube'), at + 1000);
  const lockAt = endOf(game);
  game.tick(lockAt);
  const revealAt = endOf(game);
  game.tick(revealAt);
  game.tick(revealAt + REVEAL_MS);
  return revealAt + REVEAL_MS;
};
type Hands = readonly [twitch: Hand | null, youtube: Hand | null];
const WIN: Hands = ['rock', 'scissors'], LOSS: Hands = ['rock', 'paper'], DRAW: Hands = ['rock', 'rock'], VOID: Hands = [null, null];
/** Plays these votes one after the other and returns the score, the round and the phase after each. */
const playAll = (game: Game, at: number, votes: readonly Hands[]) => votes.map((hands) => {
  at = playVote(game, at, ...hands);
  const { score, round, phase } = game.state;
  return [score.twitch, score.youtube, round, phase];
});

test('points to win is a setting from 1 to 3, 1 unless changed', () => {
  assert.equal(DEFAULT_SETTINGS.pointsToWin, 1);
  for (const pointsToWin of [1, 2, 3]) assert.equal(checkSettings({ pointsToWin }).ok, true);
  for (const pointsToWin of [0, 4, 1.5, '2', null]) assert.match(errorOf(checkSettings({ pointsToWin })), /from 1 to 3/);
});

test('first to 2: the score counts up at each reveal, and the match goes on until a side has 2', () => {
  const { game, at } = inVote({ pointsToWin: 2 });
  assert.deepEqual([game.state.score, game.state.round, game.state.target], [{ twitch: 0, youtube: 0 }, 1, 2]);
  assert.deepEqual(playAll(game, at, [WIN, LOSS, WIN]), [[1, 0, 2, 'vote'], [1, 1, 3, 'vote'], [2, 1, 3, 'finished']]);
  assert.equal(game.state.winner, 'twitch');

  const quick = inVote({ pointsToWin: 2 });
  assert.deepEqual(playAll(quick.game, quick.at, [LOSS, LOSS]), [[0, 1, 2, 'vote'], [0, 2, 2, 'finished']]);
  assert.equal(quick.game.state.winner, 'youtube');
});

test('the point is in the score with the reveal, not before and not after', () => {
  const { game, at } = inVote({ pointsToWin: 2 });
  const seen: string[] = [];
  game.onChange(({ phase, score }) => seen.push(`${phase} ${score.twitch}`));
  playVote(game, at, ...WIN);
  assert.deepEqual([...new Set(seen)], ['vote 0', 'lock 0', 'reveal 1', 'vote 1']);
});

test('a new round has the full vote time, no votes, no pick and no draw replays used', () => {
  const { game, at } = inVote({ pointsToWin: 2 });
  const next = playVote(game, playVote(game, at, ...DRAW), ...WIN);
  assert.equal(game.state.round, 2);
  assert.equal(game.state.replay, 0);
  assert.equal(game.state.endsAt, next + VOTE_MS);
  assert.deepEqual(game.state.voters, { twitch: 0, youtube: 0 });
  assert.equal(game.state.result, null);
  assert.deepEqual(game.split(), { twitch: { rock: 0, paper: 0, scissors: 0 }, youtube: { rock: 0, paper: 0, scissors: 0 } });
});

test('a vote from an earlier round is not counted in a later one, however late YouTube hands it over', () => {
  const { game, at } = inVote({ pointsToWin: 2 });
  const next = playVote(game, at, ...WIN);
  const late = (userId: string, text: string, sentAt: number): boolean => game.handleChat({ ...chat(userId, text, 'youtube'), sentAt }, next + 3000);
  assert.equal(late('yana', '!paper', at + 5000), false, 'typed in round 1');
  assert.equal(late('yana', '!paper', next - 1), false, 'typed during the reveal');
  assert.equal(late('yana', '!paper', next), true);
  assert.deepEqual(game.state.voters, { twitch: 0, youtube: 1 });
});

test('a third draw uses up the round: nobody gets the point and the next round is played', () => {
  const { game, at } = inVote({ pointsToWin: 2 });
  assert.deepEqual(playAll(game, at, [DRAW, DRAW, DRAW]), [[0, 0, 1, 'vote'], [0, 0, 1, 'vote'], [0, 0, 2, 'vote']]);
});

test('a match has at most 3 rounds at 2 points and 5 at 3: after the last one the side ahead wins', () => {
  const drawn = [DRAW, DRAW, DRAW];
  const ahead = inVote({ pointsToWin: 2 });
  assert.deepEqual(playAll(ahead.game, ahead.at, [...drawn, ...drawn, WIN]).at(-1), [1, 0, 3, 'finished']);
  assert.equal(ahead.game.state.winner, 'twitch');

  const level = inVote({ pointsToWin: 2 });
  assert.deepEqual(playAll(level.game, level.at, [WIN, LOSS, ...drawn]).at(-1), [1, 1, 3, 'finished']);
  assert.equal(level.game.state.winner, null, 'level after the last round: nobody wins');

  const all = inVote({ pointsToWin: 3 });
  assert.deepEqual(playAll(all.game, all.at, [WIN, LOSS, WIN, LOSS, WIN]).at(-1), [3, 2, 5, 'finished']);
});

test('a match ends as soon as the side behind cannot catch up in the rounds that are left', () => {
  const drawn = [DRAW, DRAW, DRAW];
  const { game, at } = inVote({ pointsToWin: 3 });
  // 2 to 0 with two rounds drawn: the fifth round could only make it 2 to 1.
  assert.deepEqual(playAll(game, at, [...drawn, ...drawn, WIN, WIN]).at(-1), [2, 0, 4, 'finished']);
  assert.equal(game.state.winner, 'twitch');
});

test('a void round uses up no round and keeps the score; two in a row end the match with no winner', () => {
  const { game, at } = inVote({ pointsToWin: 2 });
  assert.deepEqual(playAll(game, at, [WIN, VOID, LOSS]), [[1, 0, 2, 'vote'], [1, 0, 2, 'vote'], [1, 1, 3, 'vote']]);
  const other = inVote({ pointsToWin: 2, auto: true });
  assert.equal(playAll(other.game, other.at, [WIN, VOID, VOID]).at(-1)?.[3], 'idle');
  assert.match(noticeOf(other.game), /nobody voted/);
  assert.equal(other.game.state.winner, null);
  assert.equal(other.game.state.settings.auto, false);
});

test('a walkover is a point like any other', () => {
  const { game, at } = inVote({ pointsToWin: 2 });
  assert.deepEqual(playAll(game, at, [['rock', null], [null, 'rock'], ['paper', null]]), [[1, 0, 2, 'vote'], [1, 1, 3, 'vote'], [2, 1, 3, 'finished']]);
});

test('a dropped chat: the replay keeps the score and the round, and if it stays down nobody wins, whatever the score', () => {
  const { game, at } = inVote({ pointsToWin: 2 });
  playVote(game, at, ...WIN);
  const endVote = (): void => { game.tick(endOf(game)); game.tick(endOf(game), ['youtube']); };
  endVote();
  assert.deepEqual([game.state.phase, game.state.round, game.state.score], ['vote', 2, { twitch: 1, youtube: 0 }]);
  assert.match(noticeOf(game), /played again/);
  endVote();
  assert.equal(game.state.phase, 'idle');
  assert.equal(game.state.winner, null);
  assert.match(noticeOf(game), /no winner/);
  assert.deepEqual(game.state.score, { twitch: 0, youtube: 0 });
});

test('points to win is fixed when the match opens', () => {
  const { game, at } = inVote({ pointsToWin: 2 });
  game.setSettings({ pointsToWin: 1 });
  assert.equal(game.state.target, 2);
  const now = playAll(game, at, [WIN]);
  assert.equal(now[0]?.[3], 'vote', 'one point does not end this match');
  game.endRound();
  game.openJoining(T0);
  assert.equal(game.state.target, 1);
  assert.deepEqual([game.state.score, game.state.round], [{ twitch: 0, youtube: 0 }, 0]);
});

// --- the clutch pick ---

test('the clutch pick is one random voter who chose the winning hand, and only the reveal has it', () => {
  const named = new Set<string>();
  for (let seed = 1; seed <= 40; seed++) {
    const { game, at } = inVote({ seed });
    const seen: string[] = [];
    game.onChange((state) => { if (state.phase !== 'reveal') seen.push(JSON.stringify(state)); });
    const votes: readonly Line[] = [['ann', '!rock'], ['bob', '!rock'], ['cy', '!rock'], ['dan', '!paper'], ['eve', '!rock', 'youtube'], ['fay', '!scissors', 'youtube'], ['gus', '!scissors', 'youtube']];
    for (const [id, text, platform] of votes) game.handleChat(chat(id, text, platform), at + 1000);
    toReveal(game, at);
    const clutch = expected(resultOf(game).clutch, 'a clutch pick');
    assert.equal(clutch.side, 'twitch');
    named.add(clutch.name);
    assert.ok(seen.every((state) => !state.includes('clutch')));
  }
  assert.deepEqual([...named].sort(), ['ann', 'bob', 'cy'], 'every voter for the winning hand has a chance, and nobody else');
});

test('the clutch pick goes by the last vote of each voter, and the same seed names the same voter', () => {
  const votes: readonly Line[] = [['ann', '!rock'], ['bob', '!paper'], ['bob', '!rock'], ['ann', '!paper'], ['cy', '!rock'], ['yuri', '!scissors', 'youtube']];
  const name = (): string => expected(resultOf(playRound(votes, { seed: 5 }).game).clutch, 'a clutch pick').name;
  assert.ok(['bob', 'cy'].includes(name()));
  assert.equal(name(), name());
});

test('no clutch pick when nobody takes the point; a walkover has one', () => {
  assert.equal(resultOf(playRound([['tess', '!rock'], ['yuri', '!rock', 'youtube']]).game).clutch, null);
  assert.equal(resultOf(playRound([]).game).clutch, null);
  assert.deepEqual(resultOf(playRound([['tess', '!rock']]).game).clutch, { side: 'twitch', name: 'tess' });
});

test('against the streamer: a chat that takes the point has a clutch pick, the streamer and the house have none', () => {
  const round = (hand: string, pick: string): Result['clutch'] => {
    const game = createRps({ seed: 1 });
    game.openJoining(T0, 'twitch');
    game.handleChat(chat('tess', '!join'), T0);
    game.tick(T0 + JOIN_MS);
    game.handleChat(chat('tess', hand), T0 + JOIN_MS + 1);
    game.pick(pick, T0 + JOIN_MS + 1);
    toReveal(game, T0 + JOIN_MS);
    return resultOf(game).clutch;
  };
  assert.deepEqual(round('!rock', 'scissors'), { side: 'twitch', name: 'tess' });
  assert.equal(round('!rock', 'paper'), null);
});

test('the clutch pick\'s name is cleaned like every name', () => {
  const { game, at } = inVote();
  game.handleChat({ ...chat('tess', '!rock'), displayName: `<b>‮${'W'.repeat(60)}\n` }, at + 1);
  toReveal(game, at);
  assert.equal(resultOf(game).clutch?.name, `<b>${'W'.repeat(21)}`);
});

// --- the streak ---

/** Plays a match of one vote from any point between matches. */
const playMatch = (game: Game, hands: Hands, lone?: string): RpsState['streak'] => {
  game.openJoining(T0, lone);
  game.handleChat(chat('tess', '!join', 'twitch'), T0);
  game.handleChat(chat('yuri', '!join', 'youtube'), T0);
  game.tick(T0 + JOIN_MS);
  playVote(game, T0 + JOIN_MS, ...hands);
  return game.state.streak;
};

test('the streak counts matches won in a row by the same side', () => {
  const game = createRps({ seed: 1 });
  assert.equal(game.state.streak, null);
  assert.deepEqual(playMatch(game, WIN), { side: 'twitch', count: 1 });
  assert.deepEqual(playMatch(game, WIN), { side: 'twitch', count: 2 });
  assert.deepEqual(playMatch(game, WIN), { side: 'twitch', count: 3 });
  assert.deepEqual(playMatch(game, LOSS), { side: 'youtube', count: 1 });
});

test('a match played to the end with no winner ends the streak; one that was stopped does not count', () => {
  const game = createRps({ seed: 1 });
  playMatch(game, WIN);
  game.openJoining(T0);
  game.endRound();
  assert.deepEqual(playMatch(game, WIN), { side: 'twitch', count: 2 });
  playMatch(game, DRAW);
  for (let i = 0; i < 2; i++) playVote(game, endOf(game) - REPLAY_VOTE_MS, ...DRAW);
  assert.equal(game.state.phase, 'finished');
  assert.equal(game.state.streak, null);
});

test('a streak is against one opponent: another kind of match starts it again', () => {
  const game = createRps({ seed: 1 });
  playMatch(game, WIN);
  playMatch(game, WIN);
  game.openJoining(T0, 'twitch');
  game.handleChat(chat('tess', '!join'), T0);
  game.tick(T0 + JOIN_MS);
  game.pick('scissors', T0 + JOIN_MS);
  playVote(game, T0 + JOIN_MS, 'rock', null);
  assert.deepEqual(game.state.streak, { side: 'twitch', count: 1 });
});

// --- the last winner, which the full view shows between matches ---

test('the last winner is the last side that won a match: a match nobody won or that was ended early leaves it, as in Trapdoors', () => {
  const game = createRps({ seed: 1 });
  assert.equal(game.state.lastWinner, null);
  const seen: (readonly [RpsState['phase'], RpsState['lastWinner']])[] = [];
  game.onChange(({ phase, lastWinner }) => seen.push([phase, lastWinner]));
  playMatch(game, WIN);
  assert.equal(game.state.lastWinner, 'twitch');
  assert.ok(seen.filter(([phase]) => phase !== 'finished').every(([, lastWinner]) => lastWinner === null), 'not told before the match is over');

  game.endRound();
  assert.deepEqual([game.state.phase, game.state.lastWinner], ['idle', 'twitch'], 'End match clears the result and not the last winner');
  game.openJoining(T0);
  game.endRound();
  assert.equal(game.state.lastWinner, 'twitch', 'ended early');

  playMatch(game, DRAW);
  for (let i = 0; i < 2; i++) playVote(game, endOf(game) - REPLAY_VOTE_MS, ...DRAW);
  assert.deepEqual([game.state.phase, game.state.winner, game.state.lastWinner], ['finished', null, 'twitch'], 'nobody won');

  playMatch(game, LOSS);
  assert.equal(game.state.lastWinner, 'youtube');
});

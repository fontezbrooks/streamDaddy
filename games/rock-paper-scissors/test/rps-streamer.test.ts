// Rock paper scissors, one chat against the streamer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRps, STREAMER, DEFAULT_SETTINGS, MAX_EMPTY_COUNTDOWNS, REVEAL_MS, REPLAY_VOTE_MS, WINNER_PAUSE_MS } from '../rps.ts';
import { expected, textAt } from '../../../shared/read.ts';
import type { ChatMessage } from '../../../shared/types.ts';
import type { Result } from '../types.ts';

const T0 = 1_000_000;
const JOIN_MS = DEFAULT_SETTINGS.joinSeconds * 1000;
const VOTE_MS = DEFAULT_SETTINGS.voteSeconds * 1000;
const GRACE_MS = DEFAULT_SETTINGS.graceSeconds * 1000;
const HAND_WORDS = /rock|paper|scissors/i;

type Game = ReturnType<typeof createRps>;
type Options = Parameters<typeof createRps>[0];

/** What a test needs to be there: the result, the notice and the reason of a refusal. */
const resultOf = (game: Game): Result => expected(game.state.result, 'a result');
const noticeOf = (game: Game): string => expected(game.state.notice, 'a notice');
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

// --- chat against the streamer ---

/** A match of one chat against the streamer, in its vote, with one joined player. */
const againstStreamer = (options: Options = {}, lone = 'twitch'): { game: Game; at: number } => {
  const game = createRps({ seed: 1, ...options });
  game.openJoining(T0, lone);
  game.handleChat(chat('tess', '!join', lone), T0);
  game.tick(T0 + JOIN_MS);
  return { game, at: T0 + JOIN_MS };
};

test('a match of two chats says so, and so does an idle game', () => {
  const game = createRps();
  assert.deepEqual(game.state.sides, ['twitch', 'youtube']);
  game.openJoining(T0);
  assert.deepEqual(game.state.sides, ['twitch', 'youtube']);
});

test('against the streamer the chat keeps its place and the streamer takes the other', () => {
  const game = createRps();
  assert.deepEqual(game.openJoining(T0, 'twitch'), { ok: true });
  assert.deepEqual(game.state.sides, ['twitch', STREAMER]);
  assert.deepEqual(game.state.joined, { twitch: 0, streamer: 0 });
  game.endRound();
  assert.deepEqual(game.state.sides, ['twitch', 'youtube'], 'End match forgets the kind of match');
  game.openJoining(T0, 'youtube');
  assert.deepEqual(game.state.sides, [STREAMER, 'youtube']);
  game.endRound();
  assert.equal(game.openJoining(T0, 'kick').ok, false);
  assert.equal(game.openJoining(T0, STREAMER).ok, false);
  assert.equal(game.state.phase, 'idle');
});

test('against the streamer one joined player on the chat side starts the match', () => {
  const game = createRps();
  game.openJoining(T0, 'twitch');
  assert.equal(game.startRound(T0).ok, false, 'nobody joined yet');
  assert.equal(game.handleChat(chat('yuri', '!join', 'youtube'), T0), false, 'the other chat is not in this match');
  assert.equal(game.handleChat({ ...chat('fake', '!join', 'sim'), side: STREAMER }, T0), false, 'nobody joins the streamer side from chat');
  assert.equal(game.handleChat(chat('me', '!join', STREAMER), T0), false);
  assert.equal(game.handleChat(chat('tess', '!join', 'twitch'), T0), true);
  assert.deepEqual(game.state.joined, { twitch: 1, streamer: 0 });
  game.tick(T0 + JOIN_MS);
  assert.equal(game.state.phase, 'vote');
});

test('against the streamer the 5-empty-countdowns rule still closes joining', () => {
  const game = createRps();
  game.openJoining(T0, 'twitch');
  for (let i = 1; i <= MAX_EMPTY_COUNTDOWNS; i++) game.tick(T0 + i * JOIN_MS);
  assert.equal(game.state.phase, 'idle');
  assert.match(noticeOf(game), /5 countdowns in a row/);
});

test('the streamer picks during the vote and the lock, and may change the pick until the lock ends', () => {
  const { game, at } = againstStreamer();
  game.handleChat(chat('tess', '!scissors'), at + 1000);
  assert.equal(game.picked(), false);
  assert.deepEqual(game.pick('rock'), { ok: true });
  assert.equal(game.picked(), true);
  game.tick(at + VOTE_MS);
  assert.equal(game.state.phase, 'lock');
  assert.deepEqual(game.pick('paper'), { ok: true }, 'changed during the lock');
  game.tick(at + VOTE_MS + GRACE_MS);
  assert.deepEqual(resultOf(game).hands, { twitch: 'scissors', streamer: 'paper' });
  assert.equal(resultOf(game).house, false);
  assert.equal(resultOf(game).outcome, 'twitch');
  assert.equal(game.pick('rock').ok, false, 'too late: the hands are open');
  game.tick(at + VOTE_MS + GRACE_MS + REVEAL_MS);
  assert.equal(game.state.winner, 'twitch');
  assert.deepEqual(game.state.sides, ['twitch', STREAMER], 'the kind of match stays up with the winner');
});

test('the streamer can win, and the result does not count the pick as a vote of the chat', () => {
  const { game, at } = againstStreamer();
  game.handleChat(chat('tess', '!scissors'), at + 1000);
  game.pick('rock');
  game.tick(toReveal(game, at) + REVEAL_MS);
  assert.equal(game.state.winner, STREAMER);
  assert.deepEqual(resultOf(game).split, { twitch: { rock: 0, paper: 0, scissors: 1 } });
  assert.deepEqual(resultOf(game).tied, { twitch: false, streamer: false });
});

test('a pick is refused outside a vote, in a match of two chats, and when it is not a hand', () => {
  const idle = createRps();
  assert.equal(idle.pick('rock').ok, false);
  const { game: chats } = inVote();
  assert.match(errorOf(chats.pick('rock')), /two chats/);
  assert.equal(chats.picked(), false);
  const { game } = againstStreamer();
  for (const bad of ['Rock', 'lizard', '', null, 1, undefined, 'constructor']) assert.equal(game.pick(bad).ok, false, String(bad));
  assert.equal(game.picked(), false);
});

test('with no pick in time the house picks at random, the same for the same seed, and the result says so', () => {
  const thrown = [1, 1, 2, 3, 4, 5, 6, 7].map((seed) => {
    const { game, at } = againstStreamer({ seed });
    game.handleChat(chat('tess', '!rock'), at + 1000);
    toReveal(game, at);
    assert.equal(resultOf(game).house, true);
    const hand = expected(resultOf(game).hands.streamer, 'a hand');
    assert.match(hand, /^(rock|paper|scissors)$/);
    return hand;
  });
  assert.equal(thrown[0], thrown[1], 'the same seed');
  assert.ok(new Set(thrown).size > 1, 'not always the same hand');
});

test('the streamer picked and the chat did not vote: the streamer takes the point', () => {
  const { game, at } = againstStreamer();
  game.pick('paper');
  toReveal(game, at);
  assert.deepEqual(resultOf(game).hands, { twitch: null, streamer: 'paper' });
  assert.equal(resultOf(game).outcome, STREAMER);
  assert.equal(resultOf(game).house, false);
});

test('no pick and no vote is a round nobody voted in: void, no house hand, and two in a row end the match', () => {
  const { game, at } = againstStreamer({ auto: true });
  let now = toReveal(game, at);
  assert.equal(resultOf(game).outcome, 'void');
  assert.deepEqual(resultOf(game).hands, { twitch: null, streamer: null });
  assert.equal(resultOf(game).house, false);
  now += REVEAL_MS;
  game.tick(now);
  assert.equal(game.state.phase, 'vote');
  game.tick(toReveal(game, now) + REVEAL_MS);
  assert.equal(game.state.phase, 'idle');
  assert.match(noticeOf(game), /nobody voted/);
});

test('a draw against the streamer is replayed, and the pick does not carry over', () => {
  const { game, at } = againstStreamer();
  game.handleChat(chat('tess', '!rock'), at + 1000);
  game.pick('rock');
  const replayAt = toReveal(game, at) + REVEAL_MS;
  assert.equal(resultOf(game).outcome, 'draw');
  game.tick(replayAt);
  assert.equal(game.state.phase, 'vote');
  assert.equal(game.state.replay, 1);
  assert.equal(game.picked(), false);
  game.handleChat(chat('tess', '!rock'), replayAt);
  game.pick('paper');
  toReveal(game, replayAt, REPLAY_VOTE_MS);
  assert.equal(resultOf(game).outcome, STREAMER);
});

test('the streamer\'s pick tells the pages nothing: no message, no change, and nothing in the split', () => {
  const run = (picks: readonly string[]): string[] => {
    const { game, at } = againstStreamer();
    const seen: string[] = [];
    game.onChange((state) => seen.push(JSON.stringify(state)));
    game.handleChat(chat('tess', '!rock'), at + 1000);
    const before = game.state;
    const said = seen.length;
    const answers = picks.map((hand) => game.pick(hand));
    assert.equal(game.state, before, 'a pick changes nothing every page is sent');
    assert.equal(seen.length, said, 'a pick sends no message');
    assert.doesNotMatch(JSON.stringify(answers), HAND_WORDS, 'the answer to a pick does not name the hand');
    assert.deepEqual(game.split(), { twitch: { rock: 1, paper: 0, scissors: 0 } }, 'the split is the chat, never the pick');
    game.tick(at + VOTE_MS);
    assert.doesNotMatch(JSON.stringify(game.state), HAND_WORDS);
    return seen;
  };
  const none = run([]);
  assert.deepEqual(run(['rock']), none);
  assert.deepEqual(run(['paper']), none);
  assert.deepEqual(run(['rock', 'scissors']), none);
});

test('auto rematch plays the same kind of match again', () => {
  const { game, at } = againstStreamer({ auto: true });
  game.handleChat(chat('tess', '!rock'), at + 1000);
  game.pick('paper');
  const over = toReveal(game, at) + REVEAL_MS;
  game.tick(over);
  game.tick(over + WINNER_PAUSE_MS);
  assert.equal(game.state.phase, 'joining');
  assert.deepEqual(game.state.sides, ['twitch', STREAMER]);
  assert.equal(game.picked(), false);
});

test('Rematch decides the kind of match again', () => {
  const { game, at } = againstStreamer();
  game.handleChat(chat('tess', '!rock'), at + 1000);
  const over = toReveal(game, at) + REVEAL_MS;
  game.tick(over);
  assert.equal(game.state.phase, 'finished');
  game.openJoining(over + 1);
  assert.deepEqual(game.state.sides, ['twitch', 'youtube']);
});

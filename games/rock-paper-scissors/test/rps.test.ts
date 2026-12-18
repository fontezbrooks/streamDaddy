import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRps, checkSettings, STREAMER, DEFAULT_SETTINGS, MAX_EMPTY_COUNTDOWNS, REVEAL_MS, REPLAY_VOTE_MS, WINNER_PAUSE_MS } from '../rps.ts';
import { expected, textAt } from '../../../shared/read.ts';
import type { ChatMessage } from '../../../shared/types.ts';
import type { Hand, Result, RpsState } from '../types.ts';

const T0 = 1_000_000;
const JOIN_MS = DEFAULT_SETTINGS.joinSeconds * 1000;
const VOTE_MS = DEFAULT_SETTINGS.voteSeconds * 1000;
const GRACE_MS = DEFAULT_SETTINGS.graceSeconds * 1000;
const HAND_WORDS = /rock|paper|scissors/i;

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

// --- joining ---

test('a match starts idle and Open match starts the join countdown', () => {
  const game = createRps();
  assert.equal(game.state.phase, 'idle');
  assert.deepEqual(game.openJoining(T0), { ok: true });
  assert.equal(game.state.phase, 'joining');
  assert.equal(game.state.endsAt, T0 + JOIN_MS);
});

test('!join puts a chatter on the side of their platform, once', () => {
  const game = createRps();
  game.openJoining(T0);
  assert.equal(game.handleChat(chat('tess', '!join', 'twitch'), T0), true);
  assert.equal(game.handleChat(chat('tess', '!JOIN now', 'twitch'), T0), false);
  assert.equal(game.handleChat(chat('tess', '!join', 'youtube'), T0), true, 'the same id on the other platform is another person');
  assert.equal(game.handleChat(chat('zed', 'hello', 'twitch'), T0), false);
  assert.deepEqual(game.state.joined, { twitch: 1, youtube: 1 });
  assert.deepEqual(game.state.newest, { twitch: ['tess'], youtube: ['tess'] });
});

test('a chatter from no side is ignored; a fake chatter says which side it is on', () => {
  const game = createRps();
  game.openJoining(T0);
  assert.equal(game.handleChat(chat('kim', '!join', 'kick'), T0), false);
  assert.equal(game.handleChat(chat('fake', '!join', 'sim'), T0), false);
  assert.equal(game.handleChat({ ...chat('fake', '!join', 'sim'), side: 'youtube' }, T0), true);
  assert.equal(game.handleChat({ ...chat('real', '!join', 'twitch'), side: 'youtube' }, T0), true);
  assert.deepEqual(game.state.joined, { twitch: 1, youtube: 1 }, 'only the simulator may name a side');
  assert.equal(game.handleChat(null, T0), false);
  assert.equal(game.handleChat({ platform: 'twitch', userId: '', text: '!join' }, T0), false);
});

test('names are cleaned and only the newest few are kept', () => {
  const game = createRps();
  game.openJoining(T0);
  for (let i = 0; i < 8; i++) game.handleChat({ ...chat(`u${i}`, '!join'), displayName: `  name${i}\u0000  ` }, T0);
  assert.equal(game.state.joined.twitch, 8);
  assert.deepEqual(game.state.newest.twitch, ['name3', 'name4', 'name5', 'name6', 'name7']);
});

test('the vote opens when the countdown ends with a player on each side', () => {
  const { game, at } = inVote();
  assert.equal(game.state.phase, 'vote');
  assert.equal(game.state.endsAt, at + VOTE_MS);
  assert.deepEqual(game.state.voters, { twitch: 0, youtube: 0 });
});

test('with one side empty the countdown restarts, and joining closes after 5 empty countdowns', () => {
  const game = createRps({ auto: true });
  game.openJoining(T0);
  game.handleChat(chat('tess', '!join', 'twitch'), T0);
  assert.equal(game.startRound(T0).ok, false, 'Start now needs both sides too');
  let now = T0;
  for (let i = 1; i < MAX_EMPTY_COUNTDOWNS; i++) {
    now += JOIN_MS;
    game.tick(now);
    assert.equal(game.state.phase, 'joining');
    assert.equal(game.state.endsAt, now + JOIN_MS);
  }
  game.tick(now + JOIN_MS);
  assert.equal(game.state.phase, 'idle');
  assert.equal(game.state.settings.auto, false);
  assert.match(noticeOf(game), /5 countdowns in a row/);
});

test('Start now opens the vote early; End match clears everything and switches auto off', () => {
  const game = createRps({ auto: true });
  assert.equal(game.startRound(T0).ok, false);
  game.openJoining(T0);
  game.handleChat(chat('tess', '!join', 'twitch'), T0);
  game.handleChat(chat('yuri', '!join', 'youtube'), T0);
  assert.deepEqual(game.startRound(T0 + 5), { ok: true });
  assert.equal(game.state.phase, 'vote');
  assert.equal(game.openJoining(T0 + 6).ok, false, 'a match is on');
  game.endRound();
  assert.equal(game.state.phase, 'idle');
  assert.deepEqual(game.state.joined, { twitch: 0, youtube: 0 });
  assert.equal(game.state.settings.auto, false);
});

// --- voting ---

test('votes are typed as !rock, !paper, !scissors or !r, !p, !s, and not as numbers', () => {
  const { game, at } = inVote();
  assert.equal(game.handleChat(chat('tess', '!ROCK', 'twitch'), at), true);
  assert.equal(game.handleChat(chat('yuri', '!s please', 'youtube'), at), true);
  assert.equal(game.handleChat(chat('a', '1', 'twitch'), at), false);
  assert.equal(game.handleChat(chat('a', 'rock', 'twitch'), at), false);
  assert.equal(game.handleChat(chat('a', '!rocks', 'twitch'), at), false);
  assert.equal(game.handleChat(chat('a', '!join', 'twitch'), at), false, '!join only works while joining');
  assert.deepEqual(game.state.voters, { twitch: 1, youtube: 1 });
  toReveal(game, at);
  assert.deepEqual(resultOf(game).hands, { twitch: 'rock', youtube: 'scissors' });
});

test('a first vote from someone who has not joined adds them to the side', () => {
  const { game, at } = inVote();
  game.handleChat(chat('late', '!p', 'youtube'), at);
  assert.deepEqual(game.state.joined, { twitch: 1, youtube: 2 });
  assert.deepEqual(game.state.voters, { twitch: 0, youtube: 1 });
});

test('one vote each: a later vote replaces the earlier one', () => {
  const { game } = playRound([['tess', '!rock'], ['tess', '!paper'], ['yuri', '!rock', 'youtube']]);
  assert.deepEqual(resultOf(game).split.twitch, { rock: 0, paper: 1, scissors: 0 });
  assert.equal(resultOf(game).outcome, 'twitch');
});

test('the on-screen clock ends in a lock that still takes late votes, then the reveal', () => {
  const { game, at } = inVote();
  game.handleChat(chat('tess', '!rock'), at);
  game.tick(at + VOTE_MS - 1);
  assert.equal(game.state.phase, 'vote');
  game.tick(at + VOTE_MS);
  assert.equal(game.state.phase, 'lock');
  assert.equal(game.state.endsAt, at + VOTE_MS + GRACE_MS);
  assert.equal(game.handleChat(chat('yuri', '!paper', 'youtube'), at + VOTE_MS + 1), true, 'a vote in the grace time counts');
  game.tick(at + VOTE_MS + GRACE_MS);
  assert.equal(game.state.phase, 'reveal');
  assert.equal(game.state.endsAt, at + VOTE_MS + GRACE_MS + REVEAL_MS);
  assert.equal(resultOf(game).outcome, 'youtube');
  assert.equal(game.handleChat(chat('tess', '!scissors'), at + VOTE_MS + GRACE_MS + 1), false, 'too late');
});

test('each hand beats one hand and loses to one', () => {
  const wins = [['rock', 'scissors'], ['paper', 'rock'], ['scissors', 'paper']];
  for (const [winner, loser] of wins) {
    assert.equal(resultOf(playRound([['tess', `!${winner}`], ['yuri', `!${loser}`, 'youtube']]).game).outcome, 'twitch');
    assert.equal(resultOf(playRound([['tess', `!${loser}`], ['yuri', `!${winner}`, 'youtube']]).game).outcome, 'youtube');
  }
});

test('each side throws its most voted hand, whatever the crowd sizes', () => {
  const votes: Line[] = [['yuri', '!scissors', 'youtube']];
  for (let i = 0; i < 30; i++) votes.push([`t${i}`, i < 20 ? '!paper' : '!rock', 'twitch']);
  const { game } = playRound(votes);
  assert.deepEqual(resultOf(game).split.twitch, { rock: 10, paper: 20, scissors: 0 });
  assert.deepEqual(resultOf(game).hands, { twitch: 'paper', youtube: 'scissors' });
  assert.equal(resultOf(game).outcome, 'youtube');
  assert.deepEqual(resultOf(game).tied, { twitch: false, youtube: false });
});

test('a tie inside a side is a seeded random pick among the tied hands, and the reveal says so', () => {
  const votes: readonly Line[] = [['a', '!rock'], ['b', '!paper'], ['yuri', '!scissors', 'youtube']];
  const picks = new Set<string>();
  for (let seed = 0; seed < 20; seed++) {
    const result = resultOf(playRound(votes, { seed }).game);
    const hand = expected(result.hands.twitch, 'a hand');
    assert.ok(['rock', 'paper'].includes(hand));
    assert.deepEqual(result.tied, { twitch: true, youtube: false });
    assert.equal(hand, resultOf(playRound(votes, { seed }).game).hands.twitch, 'same seed, same pick');
    picks.add(hand);
  }
  assert.equal(picks.size, 2);
});

// --- after the reveal ---

test('the winning side is named after the reveal, and stays until the next match', () => {
  const { game, revealedAt } = playRound([['tess', '!rock'], ['yuri', '!scissors', 'youtube']]);
  assert.equal(game.state.winner, null);
  game.tick(revealedAt + REVEAL_MS);
  assert.equal(game.state.phase, 'finished');
  assert.equal(game.state.winner, 'twitch');
  assert.equal(game.state.endsAt, null);
  game.tick(revealedAt + REVEAL_MS + 600_000);
  assert.equal(game.state.phase, 'finished', 'nothing reopens without auto');
  assert.deepEqual(game.openJoining(revealedAt + REVEAL_MS + 600_001), { ok: true }, 'Rematch');
  assert.equal(game.state.result, null);
});

test('with auto on, joining reopens after the winner has been up for a while', () => {
  const { game, revealedAt } = playRound([['tess', '!rock'], ['yuri', '!scissors', 'youtube']], { auto: true });
  const over = revealedAt + REVEAL_MS;
  game.tick(over);
  assert.equal(game.state.endsAt, over + WINNER_PAUSE_MS);
  game.tick(over + WINNER_PAUSE_MS);
  assert.equal(game.state.phase, 'joining');
  assert.deepEqual(game.state.joined, { twitch: 0, youtube: 0 });
});

test('if only one side votes, it takes the point', () => {
  const { game } = playRound([['yuri', '!paper', 'youtube']]);
  assert.deepEqual(resultOf(game).hands, { twitch: null, youtube: 'paper' });
  assert.equal(resultOf(game).outcome, 'youtube');
});

test('the same hand on both sides is a draw: replayed with a 10-second clock, twice at most', () => {
  const { game, at } = inVote();
  const draw = (now: number): void => {
    game.handleChat(chat('tess', '!rock'), now);
    game.handleChat(chat('yuri', '!rock', 'youtube'), now);
  };
  draw(at);
  let now = toReveal(game, at);
  assert.equal(resultOf(game).outcome, 'draw');
  for (const replay of [1, 2]) {
    now += REVEAL_MS;
    game.tick(now);
    assert.equal(game.state.phase, 'vote');
    assert.equal(game.state.replay, replay);
    assert.equal(game.state.endsAt, now + REPLAY_VOTE_MS);
    assert.deepEqual(game.state.voters, { twitch: 0, youtube: 0 }, 'earlier votes do not carry over');
    draw(now);
    now = toReveal(game, now, REPLAY_VOTE_MS);
    assert.equal(resultOf(game).outcome, 'draw');
  }
  game.tick(now + REVEAL_MS);
  assert.equal(game.state.phase, 'finished');
  assert.equal(game.state.winner, null, 'a third draw gives nobody the point');
});

test('a draw that is broken in the replay gives the point', () => {
  const { game, at } = inVote();
  game.handleChat(chat('tess', '!rock'), at);
  game.handleChat(chat('yuri', '!rock', 'youtube'), at);
  const replayAt = toReveal(game, at) + REVEAL_MS;
  game.tick(replayAt);
  game.handleChat(chat('tess', '!paper'), replayAt);
  game.handleChat(chat('yuri', '!rock', 'youtube'), replayAt);
  game.tick(toReveal(game, replayAt, REPLAY_VOTE_MS) + REVEAL_MS);
  assert.equal(game.state.winner, 'twitch');
});

test('a round nobody votes in is void and replayed; two in a row end the match and switch auto off', () => {
  const { game, at } = inVote({ auto: true });
  let now = toReveal(game, at);
  assert.equal(resultOf(game).outcome, 'void');
  now += REVEAL_MS;
  game.tick(now);
  assert.equal(game.state.phase, 'vote');
  assert.equal(game.state.endsAt, now + VOTE_MS, 'the full vote time');
  now = toReveal(game, now) + REVEAL_MS;
  game.tick(now);
  assert.equal(game.state.phase, 'idle');
  assert.equal(game.state.settings.auto, false);
  assert.match(noticeOf(game), /nobody voted/);
});

test('a void round followed by a played one does not end the match', () => {
  const { game, at } = inVote();
  const second = toReveal(game, at) + REVEAL_MS;
  game.tick(second);
  game.handleChat(chat('tess', '!rock'), second);
  game.tick(toReveal(game, second) + REVEAL_MS);
  assert.equal(game.state.winner, 'twitch');
});

// --- votes are private until the reveal ---

test('the state says nothing about the votes before the reveal, only how many voted', () => {
  const votesOfRuns: readonly (readonly Line[])[] = [
    [['tess', '!rock'], ['a', '!rock'], ['yuri', '!paper', 'youtube'], ['a', '!scissors']],
    [['tess', '!paper'], ['a', '!scissors'], ['yuri', '!rock', 'youtube'], ['a', '!scissors']],
  ];
  const runs = votesOfRuns.map((votes) => {
    const { game, at } = inVote();
    const seen: string[] = [];
    game.onChange((state) => seen.push(JSON.stringify(state)));
    for (const [userId, text, platform] of votes) game.handleChat(chat(userId, text, platform), at + 1000);
    game.tick(at + VOTE_MS);
    game.handleChat(chat('tess', '!scissors'), at + VOTE_MS + 1);
    assert.deepEqual(game.state.voters, { twitch: 2, youtube: 1 });
    return seen;
  });
  const first = expected(runs[0], 'the first run');
  assert.ok(first.length >= 4);
  assert.deepEqual(first, runs[1]);
  for (const state of first) assert.doesNotMatch(state, HAND_WORDS);
});

test('a replay after a draw starts with the earlier hands gone from the state', () => {
  const { game, revealedAt } = playRound([['tess', '!rock'], ['yuri', '!rock', 'youtube']]);
  assert.match(JSON.stringify(game.state), HAND_WORDS);
  game.tick(revealedAt + REVEAL_MS);
  assert.equal(game.state.phase, 'vote');
  assert.doesNotMatch(JSON.stringify(game.state), HAND_WORDS);
});

// --- settings ---

test('the defaults are the ones in the spec', () => {
  assert.deepEqual(createRps().state.settings, { joinSeconds: 30, voteSeconds: 20, graceSeconds: 8, pointsToWin: 1, auto: false });
});

test('settings outside the allowed values are refused with a reason', () => {
  const game = createRps();
  for (const patch of [{ joinSeconds: 4 }, { voteSeconds: 9 }, { voteSeconds: 61 }, { graceSeconds: -1 }, { graceSeconds: 31 }, { auto: 'yes' }, { roundSeconds: 60 }, []]) {
    const result = game.setSettings(patch, T0);
    assert.equal(result.ok, false, JSON.stringify(patch));
    assert.ok(result.error.length > 10);
  }
  assert.deepEqual(game.state.settings, DEFAULT_SETTINGS);
  assert.equal(checkSettings({ voteSeconds: 10, graceSeconds: 0 }).ok, true);
  assert.throws(() => createRps({ voteSeconds: 1 }));
});

test('vote and grace times apply from the next vote; auto applies at once', () => {
  const { game, at } = inVote();
  assert.deepEqual(game.setSettings({ voteSeconds: 10, graceSeconds: 0 }, at), { ok: true });
  assert.equal(game.state.endsAt, at + VOTE_MS, 'the open vote keeps its clock');
  game.handleChat(chat('tess', '!rock'), at);
  const over = toReveal(game, at) + REVEAL_MS;
  game.tick(over);
  assert.equal(game.state.endsAt, null);
  game.setSettings({ auto: true }, over + 5);
  assert.equal(game.state.endsAt, over + 5 + WINNER_PAUSE_MS);
  game.setSettings({ auto: false }, over + 6);
  assert.equal(game.state.endsAt, null);
});

// --- the split, for the dashboard's Show the split ---

test('the split counts the votes so far, one per person, and tells the pages nothing', () => {
  const { game, at } = inVote();
  const nothing = { rock: 0, paper: 0, scissors: 0 };
  assert.deepEqual(game.split(), { twitch: nothing, youtube: nothing });
  game.handleChat(chat('tess', '!rock', 'twitch'), at + 1000);
  game.handleChat(chat('yuri', '!paper', 'youtube'), at + 1000);
  game.handleChat(chat('tess', '!scissors', 'twitch'), at + 2000);
  const seen: RpsState[] = [];
  game.onChange((state) => seen.push(state));
  const before = game.state;

  assert.deepEqual(game.split(), { twitch: { ...nothing, scissors: 1 }, youtube: { ...nothing, paper: 1 } });

  assert.equal(game.state, before, 'asking for the split changes nothing every page is sent');
  assert.deepEqual(seen, []);
  assert.doesNotMatch(JSON.stringify(game.state), HAND_WORDS);
});

test('the split is empty again when a new round opens', () => {
  const { game, revealedAt } = playRound([['tess', '!rock', 'twitch'], ['yuri', '!rock', 'youtube']]);
  game.tick(revealedAt + REVEAL_MS);
  assert.equal(game.state.phase, 'vote');
  assert.deepEqual(game.split().twitch, { rock: 0, paper: 0, scissors: 0 });
});

test('the state says how long this round\'s lock is, and a setting changed mid-vote does not change it', () => {
  const { game, at } = inVote();
  assert.equal(game.state.graceMs, GRACE_MS);
  game.setSettings({ graceSeconds: 1 }, at + 1000);
  game.tick(at + VOTE_MS);
  assert.equal(game.state.phase, 'lock');
  assert.equal(game.state.graceMs, GRACE_MS);
  assert.equal(game.state.endsAt, at + VOTE_MS + GRACE_MS);
});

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

// --- votes delivered late: counted by the time they were sent ---

test('a vote counts by the time it was sent, not the time it was delivered', () => {
  const { game, at } = inVote();
  const lockEnds = at + VOTE_MS + GRACE_MS;
  game.handleChat(chat('tess', '!rock', 'twitch'), at + 1000);
  game.tick(at + VOTE_MS);
  // YouTube chat is read every few seconds. This read comes after the lock ended, with one vote typed in time and one typed too late.
  game.handleChat({ ...chat('yuri', '!paper', 'youtube'), sentAt: lockEnds - 1 }, lockEnds + 900);
  game.handleChat({ ...chat('yana', '!scissors', 'youtube'), sentAt: lockEnds + 1 }, lockEnds + 900);
  assert.deepEqual(game.state.voters, { twitch: 1, youtube: 1 });
  // A chat that is pushed, like Twitch's, has no send time: the time it arrived is the time it was sent.
  assert.equal(game.handleChat(chat('tom', '!paper', 'twitch'), lockEnds + 900), false, 'too late');
  assert.equal(game.handleChat(chat('tia', '!rock', 'twitch'), lockEnds), true, 'the last moment of the lock still counts');
  game.tick(lockEnds + 1000);
  assert.deepEqual(resultOf(game).split, { twitch: { rock: 2, paper: 0, scissors: 0 }, youtube: { rock: 0, paper: 1, scissors: 0 } });
});

// --- a chat disconnects during a vote ---

test('a chat that dropped with votes in: the votes stand and the round is played', () => {
  const { game, at } = inVote();
  game.handleChat(chat('tess', '!rock', 'twitch'), at + 1000);
  game.handleChat(chat('yuri', '!scissors', 'youtube'), at + 1000);
  game.tick(at + VOTE_MS);
  game.tick(at + VOTE_MS + GRACE_MS, ['youtube']);
  assert.equal(game.state.phase, 'reveal');
  assert.equal(resultOf(game).outcome, 'twitch');
});

test('a chat that dropped with no votes in: the round is replayed once, with nothing revealed', () => {
  const { game, at } = inVote();
  game.handleChat(chat('tess', '!rock', 'twitch'), at + 1000);
  game.tick(at + VOTE_MS);
  const replayAt = at + VOTE_MS + GRACE_MS;
  game.tick(replayAt, ['youtube']);
  assert.equal(game.state.phase, 'vote', 'not a walkover for Twitch chat');
  assert.equal(game.state.result, null);
  assert.equal(game.state.endsAt, replayAt + VOTE_MS, 'the full vote time');
  assert.equal(game.state.replay, 0, 'it is not a draw replay');
  assert.deepEqual(game.state.voters, { twitch: 0, youtube: 0 });
  assert.equal(game.state.notice, 'YouTube chat is disconnected and had no votes in. The round is played again.');
  assert.doesNotMatch(JSON.stringify(game.state), HAND_WORDS);
});

test('the replayed round: the chat is back and votes, so it is played and the notice goes', () => {
  const { game, at } = inVote();
  game.tick(at + VOTE_MS);
  const replayAt = at + VOTE_MS + GRACE_MS;
  game.tick(replayAt, ['youtube']);
  game.handleChat(chat('tess', '!rock', 'twitch'), replayAt + 1000);
  game.handleChat(chat('yuri', '!paper', 'youtube'), replayAt + 1000);
  toReveal(game, replayAt);
  assert.equal(game.state.phase, 'reveal');
  assert.equal(resultOf(game).outcome, 'youtube');
  assert.equal(game.state.notice, null);
});

test('the replayed round: the chat is back but silent, so the usual rule gives the other side the point', () => {
  const { game, at } = inVote();
  game.tick(at + VOTE_MS);
  const replayAt = at + VOTE_MS + GRACE_MS;
  game.tick(replayAt, ['youtube']);
  game.handleChat(chat('tess', '!rock', 'twitch'), replayAt + 1000);
  game.tick(replayAt + VOTE_MS);
  game.tick(replayAt + VOTE_MS + GRACE_MS, []);
  assert.equal(resultOf(game).outcome, 'twitch');
});

test('the replayed round: the chat is still down, so the match ends with a notice, no winner and auto off', () => {
  const { game, at } = inVote({ auto: true });
  game.tick(at + VOTE_MS);
  const replayAt = at + VOTE_MS + GRACE_MS;
  game.tick(replayAt, ['youtube']);
  game.handleChat(chat('tess', '!rock', 'twitch'), replayAt + 1000);
  game.tick(replayAt + VOTE_MS);
  game.tick(replayAt + VOTE_MS + GRACE_MS, ['youtube']);
  assert.equal(game.state.phase, 'idle');
  assert.equal(game.state.winner, null);
  assert.equal(game.state.result, null, 'Twitch chat\'s hand is never shown');
  assert.equal(game.state.settings.auto, false);
  assert.equal(game.state.notice, 'The match ended with no winner, because YouTube chat is still disconnected.');
});

test('"replayed once" is counted per round: a later round whose chat drops is replayed too', () => {
  const { game, at } = inVote();
  game.tick(at + VOTE_MS);
  let now = at + VOTE_MS + GRACE_MS;
  game.tick(now, ['youtube']);
  // The replay is a draw, so the match goes on with a draw replay. Then the chat drops again.
  game.handleChat(chat('tess', '!rock', 'twitch'), now + 1000);
  game.handleChat(chat('yuri', '!rock', 'youtube'), now + 1000);
  now = toReveal(game, now);
  game.tick(now + REVEAL_MS);
  assert.equal(game.state.replay, 1);
  now += REVEAL_MS;
  game.tick(now + REPLAY_VOTE_MS);
  now += REPLAY_VOTE_MS + GRACE_MS;
  game.tick(now, ['youtube']);
  assert.equal(game.state.phase, 'vote', 'replayed, not ended');
  assert.equal(game.state.replay, 1, 'still the first draw replay');
});

test('a chat that is not in the match cannot stop it by being down, and both chats down ends it', () => {
  const lone = createRps({ seed: 1 });
  lone.openJoining(T0, 'twitch');
  lone.handleChat(chat('tess', '!join', 'twitch'), T0);
  lone.tick(T0 + JOIN_MS);
  lone.handleChat(chat('tess', '!rock', 'twitch'), T0 + JOIN_MS + 1000);
  lone.pick('paper');
  lone.tick(T0 + JOIN_MS + VOTE_MS);
  lone.tick(T0 + JOIN_MS + VOTE_MS + GRACE_MS, ['youtube']);
  assert.equal(resultOf(lone).outcome, STREAMER);

  const { game, at } = inVote();
  game.tick(at + VOTE_MS);
  const replayAt = at + VOTE_MS + GRACE_MS;
  game.tick(replayAt, ['twitch', 'youtube']);
  assert.equal(game.state.notice, 'Twitch chat and YouTube chat are disconnected and had no votes in. The round is played again.');
  game.tick(replayAt + VOTE_MS);
  game.tick(replayAt + VOTE_MS + GRACE_MS, ['twitch', 'youtube']);
  assert.equal(game.state.notice, 'The match ended with no winner, because Twitch chat and YouTube chat are still disconnected.');
});

test('against the streamer: the one chat dropped with no votes, so the round is replayed and a pick does not take the point', () => {
  const game = createRps({ seed: 1 });
  game.openJoining(T0, 'youtube');
  game.handleChat(chat('yuri', '!join', 'youtube'), T0);
  game.tick(T0 + JOIN_MS);
  game.pick('rock');
  game.tick(T0 + JOIN_MS + VOTE_MS);
  const replayAt = T0 + JOIN_MS + VOTE_MS + GRACE_MS;
  game.tick(replayAt, ['youtube']);
  assert.equal(game.state.phase, 'vote');
  assert.equal(game.picked(), false, 'the replay starts with no pick');
  game.pick('rock');
  game.tick(replayAt + VOTE_MS);
  game.tick(replayAt + VOTE_MS + GRACE_MS, ['youtube']);
  assert.equal(game.state.phase, 'idle');
  assert.match(noticeOf(game), /YouTube chat is still disconnected/);
});

test('the streamer\'s pick has the same end as the votes: none after the lock is over, while the last read is waited for', () => {
  const game = createRps({ seed: 1 });
  game.openJoining(T0, 'youtube');
  game.handleChat(chat('yuri', '!join', 'youtube'), T0);
  game.tick(T0 + JOIN_MS);
  game.tick(T0 + JOIN_MS + VOTE_MS);
  const lockEnds = T0 + JOIN_MS + VOTE_MS + GRACE_MS;
  assert.equal(game.pick('rock', lockEnds).ok, true, 'the last moment of the lock');
  const late = game.pick('paper', lockEnds + 1);
  assert.equal(late.ok, false);
  assert.match(late.error, /lock is over/);
  game.handleChat({ ...chat('yuri', '!scissors', 'youtube'), sentAt: lockEnds - 1 }, lockEnds + 900);
  game.tick(lockEnds + 1000);
  assert.deepEqual(resultOf(game).hands, { streamer: 'rock', youtube: 'scissors' });
});

test('a vote sent before this round\'s vote opened does not count, however late it is delivered', () => {
  const { game, at } = inVote();
  // Typed while joining was still open, and read a few seconds into the vote.
  assert.equal(game.handleChat({ ...chat('yuri', '!rock', 'youtube'), sentAt: at - 1 }, at + 4000), false);
  assert.equal(game.handleChat({ ...chat('yana', '!rock', 'youtube'), sentAt: at }, at + 4000), true, 'the first moment of the vote counts');
  assert.deepEqual(game.state.voters, { twitch: 0, youtube: 1 });
});

test('votes of a round that was thrown away are not counted in its replay when the chat hands them over late', () => {
  const { game, at } = inVote();
  game.handleChat(chat('tess', '!rock', 'twitch'), at + 1000);
  game.tick(at + VOTE_MS);
  const replayAt = at + VOTE_MS + GRACE_MS;
  // YouTube chat was down for the whole round, so the round is replayed. Then it comes back with what was typed meanwhile.
  game.tick(replayAt, ['youtube']);
  assert.equal(game.handleChat({ ...chat('yuri', '!paper', 'youtube'), sentAt: at + 5000 }, replayAt + 3000), false, 'a vote for the round that was thrown away');
  assert.equal(game.handleChat({ ...chat('yana', '!scissors', 'youtube'), sentAt: replayAt + 2000 }, replayAt + 3000), true, 'a vote for the replay');
  game.handleChat(chat('tess', '!rock', 'twitch'), replayAt + 3000);
  toReveal(game, replayAt);
  assert.deepEqual(resultOf(game).split.youtube, { rock: 0, paper: 0, scissors: 1 });
  assert.equal(resultOf(game).outcome, 'twitch');
});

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

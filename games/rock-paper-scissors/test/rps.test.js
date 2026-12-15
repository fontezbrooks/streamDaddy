import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRps, checkSettings, DEFAULT_SETTINGS, MAX_EMPTY_COUNTDOWNS, REVEAL_MS, REPLAY_VOTE_MS, WINNER_PAUSE_MS } from '../rps.js';

const T0 = 1_000_000;
const JOIN_MS = DEFAULT_SETTINGS.joinSeconds * 1000;
const VOTE_MS = DEFAULT_SETTINGS.voteSeconds * 1000;
const GRACE_MS = DEFAULT_SETTINGS.graceSeconds * 1000;
const HAND_WORDS = /rock|paper|scissors/i;

const chat = (userId, text, platform = 'twitch') => ({ platform, userId, displayName: userId, text });

/** A match in its vote, with one joined player on each side. `at` is the time the vote opened. */
const inVote = (options = {}) => {
  const game = createRps({ seed: 1, ...options });
  game.openJoining(T0);
  game.handleChat(chat('tess', '!join', 'twitch'), T0);
  game.handleChat(chat('yuri', '!join', 'youtube'), T0);
  game.tick(T0 + JOIN_MS);
  return { game, at: T0 + JOIN_MS };
};

/** Runs the clock from the open vote to the reveal. Returns the time of the reveal. */
const toReveal = (game, at, voteMs = VOTE_MS) => {
  game.tick(at + voteMs);
  game.tick(at + voteMs + GRACE_MS);
  return at + voteMs + GRACE_MS;
};

const playRound = (votes, options) => {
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
  assert.match(game.state.notice, /5 countdowns in a row/);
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
  assert.deepEqual(game.state.result.hands, { twitch: 'rock', youtube: 'scissors' });
});

test('a first vote from someone who has not joined adds them to the side', () => {
  const { game, at } = inVote();
  game.handleChat(chat('late', '!p', 'youtube'), at);
  assert.deepEqual(game.state.joined, { twitch: 1, youtube: 2 });
  assert.deepEqual(game.state.voters, { twitch: 0, youtube: 1 });
});

test('one vote each: a later vote replaces the earlier one', () => {
  const { game } = playRound([['tess', '!rock'], ['tess', '!paper'], ['yuri', '!rock', 'youtube']]);
  assert.deepEqual(game.state.result.split.twitch, { rock: 0, paper: 1, scissors: 0 });
  assert.equal(game.state.result.outcome, 'twitch');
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
  assert.equal(game.state.result.outcome, 'youtube');
  assert.equal(game.handleChat(chat('tess', '!scissors'), at + VOTE_MS + GRACE_MS + 1), false, 'too late');
});

test('each hand beats one hand and loses to one', () => {
  const wins = [['rock', 'scissors'], ['paper', 'rock'], ['scissors', 'paper']];
  for (const [winner, loser] of wins) {
    assert.equal(playRound([['tess', `!${winner}`], ['yuri', `!${loser}`, 'youtube']]).game.state.result.outcome, 'twitch');
    assert.equal(playRound([['tess', `!${loser}`], ['yuri', `!${winner}`, 'youtube']]).game.state.result.outcome, 'youtube');
  }
});

test('each side throws its most voted hand, whatever the crowd sizes', () => {
  const votes = [['yuri', '!scissors', 'youtube']];
  for (let i = 0; i < 30; i++) votes.push([`t${i}`, i < 20 ? '!paper' : '!rock', 'twitch']);
  const { game } = playRound(votes);
  assert.deepEqual(game.state.result.split.twitch, { rock: 10, paper: 20, scissors: 0 });
  assert.deepEqual(game.state.result.hands, { twitch: 'paper', youtube: 'scissors' });
  assert.equal(game.state.result.outcome, 'youtube');
  assert.deepEqual(game.state.result.tied, { twitch: false, youtube: false });
});

test('a tie inside a side is a seeded random pick among the tied hands, and the reveal says so', () => {
  const votes = [['a', '!rock'], ['b', '!paper'], ['yuri', '!scissors', 'youtube']];
  const picks = new Set();
  for (let seed = 0; seed < 20; seed++) {
    const { result } = playRound(votes, { seed }).game.state;
    assert.ok(['rock', 'paper'].includes(result.hands.twitch));
    assert.deepEqual(result.tied, { twitch: true, youtube: false });
    assert.equal(result.hands.twitch, playRound(votes, { seed }).game.state.result.hands.twitch, 'same seed, same pick');
    picks.add(result.hands.twitch);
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
  assert.deepEqual(game.state.result.hands, { twitch: null, youtube: 'paper' });
  assert.equal(game.state.result.outcome, 'youtube');
});

test('the same hand on both sides is a draw: replayed with a 10-second clock, twice at most', () => {
  const { game, at } = inVote();
  const draw = (now) => {
    game.handleChat(chat('tess', '!rock'), now);
    game.handleChat(chat('yuri', '!rock', 'youtube'), now);
  };
  draw(at);
  let now = toReveal(game, at);
  assert.equal(game.state.result.outcome, 'draw');
  for (const replay of [1, 2]) {
    now += REVEAL_MS;
    game.tick(now);
    assert.equal(game.state.phase, 'vote');
    assert.equal(game.state.replay, replay);
    assert.equal(game.state.endsAt, now + REPLAY_VOTE_MS);
    assert.deepEqual(game.state.voters, { twitch: 0, youtube: 0 }, 'earlier votes do not carry over');
    draw(now);
    now = toReveal(game, now, REPLAY_VOTE_MS);
    assert.equal(game.state.result.outcome, 'draw');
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
  assert.equal(game.state.result.outcome, 'void');
  now += REVEAL_MS;
  game.tick(now);
  assert.equal(game.state.phase, 'vote');
  assert.equal(game.state.endsAt, now + VOTE_MS, 'the full vote time');
  now = toReveal(game, now) + REVEAL_MS;
  game.tick(now);
  assert.equal(game.state.phase, 'idle');
  assert.equal(game.state.settings.auto, false);
  assert.match(game.state.notice, /nobody voted/);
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
  const runs = [
    [['tess', '!rock'], ['a', '!rock'], ['yuri', '!paper', 'youtube'], ['a', '!scissors']],
    [['tess', '!paper'], ['a', '!scissors'], ['yuri', '!rock', 'youtube'], ['a', '!scissors']],
  ].map((votes) => {
    const { game, at } = inVote();
    const seen = [];
    game.onChange((state) => seen.push(JSON.stringify(state)));
    for (const [userId, text, platform] of votes) game.handleChat(chat(userId, text, platform), at + 1000);
    game.tick(at + VOTE_MS);
    game.handleChat(chat('tess', '!scissors'), at + VOTE_MS + 1);
    assert.deepEqual(game.state.voters, { twitch: 2, youtube: 1 });
    return seen;
  });
  assert.ok(runs[0].length >= 4);
  assert.deepEqual(runs[0], runs[1]);
  for (const state of runs[0]) assert.doesNotMatch(state, HAND_WORDS);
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
  assert.deepEqual(createRps().state.settings, { joinSeconds: 30, voteSeconds: 20, graceSeconds: 8, auto: false });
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
  const seen = [];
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

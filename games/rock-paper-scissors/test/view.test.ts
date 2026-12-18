// What the overlay and the full view work out from the public state, kept apart from React so it can be tested here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, shownHand, verdict, pump, PUMPS, sideNames, pickNote, splitText, whyWon, scoreLine, clutchName, streakText, overDetail, lastWinnerText } from '../web/src/view.ts';
import type { Hand, PerSide, Result, RpsState } from '../types.ts';

type Phase = RpsState['phase'];
/** What every match here has. A test adds the rest. */
type Base = Pick<RpsState, 'phase' | 'result' | 'endsAt' | 'graceMs'> & { readonly settings: { readonly graceSeconds: number } };

const SIDE_NAMES = { twitch: 'Twitch chat', youtube: 'YouTube chat' };
const result = (twitch: Hand | null, youtube: Hand | null, outcome: Result['outcome']) => ({ hands: { twitch, youtube }, tied: { twitch: false, youtube: false }, outcome });
const base = (phase: Phase): Base => ({ phase, result: null, endsAt: null, graceMs: 8000, settings: { graceSeconds: 8 } });
const match = <Extra extends object>(phase: Phase, extra: Extra): Base & Extra => ({ ...base(phase), ...extra });

test('the clock rounds up and never goes below zero', () => {
  assert.equal(clock(19_001), '0:20');
  assert.equal(clock(61_000), '1:01');
  assert.equal(clock(-500), '0:00');
});

test('before the reveal both sides show the fist, whatever the page was sent', () => {
  // A result must never be in the state this early. If a bug put one there, the page still draws fists.
  const leaked = result('paper', 'scissors', 'youtube');
  for (const phase of ['idle', 'joining', 'vote', 'lock'] as const) {
    for (const side of ['twitch', 'youtube'] as const) assert.equal(shownHand(match(phase, { result: leaked }), side), 'rock', phase);
  }
});

test('at the reveal and after it each side shows the hand it threw, or nothing when it did not vote', () => {
  for (const phase of ['reveal', 'finished'] as const) {
    const shown = match(phase, { result: result('paper', null, 'twitch') });
    assert.equal(shownHand(shown, 'twitch'), 'paper');
    assert.equal(shownHand(shown, 'youtube'), null);
  }
});

test('the verdict says how the round went', () => {
  assert.deepEqual(verdict(result('scissors', 'paper', 'twitch'), SIDE_NAMES), { headline: 'Scissors cut paper', detail: 'Twitch chat takes the point' });
  assert.deepEqual(verdict(result('rock', 'paper', 'youtube'), SIDE_NAMES), { headline: 'Paper covers rock', detail: 'YouTube chat takes the point' });
  assert.deepEqual(verdict(result('rock', 'rock', 'draw'), SIDE_NAMES), { headline: 'Draw', detail: 'Both threw rock' });
  assert.deepEqual(verdict(result(null, 'rock', 'youtube'), SIDE_NAMES), { headline: 'YouTube chat takes the point', detail: 'Twitch chat did not vote' });
  assert.deepEqual(verdict(result(null, null, 'void'), SIDE_NAMES), { headline: 'Nobody voted', detail: 'The round does not count' });
});

test('the fists pump three times over the lock, timed from the server clock', () => {
  const lock = match('lock', { endsAt: 108_000 });
  assert.equal(PUMPS, 3);
  // The lock began at 100 000. A page that loads 2 seconds in starts 2 seconds into the pump.
  assert.deepEqual(pump(lock, 100_000), { beatMs: 8000 / 3, delayMs: 0 });
  assert.deepEqual(pump(lock, 102_000), { beatMs: 8000 / 3, delayMs: -2000 });
});

test('there is no pump outside the lock or with no grace time', () => {
  assert.equal(pump(match('vote', { endsAt: 108_000 }), 100_000), null);
  assert.equal(pump(match('lock', { endsAt: 108_000, graceMs: 0 }), 108_000), null);
});

test('the pump uses the grace time this round started with, not a setting changed since', () => {
  // The streamer saved 1 second during the vote. That is for the next round: this lock still lasts 8.
  const lock = match('lock', { endsAt: 108_000, settings: { graceSeconds: 1 } });
  assert.deepEqual(pump(lock, 102_000), { beatMs: 8000 / 3, delayMs: -2000 });
});

// --- one chat against the streamer ---

const AGAINST = ['twitch', 'streamer'] as const;
const thrown = (hands: PerSide<Hand | null>, outcome: Result['outcome'], house = false) => ({ hands, tied: {}, outcome, house });

test('a match of two chats is named as before', () => {
  assert.deepEqual(sideNames(match('vote', { sides: ['twitch', 'youtube'] })), SIDE_NAMES);
  assert.deepEqual(sideNames(match('reveal', { sides: ['twitch', 'youtube'], result: result('rock', 'paper', 'youtube') })), SIDE_NAMES);
});

test('the streamer\'s side is named in plain text, and as the house only once the reveal says the house picked', () => {
  const house = thrown({ twitch: 'rock', streamer: 'paper' }, 'streamer', true);
  // A result must never be in the state this early. If a bug put one there, the name still says nothing.
  for (const phase of ['idle', 'joining', 'vote', 'lock'] as const) {
    assert.deepEqual(sideNames(match(phase, { sides: AGAINST, result: house })), { twitch: 'Twitch chat', streamer: 'The streamer' }, phase);
    assert.equal(pickNote(match(phase, { sides: AGAINST, result: house }), 'streamer'), null, phase);
  }
  for (const phase of ['reveal', 'finished'] as const) {
    assert.deepEqual(sideNames(match(phase, { sides: AGAINST, result: house })), { twitch: 'Twitch chat', streamer: 'The house' });
    assert.equal(sideNames(match(phase, { sides: AGAINST, result: { ...house, house: false } })).streamer, 'The streamer');
  }
  assert.deepEqual(sideNames(match('vote', { sides: ['streamer', 'youtube'] })), { streamer: 'The streamer', youtube: 'YouTube chat' });
});

test('after the reveal the streamer\'s side says whether the streamer or the house picked', () => {
  const picked = match('reveal', { sides: AGAINST, result: thrown({ twitch: 'rock', streamer: 'paper' }, 'streamer') });
  assert.equal(pickNote(picked, 'streamer'), 'The streamer picked');
  assert.equal(pickNote(picked, 'twitch'), null, 'a chat has a split, not a pick');
  const house = match('reveal', { sides: AGAINST, result: thrown({ twitch: 'rock', streamer: 'paper' }, 'streamer', true) });
  assert.equal(pickNote(house, 'streamer'), 'No pick in time: the house picked');
  const nobody = match('reveal', { sides: AGAINST, result: thrown({ twitch: null, streamer: null }, 'void') });
  assert.equal(pickNote(nobody, 'streamer'), 'No pick');
});

test('the verdict for a chat against the streamer', () => {
  const names = { twitch: 'Twitch chat', streamer: 'The streamer' };
  assert.deepEqual(verdict(thrown({ twitch: 'scissors', streamer: 'rock' }, 'streamer'), names), { headline: 'Rock crushes scissors', detail: 'The streamer takes the point' });
  assert.deepEqual(verdict(thrown({ twitch: 'paper', streamer: 'rock' }, 'twitch'), names), { headline: 'Paper covers rock', detail: 'Twitch chat takes the point' });
  assert.deepEqual(verdict(thrown({ twitch: null, streamer: 'rock' }, 'streamer'), names), { headline: 'The streamer takes the point', detail: 'Twitch chat did not vote' });
  assert.deepEqual(verdict(thrown({ streamer: 'paper', youtube: 'paper' }, 'draw'), { ...names, youtube: 'YouTube chat' }), { headline: 'Draw', detail: 'Both threw paper' });
  assert.deepEqual(verdict(thrown({ twitch: null, streamer: null }, 'void'), names), { headline: 'Nobody voted', detail: 'The round does not count' });
});

// --- states seen less often ---

test('a side\'s split is its votes per hand, or "No votes" in place of three zeros', () => {
  assert.equal(splitText({ rock: 1, paper: 0, scissors: 2 }), 'rock 1 · paper 0 · scissors 2');
  assert.equal(splitText({ rock: 0, paper: 0, scissors: 0 }), 'No votes');
});

test('match over says why the winner won, without saying "takes the point" under "wins"', () => {
  assert.equal(whyWon(result('scissors', 'paper', 'twitch'), SIDE_NAMES), 'Scissors cut paper');
  assert.equal(whyWon(result(null, 'rock', 'youtube'), SIDE_NAMES), 'Twitch chat did not vote');
  assert.equal(whyWon(thrown({ twitch: null, streamer: 'rock' }, 'streamer'), { twitch: 'Twitch chat', streamer: 'The streamer' }), 'Twitch chat did not vote');
});

// --- best of three, the clutch pick and the streak ---

const CHATS = ['twitch', 'youtube'] as const;
type Match = Pick<RpsState, 'sides' | 'target' | 'round' | 'score' | 'winner' | 'streak'>;
type Shown = Pick<Result, 'hands' | 'outcome'> & Partial<Pick<Result, 'house' | 'clutch'>>;
const scored = (phase: Phase, extra: Partial<Match> & { readonly result?: Shown } = {}) => match(phase, { sides: CHATS, target: 2, round: 2, score: { twitch: 1, youtube: 0 }, winner: null, streak: null, ...extra });

test('the score is shown only when there is more than one point to win', () => {
  assert.equal(scoreLine(scored('vote')), '1 – 0');
  assert.equal(scoreLine(scored('vote', { target: 1 })), null);
});

test('the clutch pick is not looked at before the reveal, and not at match over', () => {
  const held = { ...result('rock', 'scissors', 'twitch'), clutch: { side: 'twitch', name: 'Tess' } as const };
  // A result must never be in the state this early. If a bug put one there, the page still names nobody.
  for (const phase of ['idle', 'joining', 'vote', 'lock', 'finished'] as const) assert.equal(clutchName(scored(phase, { result: held })), null, phase);
  assert.equal(clutchName(scored('reveal', { result: held })), 'Tess');
  assert.equal(clutchName(scored('reveal', { result: { ...held, clutch: null } })), null);
});

test('match over: the streak from the second win on', () => {
  const won = (count: number) => scored('finished', { winner: 'twitch', streak: { side: 'twitch', count } });
  assert.equal(streakText(won(1)), null);
  assert.equal(streakText(won(3)), 'Twitch chat has won 3 in a row');
  assert.equal(streakText(scored('vote', { streak: { side: 'twitch', count: 3 } })), null, 'only at match over');
  assert.equal(streakText(scored('finished', { sides: AGAINST, winner: 'streamer', streak: { side: 'streamer', count: 2 }, result: thrown({ twitch: 'rock', streamer: 'paper' }, 'streamer', true) })), 'The streamer has won 2 in a row');
});

test('match over says the score when there is more than one point to win, and why when there is one', () => {
  const last = result('rock', 'scissors', 'twitch');
  assert.equal(overDetail(scored('finished', { winner: 'twitch', score: { twitch: 2, youtube: 1 }, result: last })), 'Twitch chat 2 – 1 YouTube chat');
  assert.equal(overDetail(scored('finished', { score: { twitch: 1, youtube: 1 }, result: last })), 'Level at 1 – 1 after the last round');
  assert.equal(overDetail(scored('finished', { target: 1, winner: 'twitch', result: last })), 'Rock crushes scissors');
  assert.equal(overDetail(scored('finished', { target: 1, result: result('rock', 'rock', 'draw') })), 'Still a draw after the replays');
});

test('the house is named for a round it picked, and not as the winner of a match of several rounds', () => {
  const house = thrown({ twitch: 'rock', streamer: 'paper' }, 'streamer', true);
  assert.equal(sideNames(scored('reveal', { sides: AGAINST, result: house })).streamer, 'The house');
  assert.equal(sideNames(scored('finished', { sides: AGAINST, result: house })).streamer, 'The streamer');
});

test('between matches: the last winner, by the name of the side, or that nobody won yet', () => {
  assert.equal(lastWinnerText({ lastWinner: null }), 'Waiting for the streamer');
  assert.equal(lastWinnerText({ lastWinner: 'youtube' }), 'Last winner: YouTube chat');
  assert.equal(lastWinnerText({ lastWinner: 'streamer' }), 'Last winner: The streamer');
});

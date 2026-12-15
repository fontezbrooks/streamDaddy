// What the overlay and the full view work out from the public state, kept apart from React so it can be tested here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, shownHand, verdict, pump, PUMPS, sideNames, pickNote, splitText, whyWon } from '../web/src/view.js';

const SIDE_NAMES = { twitch: 'Twitch chat', youtube: 'YouTube chat' };
const result = (twitch, youtube, outcome) => ({ hands: { twitch, youtube }, tied: { twitch: false, youtube: false }, outcome });
const match = (phase, extra = {}) => ({ phase, result: null, endsAt: null, graceMs: 8000, settings: { graceSeconds: 8 }, ...extra });

test('the clock rounds up and never goes below zero', () => {
  assert.equal(clock(19_001), '0:20');
  assert.equal(clock(61_000), '1:01');
  assert.equal(clock(-500), '0:00');
});

test('before the reveal both sides show the fist, whatever the page was sent', () => {
  // A result must never be in the state this early. If a bug put one there, the page still draws fists.
  const leaked = result('paper', 'scissors', 'youtube');
  for (const phase of ['idle', 'joining', 'vote', 'lock']) {
    for (const side of ['twitch', 'youtube']) assert.equal(shownHand(match(phase, { result: leaked }), side), 'rock', phase);
  }
});

test('at the reveal and after it each side shows the hand it threw, or nothing when it did not vote', () => {
  for (const phase of ['reveal', 'finished']) {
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

const AGAINST = ['twitch', 'streamer'];
const thrown = (hands, outcome, house = false) => ({ hands, tied: {}, outcome, house });

test('a match of two chats is named as before', () => {
  assert.deepEqual(sideNames(match('vote', { sides: ['twitch', 'youtube'] })), SIDE_NAMES);
  assert.deepEqual(sideNames(match('reveal', { sides: ['twitch', 'youtube'], result: result('rock', 'paper', 'youtube') })), SIDE_NAMES);
});

test('the streamer\'s side is named in plain text, and as the house only once the reveal says the house picked', () => {
  const house = thrown({ twitch: 'rock', streamer: 'paper' }, 'streamer', true);
  // A result must never be in the state this early. If a bug put one there, the name still says nothing.
  for (const phase of ['idle', 'joining', 'vote', 'lock']) {
    assert.deepEqual(sideNames(match(phase, { sides: AGAINST, result: house })), { twitch: 'Twitch chat', streamer: 'The streamer' }, phase);
    assert.equal(pickNote(match(phase, { sides: AGAINST, result: house }), 'streamer'), null, phase);
  }
  for (const phase of ['reveal', 'finished']) {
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

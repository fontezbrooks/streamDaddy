// What the overlay and the full view work out from the public state, kept apart from React so it can be tested here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, shownHand, verdict, pump, PUMPS } from '../web/src/view.js';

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

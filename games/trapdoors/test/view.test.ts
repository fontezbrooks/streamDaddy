import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expected } from '../../../shared/read.ts';
import { createGame } from '../game.ts';
import { phaseText, timerText } from '../web/src/view.ts';

const T0 = 1_000_000;
const join = (game: ReturnType<typeof createGame>, name: string): boolean => game.handleChat({ platform: 'sim', userId: name, displayName: name, text: '!join' }, T0);

test('the dashboard says what stage a round is in, and how long is left', () => {
  const game = createGame({ seed: 3 });
  assert.equal(phaseText(game.state), 'No round. Press Open round when you are ready.');
  assert.equal(timerText(game.state, T0), '');

  game.openJoining(T0);
  join(game, 'Ann');
  assert.match(phaseText(game.state), /^Joining is open\. Need 1 more player before a round can start/);
  assert.equal(timerText(game.state, T0 + 1_500), '0:59', 'not called a start while nobody can start');
  join(game, 'Bob');
  assert.equal(phaseText(game.state), 'Joining is open. Viewers type !join in chat.');
  assert.equal(timerText(game.state, T0), 'Starts in 1:00');

  game.startRound(T0);
  assert.equal(phaseText(game.state), 'Round in progress.');
  assert.equal(timerText(game.state, T0 + 10_000), '0:50 left');

  game.setSettings({ auto: true }, T0);
  game.tick(T0 + 60_000);
  assert.equal(phaseText(game.state), `Round over. ${expected(game.state.winner, 'a winner').name} won.`);
  assert.equal(timerText(game.state, T0 + 60_000), 'Next round in 0:10');
});

test('joining that closed by itself says why', () => {
  const game = createGame({ seed: 3 });
  game.openJoining(T0);
  for (let i = 1; i <= 5; i++) game.tick(T0 + i * 60_000);
  assert.match(phaseText(game.state), /^Joining closed .* Press Open round to start again\.$/);
});

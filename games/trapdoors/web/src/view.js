// What the Trapdoors dashboard says, worked out from the public state. No React here, so `npm test` can run it
// with nothing installed.
import { clock, plural } from '../../../../shared/ui/words.js';

export const MIN_PLAYERS = 2;
/** @type {Record<string, string>} */
const PHASE_TEXT = {
  idle: 'No round. Press Open round when you are ready.',
  joining: 'Joining is open. Viewers type !join in chat.',
  running: 'Round in progress.',
};

/**
 * @typedef {{phase: string, players: unknown[], joinEndsAt: number | null, reopenAt: number | null, notice: string | null,
 *   round: {startedAt: number, durationMs: number} | null, winner: {name: string} | null}} Round
 */

/** @param {Round} state */
const missing = (state) => MIN_PLAYERS - state.players.length;

/**
 * @param {Round} state
 * @returns {string}
 */
export function phaseText(state) {
  if (state.phase === 'finished') return `Round over. ${state.winner?.name} won.`;
  if (state.phase === 'joining' && missing(state) > 0) {
    return `Joining is open. Need ${plural(missing(state), 'more player')} before a round can start; the countdown restarts a few times, then joining closes.`;
  }
  if (state.phase === 'idle' && state.notice) return `${state.notice} Press Open round to start again.`;
  return PHASE_TEXT[state.phase];
}

/**
 * @param {Round} state
 * @param {number} now the server's time
 * @returns {string} empty when nothing is counting
 */
export function timerText(state, now) {
  // With too few players the countdown restarts or joining closes, so it is not called a start.
  if (state.phase === 'joining' && state.joinEndsAt !== null) return `${missing(state) > 0 ? '' : 'Starts in '}${clock(state.joinEndsAt - now)}`;
  if (state.phase === 'running' && state.round) return `${clock(state.round.startedAt + state.round.durationMs - now)} left`;
  if (state.phase === 'finished' && state.reopenAt) return `Next round in ${clock(state.reopenAt - now)}`;
  return '';
}

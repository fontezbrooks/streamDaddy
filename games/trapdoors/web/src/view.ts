// What the Trapdoors dashboard says, worked out from the public state. No React here, so `npm test` can run it
// with nothing installed.
import type { Round, TrapdoorsState, Winner } from '../../types.ts';
import { clock, plural } from '../../../../shared/ui/words.ts';

export const MIN_PLAYERS = 2;
const PHASE_TEXT = {
  idle: 'No round. Press Open round when you are ready.',
  joining: 'Joining is open. Viewers type !join in chat.',
  running: 'Round in progress.',
} as const;

/** What is looked at here of a round. */
interface Shown extends Pick<TrapdoorsState, 'phase' | 'players' | 'joinEndsAt' | 'reopenAt' | 'notice'> {
  readonly round: Pick<Round, 'startedAt' | 'durationMs'> | null;
  readonly winner: Pick<Winner, 'name'> | null;
}

const missing = (state: Shown): number => MIN_PLAYERS - state.players.length;

export function phaseText(state: Shown): string {
  if (state.phase === 'finished') return `Round over. ${state.winner?.name} won.`;
  if (state.phase === 'joining' && missing(state) > 0) {
    return `Joining is open. Need ${plural(missing(state), 'more player')} before a round can start; the countdown restarts a few times, then joining closes.`;
  }
  if (state.phase === 'idle' && state.notice) return `${state.notice} Press Open round to start again.`;
  return PHASE_TEXT[state.phase];
}

/**
 * @param now the server's time
 * @returns empty when nothing is counting
 */
export function timerText(state: Shown, now: number): string {
  // With too few players the countdown restarts or joining closes, so it is not called a start.
  if (state.phase === 'joining' && state.joinEndsAt !== null) return `${missing(state) > 0 ? '' : 'Starts in '}${clock(state.joinEndsAt - now)}`;
  if (state.phase === 'running' && state.round) return `${clock(state.round.startedAt + state.round.durationMs - now)} left`;
  if (state.phase === 'finished' && state.reopenAt) return `Next round in ${clock(state.reopenAt - now)}`;
  return '';
}

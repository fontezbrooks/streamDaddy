// What the pages work out from the public state. No React here, so `npm test` can run it with nothing installed.
import type { RealChat } from '../../../../shared/types.ts';
import type { Hand, PerSide, Result, RpsState, Side } from '../../types.ts';
export { clock } from '../../../../shared/ui/words.ts';

export const CHATS: readonly RealChat[] = ['twitch', 'youtube'];
export const STREAMER = 'streamer';
export const HANDS: readonly Hand[] = ['rock', 'paper', 'scissors'];
const SIDES: readonly Side[] = [...CHATS, STREAMER];

/** How many times the fists pump during the lock. The same every round. */
export const PUMPS = 3;
const WINS: Readonly<Record<Hand, string>> = { rock: 'Rock crushes scissors', paper: 'Paper covers rock', scissors: 'Scissors cut paper' };
const REVEALED: readonly RpsState['phase'][] = ['reveal', 'finished'];
/** Plain text, no logos. The streamer's side is the house when the streamer did not pick in time. */
const NAMES: Readonly<Record<Side, string>> = { twitch: 'Twitch chat', youtube: 'YouTube chat', [STREAMER]: 'The streamer' };
const HOUSE = 'The house';

/** A match, with as much of its result as is looked at. */
interface With<Part> { readonly phase: RpsState['phase']; readonly result: Part | null }
type House = Partial<Pick<Result, 'house'>>;
type Hands = Pick<Result, 'hands'>;
type Thrown = Pick<Result, 'hands' | 'outcome'>;

/** The result, once the server says the reveal is on. Before that the pages do not look at one. */
const revealed = <Part>(match: With<Part>): Part | null => (REVEALED.includes(match.phase) ? match.result : null);

/** @param match more than one point to win, so there is a score to show */
const isLong = (match: { readonly target?: number }): boolean => (match.target ?? 1) > 1;

/** The name of each side in this match. */
export function sideNames(match: With<House> & { readonly sides: readonly Side[]; readonly target?: number }): PerSide<string> {
  // The house picks for one round. It is not the winner of a match of several.
  const isHouse = Boolean(revealed(match)?.house) && !(match.phase === 'finished' && isLong(match));
  return Object.fromEntries(match.sides.map((side) => [side, side === STREAMER && isHouse ? HOUSE : NAMES[side]]));
}

/**
 * What the streamer's side says under its hand after the reveal, where a chat shows its split.
 * @returns null for a chat, and before the reveal
 */
export function pickNote(match: With<Hands & House>, side: Side): string | null {
  const result = revealed(match);
  if (side !== STREAMER || !result) return null;
  if (result.house) return 'No pick in time: the house picked';
  return result.hands[side] ? 'The streamer picked' : 'No pick';
}

/**
 * The hand to draw for a side. Before the reveal it is the fist for both sides, always: the page does not
 * look at a result until the server says the reveal is on.
 * @returns null: the side did not vote
 */
export function shownHand(match: With<Hands>, side: Side): Hand | null {
  const result = revealed(match);
  if (!result) return 'rock';
  return result.hands[side] ?? null;
}

/** @param names the side names */
export function verdict({ hands, outcome }: Thrown, names: PerSide<string>): { readonly headline: string; readonly detail: string } {
  if (outcome === 'void') return { headline: 'Nobody voted', detail: 'The round does not count' };
  if (outcome === 'draw') return { headline: 'Draw', detail: `Both threw ${Object.values(hands)[0]}` };
  const point = `${names[outcome]} takes the point`;
  const silent = SIDES.find((side) => hands[side] === null);
  if (silent) return { headline: point, detail: `${names[silent]} did not vote` };
  const hand = hands[outcome];
  return { headline: hand ? WINS[hand] : point, detail: point };
}

/**
 * Under "X wins" at match over: why. A walkover says who did not vote, not "takes the point" a second time.
 * @param names the side names
 */
export function whyWon(result: Thrown, names: PerSide<string>): string {
  const { headline, detail } = verdict(result, names);
  return Object.values(result.hands).includes(null) ? detail : headline;
}

/** The score, left side first. Null when one point wins: there is nothing to count. */
export function scoreLine(match: Pick<RpsState, 'sides' | 'target' | 'score'>): string | null {
  return isLong(match) ? match.sides.map((side) => match.score[side]).join(' – ') : null;
}

/** The voter named at the reveal, and only then. */
export function clutchName(match: With<Partial<Pick<Result, 'clutch'>>>): string | null {
  return match.phase === 'reveal' ? match.result?.clutch?.name ?? null : null;
}

/** At match over, from the second win in a row. The streamer is named, never the house: a streak is of matches. */
export function streakText({ phase, streak }: Pick<RpsState, 'phase' | 'streak'>): string | null {
  return phase === 'finished' && streak && streak.count > 1 ? `${NAMES[streak.side]} has won ${streak.count} in a row` : null;
}

/** On the full view while no match is on, under "Next match soon". The words are Trapdoors'. */
export function lastWinnerText({ lastWinner }: Pick<RpsState, 'lastWinner'>): string {
  return lastWinner ? `Last winner: ${NAMES[lastWinner]}` : 'Waiting for the streamer';
}

/** The line under "X wins" or "No winner": the score, or with one point to win, why. */
export function overDetail(match: With<Thrown & House> & Pick<RpsState, 'sides' | 'target' | 'score' | 'winner'>): string {
  const names = sideNames(match);
  const score = scoreLine(match);
  if (score) return match.winner ? `${names[match.sides[0]]} ${score} ${names[match.sides[1]]}` : `Level at ${score} after the last round`;
  return match.winner && match.result ? whyWon(match.result, names) : 'Still a draw after the replays';
}

/**
 * One side's split, as the reveal shows it.
 * @param votes votes per hand
 */
export function splitText(votes: Readonly<Record<Hand, number>>): string {
  const hands = Object.entries(votes);
  return hands.some(([, count]) => count > 0) ? hands.map(([hand, count]) => `${hand} ${count}`).join(' · ') : 'No votes';
}

/**
 * The fist pump of the lock: PUMPS beats that fill the lock. It is worked out from the stage, the server
 * clock and the grace time the round started with, never from a vote, so it is the same whatever was voted.
 * @param now the server's time
 * @returns delayMs is zero or less: how far into the pump a page starts
 */
export function pump(match: Pick<RpsState, 'phase' | 'endsAt' | 'graceMs'>, now: number): { readonly beatMs: number; readonly delayMs: number } | null {
  const lockMs = match.graceMs;
  if (match.phase !== 'lock' || match.endsAt === null || lockMs === 0) return null;
  return { beatMs: lockMs / PUMPS, delayMs: Math.min(0, match.endsAt - lockMs - now) };
}

// What the pages work out from the public state. No React here, so `npm test` can run it with nothing installed.
export { clock } from '../../../../shared/ui/words.js';

/** How many times the fists pump during the lock. The same every round. */
export const PUMPS = 3;
const WINS = { rock: 'Rock crushes scissors', paper: 'Paper covers rock', scissors: 'Scissors cut paper' };
const REVEALED = ['reveal', 'finished'];
const STREAMER = 'streamer';
/** Plain text, no logos. The streamer's side is the house when the streamer did not pick in time. */
/** @type {Record<string, string>} */
const NAMES = { twitch: 'Twitch chat', youtube: 'YouTube chat', [STREAMER]: 'The streamer' };
const HOUSE = 'The house';

/**
 * The result, once the server says the reveal is on. Before that the pages do not look at one.
 * @template R
 * @param {{phase: string, result: R | null}} match
 * @returns {R | null}
 */
const revealed = (match) => (REVEALED.includes(match.phase) ? match.result : null);

/** @param {{target?: number}} match more than one point to win, so there is a score to show */
const isLong = (match) => (match.target ?? 1) > 1;

/**
 * The name of each side in this match.
 * @param {{phase: string, sides: string[], result: {house?: boolean} | null, target?: number}} match
 * @returns {Record<string, string>}
 */
export function sideNames(match) {
  // The house picks for one round. It is not the winner of a match of several.
  const isHouse = Boolean(revealed(match)?.house) && !(match.phase === 'finished' && isLong(match));
  return Object.fromEntries(match.sides.map((side) => [side, side === STREAMER && isHouse ? HOUSE : NAMES[side]]));
}

/**
 * What the streamer's side says under its hand after the reveal, where a chat shows its split.
 * @param {{phase: string, result: {hands: Record<string, string | null>, house?: boolean} | null}} match
 * @param {string} side
 * @returns {string | null} null for a chat, and before the reveal
 */
export function pickNote(match, side) {
  const result = revealed(match);
  if (side !== STREAMER || !result) return null;
  if (result.house) return 'No pick in time: the house picked';
  return result.hands[side] ? 'The streamer picked' : 'No pick';
}

/**
 * The hand to draw for a side. Before the reveal it is the fist for both sides, always: the page does not
 * look at a result until the server says the reveal is on.
 * @param {{phase: string, result: {hands: Record<string, string | null>} | null}} match
 * @param {string} side
 * @returns {'rock' | 'paper' | 'scissors' | null} null: the side did not vote
 */
export function shownHand(match, side) {
  const result = revealed(match);
  if (!result) return 'rock';
  return /** @type {'rock' | 'paper' | 'scissors' | null} */ (result.hands[side]);
}

/**
 * @param {{hands: Record<string, string | null>, outcome: string}} result
 * @param {Record<string, string>} names the side names
 * @returns {{headline: string, detail: string}}
 */
export function verdict({ hands, outcome }, names) {
  if (outcome === 'void') return { headline: 'Nobody voted', detail: 'The round does not count' };
  if (outcome === 'draw') return { headline: 'Draw', detail: `Both threw ${Object.values(hands)[0]}` };
  const point = `${names[outcome]} takes the point`;
  const silent = Object.keys(hands).find((side) => hands[side] === null);
  if (silent) return { headline: point, detail: `${names[silent]} did not vote` };
  return { headline: WINS[/** @type {keyof typeof WINS} */ (hands[outcome])], detail: point };
}

/**
 * Under "X wins" at match over: why. A walkover says who did not vote, not "takes the point" a second time.
 * @param {{hands: Record<string, string | null>, outcome: string}} result
 * @param {Record<string, string>} names the side names
 * @returns {string}
 */
export function whyWon(result, names) {
  const { headline, detail } = verdict(result, names);
  return Object.values(result.hands).includes(null) ? detail : headline;
}

/**
 * @typedef {{phase: string, sides: string[], target: number, score: Record<string, number>, winner: string | null,
 *   streak: {side: string, count: number} | null, result: any}} Scored
 */

/**
 * The score, left side first. Null when one point wins: there is nothing to count.
 * @param {Scored} match
 * @returns {string | null}
 */
export function scoreLine(match) {
  return isLong(match) ? match.sides.map((side) => match.score[side]).join(' – ') : null;
}

/**
 * The voter named at the reveal, and only then.
 * @param {{phase: string, result: {clutch: {name: string} | null} | null}} match
 * @returns {string | null}
 */
export function clutchName(match) {
  return match.phase === 'reveal' ? match.result?.clutch?.name ?? null : null;
}

/**
 * At match over, from the second win in a row. The streamer is named, never the house: a streak is of matches.
 * @param {Scored} match
 * @returns {string | null}
 */
export function streakText({ phase, streak }) {
  return phase === 'finished' && streak && streak.count > 1 ? `${NAMES[streak.side]} has won ${streak.count} in a row` : null;
}

/**
 * On the full view while no match is on, under "Next match soon". The words are Trapdoors'.
 * @param {{lastWinner: string | null}} match
 * @returns {string}
 */
export function lastWinnerText({ lastWinner }) {
  return lastWinner ? `Last winner: ${NAMES[lastWinner]}` : 'Waiting for the streamer';
}

/**
 * The line under "X wins" or "No winner": the score, or with one point to win, why.
 * @param {Scored} match
 * @returns {string}
 */
export function overDetail(match) {
  const names = sideNames(match);
  const score = scoreLine(match);
  if (score) return match.winner ? `${names[match.sides[0]]} ${score} ${names[match.sides[1]]}` : `Level at ${score} after the last round`;
  return match.winner && match.result ? whyWon(match.result, names) : 'Still a draw after the replays';
}

/**
 * One side's split, as the reveal shows it.
 * @param {Record<string, number>} votes votes per hand
 * @returns {string}
 */
export function splitText(votes) {
  const hands = Object.keys(votes);
  return hands.some((hand) => votes[hand] > 0) ? hands.map((hand) => `${hand} ${votes[hand]}`).join(' · ') : 'No votes';
}

/**
 * The fist pump of the lock: PUMPS beats that fill the lock. It is worked out from the stage, the server
 * clock and the grace time the round started with, never from a vote, so it is the same whatever was voted.
 * @param {{phase: string, endsAt: number | null, graceMs: number}} match
 * @param {number} now the server's time
 * @returns {{beatMs: number, delayMs: number} | null} delayMs is zero or less: how far into the pump a page starts
 */
export function pump(match, now) {
  const lockMs = match.graceMs;
  if (match.phase !== 'lock' || match.endsAt === null || lockMs === 0) return null;
  return { beatMs: lockMs / PUMPS, delayMs: Math.min(0, match.endsAt - lockMs - now) };
}

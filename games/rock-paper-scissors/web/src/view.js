// What the pages work out from the public state. No React here, so `npm test` can run it with nothing installed.

/** How many times the fists pump during the lock. The same every round. */
export const PUMPS = 3;
const WINS = { rock: 'Rock crushes scissors', paper: 'Paper covers rock', scissors: 'Scissors cut paper' };
const SIDES = ['twitch', 'youtube'];
const REVEALED = ['reveal', 'finished'];

/**
 * @param {number} ms time left
 * @returns {string} minutes and seconds, rounded up, never below zero
 */
export function clock(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * The hand to draw for a side. Before the reveal it is the fist for both sides, always: the page does not
 * look at a result until the server says the reveal is on.
 * @param {{phase: string, result: {hands: Record<string, string | null>} | null}} match
 * @param {string} side
 * @returns {'rock' | 'paper' | 'scissors' | null} null: the side did not vote
 */
export function shownHand(match, side) {
  if (!REVEALED.includes(match.phase) || !match.result) return 'rock';
  return /** @type {'rock' | 'paper' | 'scissors' | null} */ (match.result.hands[side]);
}

/**
 * @param {{hands: Record<string, string | null>, outcome: string}} result
 * @param {Record<string, string>} names the side names
 * @returns {{headline: string, detail: string}}
 */
export function verdict({ hands, outcome }, names) {
  if (outcome === 'void') return { headline: 'Nobody voted', detail: 'The round does not count' };
  if (outcome === 'draw') return { headline: 'Draw', detail: `Both threw ${hands[SIDES[0]]}` };
  const point = `${names[outcome]} takes the point`;
  const silent = SIDES.find((side) => hands[side] === null);
  if (silent) return { headline: point, detail: `${names[silent]} did not vote` };
  return { headline: WINS[/** @type {keyof typeof WINS} */ (hands[outcome])], detail: point };
}

/**
 * The fist pump of the lock: PUMPS beats that fill the grace time. It is worked out from the stage, the
 * server clock and a setting, never from a vote, so it is the same whatever was voted.
 * @param {{phase: string, endsAt: number | null, settings: {graceSeconds: number}}} match
 * @param {number} now the server's time
 * @returns {{beatMs: number, delayMs: number} | null} delayMs is zero or less: how far into the pump a page starts
 */
export function pump(match, now) {
  const lockMs = match.settings.graceSeconds * 1000;
  if (match.phase !== 'lock' || match.endsAt === null || lockMs === 0) return null;
  return { beatMs: lockMs / PUMPS, delayMs: Math.min(0, match.endsAt - lockMs - now) };
}

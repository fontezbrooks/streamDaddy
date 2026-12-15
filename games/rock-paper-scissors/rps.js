import { randomInt } from 'node:crypto';
import { createRng } from '../../shared/rng.js';
import { sanitizeName, isChatMessage, settingsChecker, whole, refuse, OK, MAX_TEXT_LENGTH, MAX_ID_LENGTH } from '../../shared/rules.js';

/** A side is a chat platform. The first is the purple hand, the second the red one. */
export const SIDES = Object.freeze(['twitch', 'youtube']);
const HANDS = Object.freeze(['rock', 'paper', 'scissors']);
const BEATS = Object.freeze({ rock: 'scissors', paper: 'rock', scissors: 'paper' });
/** How long the hands and the result stay up. */
export const REVEAL_MS = 8_000;
/** The clock of a round replayed after a draw. */
export const REPLAY_VOTE_MS = 10_000;
const MAX_REPLAYS = 2;
const MAX_VOID_ROUNDS = 2;
/** With auto on, how long the winner stays up before joining reopens. */
export const WINNER_PAUSE_MS = 10_000;
/** Join countdowns in a row that may end with a side empty before joining closes by itself. */
export const MAX_EMPTY_COUNTDOWNS = 5;
const NEWEST_NAMES = 5;
const JOIN_COMMAND = /^!join(\s|$)/i;
// Not bare 1, 2, 3: chats type numbers for other reasons.
const VOTE_COMMAND = /^!(rock|paper|scissors|r|p|s)(\s|$)/i;

/** @typedef {{joinSeconds: number, voteSeconds: number, graceSeconds: number, auto: boolean}} Settings */
export const DEFAULT_SETTINGS = Object.freeze({ joinSeconds: 30, voteSeconds: 20, graceSeconds: 8, auto: false });

const SETTING_ERRORS = {
  joinSeconds: (value) => (whole(value, 5, 600) ? null : 'The join countdown must be a whole number of seconds from 5 to 600.'),
  voteSeconds: (value) => (whole(value, 10, 60) ? null : 'The vote time must be a whole number of seconds from 10 to 60.'),
  graceSeconds: (value) => (whole(value, 0, 30) ? null : 'The grace time must be a whole number of seconds from 0 to 30.'),
  auto: (value) => (typeof value === 'boolean' ? null : 'Auto rematch must be on or off.'),
};

/** @type {(input: unknown) => {ok: true, settings: Partial<Settings>} | {ok: false, error: string}} */
export const checkSettings = settingsChecker(SETTING_ERRORS);

const perSide = (value) => Object.fromEntries(SIDES.map((side) => [side, value(side)]));
const CLEARED = Object.freeze({
  joined: perSide(() => 0), newest: perSide(() => []), voters: perSide(() => 0), replay: 0, graceMs: 0, result: null, winner: null, endsAt: null,
});

/**
 * The split: how many votes each hand has on each side.
 * @param {Iterable<{side: string, hand: string}>} votes
 */
function tally(votes) {
  const split = perSide(() => ({ rock: 0, paper: 0, scissors: 0 }));
  for (const { side, hand } of votes) split[side][hand] += 1;
  return split;
}

/**
 * Each side throws its most voted hand; a tie inside a side is a random pick among the tied hands.
 * @param {Iterable<{side: string, hand: string}>} votes
 * @param {() => number} rng
 */
function decide(votes, rng) {
  const split = tally(votes);
  const leaders = perSide((side) => {
    const most = Math.max(...Object.values(split[side]));
    return most === 0 ? [] : HANDS.filter((hand) => split[side][hand] === most);
  });
  const hands = perSide((side) => (leaders[side].length > 1 ? leaders[side][Math.floor(rng() * leaders[side].length)] : leaders[side][0] ?? null));
  const [first, second] = SIDES;
  const [a, b] = [hands[first], hands[second]];
  // A side nobody voted on gives the point to the other side.
  const outcome = !a && !b ? 'void' : !b ? first : !a ? second : a === b ? 'draw' : BEATS[a] === b ? first : second;
  return { hands, split, tied: perSide((side) => leaders[side].length > 1), outcome };
}

/**
 * Rock paper scissors, one chat against the other. Holds no timers; the caller passes the time in.
 *
 * Votes are private until the reveal. `state` is what every page is sent, so it never holds a vote,
 * a count per hand or a hand before the reveal: only how many people voted on each side. The votes
 * live in this closure and reach `state` in one step, as `result`, when the lock ends.
 * @param {Partial<Settings> & {seed?: number}} [options] A fixed seed makes every tie-break repeatable (tests).
 */
export function createRps({ seed, ...overrides } = {}) {
  const given = Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== undefined));
  const checked = checkSettings(given);
  if (!checked.ok) throw new Error(checked.error);
  const rng = createRng(seed ?? randomInt(2 ** 32));
  let state = Object.freeze({ phase: 'idle', ...CLEARED, settings: Object.freeze({ ...DEFAULT_SETTINGS, ...checked.settings }), notice: null });
  /** Everyone who joined or voted this match. */
  let members = new Set();
  /** @type {Map<string, {side: string, hand: string}>} this round's votes, one per person */
  let votes = new Map();
  let emptyCountdowns = 0;
  let voidRounds = 0;
  const listeners = new Set();

  const update = (patch) => {
    state = Object.freeze({ ...state, ...patch });
    for (const listener of listeners) listener(state);
  };
  const bothSidesIn = () => SIDES.every((side) => state.joined[side] > 0);
  const joinDeadline = (now) => now + state.settings.joinSeconds * 1000;
  const oneMore = (counts, side) => ({ ...counts, [side]: counts[side] + 1 });
  const joining = (side, name) => ({
    joined: oneMore(state.joined, side),
    newest: { ...state.newest, [side]: [...state.newest[side], sanitizeName(name)].slice(-NEWEST_NAMES) },
  });

  const open = (now) => {
    members = new Set();
    votes = new Map();
    emptyCountdowns = 0;
    voidRounds = 0;
    update({ phase: 'joining', ...CLEARED, notice: null, endsAt: joinDeadline(now) });
    return OK;
  };

  const startVote = (now, voteMs, replay) => {
    votes = new Map();
    emptyCountdowns = 0;
    // graceMs is how long this round's lock will last: the setting as it is now. The pages time the fist pump by it.
    update({ phase: 'vote', voters: CLEARED.voters, result: null, replay, graceMs: state.settings.graceSeconds * 1000, endsAt: now + voteMs });
    return OK;
  };

  // The one way a match is stopped: End match, and the game giving up by itself.
  const close = (notice = null) => {
    members = new Set();
    votes = new Map();
    const settings = state.settings.auto ? Object.freeze({ ...state.settings, auto: false }) : state.settings;
    update({ phase: 'idle', ...CLEARED, settings, notice });
    return OK;
  };

  const afterReveal = (now) => {
    const { outcome } = state.result;
    voidRounds = outcome === 'void' ? voidRounds + 1 : 0;
    if (outcome === 'void') {
      if (voidRounds < MAX_VOID_ROUNDS) return startVote(now, state.settings.voteSeconds * 1000, state.replay);
      return close(`The match ended and auto is off, because nobody voted in ${MAX_VOID_ROUNDS} rounds in a row.`);
    }
    if (outcome === 'draw' && state.replay < MAX_REPLAYS) return startVote(now, REPLAY_VOTE_MS, state.replay + 1);
    // A draw that is still a draw after the replays gives nobody the point.
    return update({ phase: 'finished', winner: outcome === 'draw' ? null : outcome, endsAt: state.settings.auto ? now + WINNER_PAUSE_MS : null });
  };

  return {
    get state() { return state; },

    /** @param {(state: object) => void} listener */
    onChange(listener) { listeners.add(listener); },

    /**
     * Open joining and start the join countdown. Also the rematch.
     * @param {number} [now] epoch milliseconds
     */
    openJoining(now = Date.now()) {
      if (state.phase === 'joining') return OK;
      if (state.phase !== 'idle' && state.phase !== 'finished') return refuse('A match is on. End it first.');
      return open(now);
    },

    /**
     * `!join` while joining; a hand during the vote and the lock.
     * @param {unknown} message a chat message. The simulator's also carry `side`.
     * @returns {boolean} true when the message joined someone or was counted as a vote
     */
    handleChat(message) {
      if (!isChatMessage(message)) return false;
      // The side is the platform. Only fake chatters say which side they are on.
      const side = message.platform === 'sim' ? message.side : message.platform;
      if (!SIDES.includes(side)) return false;
      const text = message.text.slice(0, MAX_TEXT_LENGTH).trim();
      const id = `${message.platform}:${side}:${message.userId}`.slice(0, MAX_ID_LENGTH);

      if (state.phase === 'joining') {
        if (!JOIN_COMMAND.test(text) || members.has(id)) return false;
        members.add(id);
        update(joining(side, message.displayName));
        return true;
      }
      if (state.phase !== 'vote' && state.phase !== 'lock') return false;
      const typed = VOTE_COMMAND.exec(text);
      if (!typed) return false;
      const hand = HANDS.find((name) => name[0] === typed[1][0].toLowerCase());
      const firstVote = !votes.has(id);
      votes.set(id, { side, hand });
      // A changed vote changes nothing anyone may see, so it tells the pages nothing.
      if (!firstVote) return true;
      const newcomer = members.has(id) ? {} : joining(side, message.displayName);
      members.add(id);
      update({ voters: oneMore(state.voters, side), ...newcomer });
      return true;
    },

    /**
     * Open the vote before the countdown ends.
     * @param {number} now epoch milliseconds
     */
    startRound(now) {
      if (state.phase !== 'joining') return refuse('Open the match first.');
      if (!bothSidesIn()) return refuse('Need at least one player on each side.');
      return startVote(now, state.settings.voteSeconds * 1000, 0);
    },

    /**
     * This round's split so far. It is private until the reveal: it must never be put in `state` or sent
     * to a page shown on stream. The server gives it only to a request that carries the control token.
     */
    split() { return tally(votes.values()); },

    /** Stops the match and clears it, with no winner. Also switches auto off: the streamer said stop. */
    endRound() { return close(); },

    /**
     * Auto applies at once; the countdown, vote and grace times from the next one.
     * @param {unknown} patch some or all of the settings
     * @param {number} [now] epoch milliseconds
     */
    setSettings(patch, now = Date.now()) {
      const result = checkSettings(patch);
      if (!result.ok) return result;
      const settings = Object.freeze({ ...state.settings, ...result.settings });
      const rematch = state.phase === 'finished' ? { endsAt: settings.auto ? state.endsAt ?? now + WINNER_PAUSE_MS : null } : {};
      update({ settings, ...rematch });
      return OK;
    },

    /**
     * Move the match on when the current stage's time is up.
     * @param {number} now epoch milliseconds
     */
    tick(now) {
      if (state.endsAt === null || now < state.endsAt) return;
      if (state.phase === 'joining') {
        if (bothSidesIn()) return void startVote(now, state.settings.voteSeconds * 1000, 0);
        // A side is empty: count down again, but not for ever.
        emptyCountdowns += 1;
        if (emptyCountdowns < MAX_EMPTY_COUNTDOWNS) return update({ endsAt: joinDeadline(now) });
        return void close(`Joining closed and auto is off, because ${MAX_EMPTY_COUNTDOWNS} countdowns in a row ended without a player on each side.`);
      }
      // The on-screen clock is over. Viewers see it late, so votes still count for the grace time.
      if (state.phase === 'vote') return update({ phase: 'lock', endsAt: state.endsAt + state.graceMs });
      if (state.phase === 'lock') return update({ phase: 'reveal', result: decide(votes.values(), rng), endsAt: now + REVEAL_MS });
      if (state.phase === 'reveal') return void afterReveal(now);
      if (state.phase === 'finished') open(now);
    },
  };
}

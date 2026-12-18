import { randomInt } from 'node:crypto';
import { createRng } from '../../shared/rng.ts';
import { sanitizeName, isChatMessage, settingsChecker, whole, refuse, OK, MAX_TEXT_LENGTH, MAX_ID_LENGTH } from '../../shared/rules.ts';

/** The chats that can be a side. The first is the purple hand, the second the red one. */
export const SIDES = Object.freeze(['twitch', 'youtube']);
/** The side that is not a chat: with only one chat in the match, it plays the streamer. */
export const STREAMER = 'streamer';
const HANDS = Object.freeze(['rock', 'paper', 'scissors']);
const BEATS = Object.freeze({ rock: 'scissors', paper: 'rock', scissors: 'paper' });
/** How long the hands and the result stay up. */
export const REVEAL_MS = 8_000;
/** The clock of a round replayed after a draw. */
export const REPLAY_VOTE_MS = 10_000;
/** How many times a draw is replayed. */
export const MAX_REPLAYS = 2;
const MAX_VOID_ROUNDS = 2;
/** With auto on, how long the winner stays up before joining reopens. */
export const WINNER_PAUSE_MS = 10_000;
/** Join countdowns in a row that may end with a side empty before joining closes by itself. */
export const MAX_EMPTY_COUNTDOWNS = 5;
const NEWEST_NAMES = 5;
const JOIN_COMMAND = /^!join(\s|$)/i;
// Not bare 1, 2, 3: chats type numbers for other reasons.
const VOTE_COMMAND = /^!(rock|paper|scissors|r|p|s)(\s|$)/i;

/** @typedef {{joinSeconds: number, voteSeconds: number, graceSeconds: number, pointsToWin: number, auto: boolean}} Settings */
export const DEFAULT_SETTINGS = Object.freeze({ joinSeconds: 30, voteSeconds: 20, graceSeconds: 8, pointsToWin: 1, auto: false });

/**
 * The most rounds a match has: 1, 3 (best of three) or 5. A round that stays a draw uses one up, so a match always ends.
 * @param {number} pointsToWin
 */
export const maxRounds = (pointsToWin) => 2 * pointsToWin - 1;

const SETTING_ERRORS = {
  joinSeconds: (value) => (whole(value, 5, 600) ? null : 'The join countdown must be a whole number of seconds from 5 to 600.'),
  voteSeconds: (value) => (whole(value, 10, 60) ? null : 'The vote time must be a whole number of seconds from 10 to 60.'),
  graceSeconds: (value) => (whole(value, 0, 30) ? null : 'The grace time must be a whole number of seconds from 0 to 30.'),
  pointsToWin: (value) => (whole(value, 1, 3) ? null : 'The points to win must be a whole number from 1 to 3.'),
  auto: (value) => (typeof value === 'boolean' ? null : 'Auto rematch must be on or off.'),
};

/** @type {(input: unknown) => {ok: true, settings: Partial<Settings>} | {ok: false, error: string}} */
export const checkSettings = settingsChecker(SETTING_ERRORS);

const CHAT_NAMES = { twitch: 'Twitch chat', youtube: 'YouTube chat' };
/** "Twitch chat is", "Twitch chat and YouTube chat are". */
const theseAre = (chats) => `${chats.map((chat) => CHAT_NAMES[chat]).join(' and ')} ${chats.length > 1 ? 'are' : 'is'}`;

const each = (sides, value) => Object.fromEntries(sides.map((side) => [side, value(side)]));
const isChat = (side) => side !== STREAMER;
/** A match with nothing in it yet, between these two sides. */
const cleared = (sides) => ({
  sides, joined: each(sides, () => 0), newest: each(sides, () => []), voters: each(sides, () => 0), replay: 0, graceMs: 0, result: null, winner: null, endsAt: null,
  score: each(sides, () => 0), round: 0,
});

/**
 * The split: how many votes each hand has in each chat. The streamer's pick is not a vote and is never in it.
 * @param {readonly string[]} sides
 * @param {Iterable<{side: string, hand: string}>} votes
 */
function tally(sides, votes) {
  const split = each(sides.filter(isChat), () => ({ rock: 0, paper: 0, scissors: 0 }));
  for (const { side, hand } of votes) split[side][hand] += 1;
  return split;
}

/**
 * Each chat throws its most voted hand; a tie inside a chat is a random pick among the tied hands.
 * The streamer throws the pick. With no pick the house picks at random, unless the chat did not vote either:
 * then nobody voted at all and the round is void.
 * The clutch pick is one random voter who chose the hand that took the point. The streamer's side has no voters,
 * so it has none.
 * @param {readonly string[]} sides
 * @param {{side: string, hand: string, name: string}[]} votes
 * @param {string | null} pick the streamer's pick
 * @param {() => number} rng
 */
function decide(sides, votes, pick, rng) {
  const split = tally(sides, votes);
  const random = (items) => items[Math.floor(rng() * items.length)];
  const leaders = each(sides.filter(isChat), (side) => {
    const most = Math.max(...Object.values(split[side]));
    return most === 0 ? [] : HANDS.filter((hand) => split[side][hand] === most);
  });
  const thrown = each(sides.filter(isChat), (side) => (leaders[side].length > 1 ? random(leaders[side]) : leaders[side][0] ?? null));
  const house = sides.includes(STREAMER) && !pick && Object.values(thrown).some(Boolean);
  const hands = each(sides, (side) => (isChat(side) ? thrown[side] : house ? random(HANDS) : pick));
  const [first, second] = sides;
  const [a, b] = [hands[first], hands[second]];
  // A side nobody voted on gives the point to the other side.
  const outcome = !a && !b ? 'void' : !b ? first : !a ? second : a === b ? 'draw' : BEATS[a] === b ? first : second;
  const heroes = votes.filter(({ side, hand }) => side === outcome && hand === hands[side]);
  const clutch = heroes.length ? { side: outcome, name: random(heroes).name } : null;
  return { hands, split, tied: each(sides, (side) => (leaders[side]?.length ?? 0) > 1), outcome, house, clutch };
}

/**
 * Rock paper scissors, one chat against the other, or one chat against the streamer. Holds no timers;
 * the caller passes the time in.
 *
 * Votes are private until the reveal. `state` is what every page is sent, so it never holds a vote,
 * a count per hand or a hand before the reveal: only how many people voted in each chat. The votes
 * and the streamer's pick live in this closure and reach `state` in one step, as `result`, when the
 * lock ends. The score and the clutch pick's name come with it. `state` does not even say whether the streamer has picked.
 * @param {Partial<Settings> & {seed?: number}} [options] A fixed seed makes every tie-break repeatable (tests).
 */
export function createRps({ seed, ...overrides } = {}) {
  const given = Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== undefined));
  const checked = checkSettings(given);
  if (!checked.ok) throw new Error(checked.error);
  const rng = createRng(seed ?? randomInt(2 ** 32));
  let state = Object.freeze({ phase: 'idle', ...cleared(SIDES), settings: Object.freeze({ ...DEFAULT_SETTINGS, ...checked.settings }), target: checked.settings.pointsToWin ?? DEFAULT_SETTINGS.pointsToWin, streak: null, lastWinner: null, notice: null });
  /** Everyone who joined or voted this match. */
  let members = new Set();
  /** @type {Map<string, {side: string, hand: string, name: string}>} this round's votes, one per person */
  let votes = new Map();
  /** @type {string | null} the streamer's pick this round. Private like a vote. */
  let pick = null;
  let emptyCountdowns = 0;
  let voidRounds = 0;
  /** When this round's vote opened. A vote sent before it belongs to joining or to an earlier round. */
  let voteOpenedAt = 0;
  /** This round is already the one replay a round gets when a chat dropped with no votes in. */
  let isDropReplay = false;
  /** The sides of the match the streak in `state` was last added to. */
  let streakOpponents = '';
  const listeners = new Set();

  const update = (patch) => {
    state = Object.freeze({ ...state, ...patch });
    for (const listener of listeners) listener(state);
  };
  const bothSidesIn = () => state.sides.filter(isChat).every((side) => state.joined[side] > 0);
  const joinDeadline = (now) => now + state.settings.joinSeconds * 1000;
  const oneMore = (counts, side) => ({ ...counts, [side]: counts[side] + 1 });
  const joining = (side, name) => ({
    joined: oneMore(state.joined, side),
    newest: { ...state.newest, [side]: [...state.newest[side], sanitizeName(name)].slice(-NEWEST_NAMES) },
  });

  const forget = () => {
    members = new Set();
    votes = new Map();
    pick = null;
  };

  // The kind of match and the points to win are fixed here, for the whole match.
  const open = (now, sides) => {
    forget();
    emptyCountdowns = 0;
    voidRounds = 0;
    isDropReplay = false;
    update({ phase: 'joining', ...cleared(sides), target: state.settings.pointsToWin, notice: null, endsAt: joinDeadline(now) });
    return OK;
  };

  // `next` is what is different about this vote: a new round, a replay after a draw, or a notice. The score stays.
  const startVote = (now, voteMs = state.settings.voteSeconds * 1000, next = {}) => {
    votes = new Map();
    pick = null;
    emptyCountdowns = 0;
    voteOpenedAt = now;
    // graceMs is how long this round's lock will last: the setting as it is now. The pages time the fist pump by it.
    update({ phase: 'vote', voters: each(state.sides, () => 0), result: null, graceMs: state.settings.graceSeconds * 1000, endsAt: now + voteMs, notice: null, ...next });
    return OK;
  };

  // The one way a match is stopped: End match, and the game giving up by itself.
  const close = (notice = null) => {
    forget();
    const settings = state.settings.auto ? Object.freeze({ ...state.settings, auto: false }) : state.settings;
    update({ phase: 'idle', ...cleared(SIDES), settings, notice });
    return OK;
  };

  // The lock is over. A chat that dropped with votes in keeps them, and the round is played. One that dropped
  // with none has not lost: the round is replayed once, and if that chat is still down then, the match ends.
  // Nothing is revealed of a round that is not played.
  const endLock = (now, dropped) => {
    const silent = dropped.filter((side) => state.sides.includes(side) && state.voters[side] === 0);
    if (!silent.length) {
      isDropReplay = false;
      const result = decide(state.sides, [...votes.values()], pick, rng);
      const score = state.sides.includes(result.outcome) ? oneMore(state.score, result.outcome) : state.score;
      return update({ phase: 'reveal', result, score, endsAt: now + REVEAL_MS, notice: null });
    }
    if (isDropReplay) return void close(`The match ended with no winner, because ${theseAre(silent)} still disconnected.`);
    isDropReplay = true;
    startVote(now, undefined, { notice: `${theseAre(silent)} disconnected and had no votes in. The round is played again.` });
  };

  const afterReveal = (now) => {
    const { outcome } = state.result;
    voidRounds = outcome === 'void' ? voidRounds + 1 : 0;
    if (outcome === 'void') {
      if (voidRounds < MAX_VOID_ROUNDS) return startVote(now);
      return close(`The match ended and auto is off, because nobody voted in ${MAX_VOID_ROUNDS} rounds in a row.`);
    }
    if (outcome === 'draw' && state.replay < MAX_REPLAYS) return startVote(now, REPLAY_VOTE_MS, { replay: state.replay + 1 });
    // The round is over. A draw that is still a draw after the replays gave nobody the point.
    // The match goes on while the side behind can still catch up in the rounds that are left.
    const [first, second] = state.sides;
    const lead = state.score[first] - state.score[second];
    const roundsLeft = maxRounds(state.target) - state.round;
    if (roundsLeft > 0 && Math.abs(lead) <= roundsLeft) return startVote(now, undefined, { round: state.round + 1, replay: 0 });
    return finish(now, lead > 0 ? first : lead < 0 ? second : null);
  };

  // A streak is against one opponent, so another kind of match starts it again. Level after the last round ends it.
  const finish = (now, winner) => {
    const opponents = state.sides.join();
    const isLonger = state.streak?.side === winner && streakOpponents === opponents;
    streakOpponents = opponents;
    const streak = winner && { side: winner, count: isLonger ? state.streak.count + 1 : 1 };
    // The last side that won a match. One that nobody won, or that was stopped, leaves it: Trapdoors' last winner stays then too.
    update({ phase: 'finished', winner, lastWinner: winner ?? state.lastWinner, streak, endsAt: state.settings.auto ? now + WINNER_PAUSE_MS : null });
  };

  return {
    get state() { return state; },

    /** @param {(state: object) => void} listener */
    onChange(listener) { listeners.add(listener); },

    /**
     * Open joining and start the join countdown. Also the rematch.
     * @param {number} [now] epoch milliseconds
     * @param {string} [lone] the one chat in the match: it plays the streamer. Left out, the two chats play each other.
     */
    openJoining(now = Date.now(), lone) {
      if (lone !== undefined && !SIDES.includes(lone)) return refuse(`The chat that plays the streamer must be one of: ${SIDES.join(', ')}.`);
      if (state.phase === 'joining') return OK;
      if (state.phase !== 'idle' && state.phase !== 'finished') return refuse('A match is on. End it first.');
      // The chat keeps its place and its colour; the streamer takes the other place.
      return open(now, lone === undefined ? SIDES : Object.freeze(SIDES.map((side) => (side === lone ? side : STREAMER))));
    },

    /**
     * `!join` while joining; a hand during the vote and the lock.
     * @param {unknown} message a chat message. The simulator's also carry `side`. A chat that can hand
     *   messages over late, like YouTube's, gives each message `sentAt`, the time it was sent: a vote counts by that time.
     * @param {number} [now] epoch milliseconds: when the message arrived
     * @returns {boolean} true when the message joined someone or was counted as a vote
     */
    handleChat(message, now) {
      if (!isChatMessage(message)) return false;
      // The side is the platform. Only fake chatters say which side they are on.
      const side = message.platform === 'sim' ? message.side : message.platform;
      // Only a chat in this match plays. Nobody reaches the streamer's side from a chat.
      if (!SIDES.includes(side) || !state.sides.includes(side)) return false;
      const text = message.text.slice(0, MAX_TEXT_LENGTH).trim();
      const id = `${message.platform}:${side}:${message.userId}`.slice(0, MAX_ID_LENGTH);

      if (state.phase === 'joining') {
        if (!JOIN_COMMAND.test(text) || members.has(id)) return false;
        members.add(id);
        update(joining(side, message.displayName));
        return true;
      }
      if (state.phase !== 'vote' && state.phase !== 'lock') return false;
      // A round has a start and an end, and a chat can hand a message over well
      // after it was sent: one typed while joining was open, or in a round that was thrown away and replayed,
      // or after the lock ended while the server waits for late messages.
      const sentAt = Number.isFinite(message.sentAt) ? message.sentAt : now;
      if (sentAt < voteOpenedAt || (state.phase === 'lock' && sentAt > state.endsAt)) return false;
      const typed = VOTE_COMMAND.exec(text);
      if (!typed) return false;
      const hand = HANDS.find((name) => name[0] === typed[1][0].toLowerCase());
      const firstVote = !votes.has(id);
      votes.set(id, { side, hand, name: sanitizeName(message.displayName) });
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
      if (!bothSidesIn()) return refuse(state.sides.includes(STREAMER) ? 'Need at least one player in the chat.' : 'Need at least one player on each side.');
      return startVote(now, undefined, { round: 1 });
    },

    /**
     * This round's split so far. It is private until the reveal: it must never be put in `state` or sent
     * to a page shown on stream. The server gives it only to a request that carries the control token.
     */
    split() { return tally(state.sides, votes.values()); },

    /**
     * The streamer's pick, in a match against the streamer: during the vote and the lock, and the last one counts.
     * It is private like a vote. It changes nothing in `state` and sends the pages no message, and the answer
     * does not say which hand.
     * @param {unknown} hand
     * @param {number} [now] epoch milliseconds
     */
    pick(hand, now) {
      if (!state.sides.includes(STREAMER)) return refuse('This match is between two chats, so there is nothing to pick.');
      if (state.phase !== 'vote' && state.phase !== 'lock') return refuse('You can pick while the vote is open.');
      // Like a vote: the lock has an end, even while the server waits for late messages.
      if (state.phase === 'lock' && now > state.endsAt) return refuse('The lock is over. The pick you had stands.');
      if (!HANDS.includes(hand)) return refuse(`The pick must be one of: ${HANDS.join(', ')}.`);
      pick = hand;
      return OK;
    },

    /** Whether the streamer has picked this round, and not which hand. For the dashboard only, like the split. */
    picked() { return pick !== null; },

    /** Stops the match and clears it, with no winner. Also switches auto off: the streamer said stop. */
    endRound() { return close(); },

    /**
     * Auto applies at once; the countdown, vote and grace times from the next one; the points to win from the next match.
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
     * @param {readonly string[]} [dropped] the chats that were connected in this match and are not now
     */
    tick(now, dropped = []) {
      if (state.endsAt === null || now < state.endsAt) return;
      if (state.phase === 'joining') {
        if (bothSidesIn()) return void startVote(now, undefined, { round: 1 });
        // A chat is empty: count down again, but not for ever.
        emptyCountdowns += 1;
        if (emptyCountdowns < MAX_EMPTY_COUNTDOWNS) return update({ endsAt: joinDeadline(now) });
        return void close(`Joining closed and auto is off, because ${MAX_EMPTY_COUNTDOWNS} countdowns in a row ended without a player ${state.sides.includes(STREAMER) ? 'in the chat' : 'on each side'}.`);
      }
      // The on-screen clock is over. Viewers see it late, so votes still count for the grace time.
      if (state.phase === 'vote') return update({ phase: 'lock', endsAt: state.endsAt + state.graceMs });
      if (state.phase === 'lock') return endLock(now, dropped);
      if (state.phase === 'reveal') return void afterReveal(now);
      // Auto rematch plays the same kind of match again.
      if (state.phase === 'finished') open(now, state.sides);
    },
  };
}

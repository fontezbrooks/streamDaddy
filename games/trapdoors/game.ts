import { randomInt } from 'node:crypto';
import { expected } from '../../shared/read.ts';
import { createRng, shuffle } from '../../shared/rng.ts';
import { sanitizeName, isChatMessage, settingsChecker, whole, refuse, OK, MAX_TEXT_LENGTH, MAX_ID_LENGTH, type SettingErrors } from '../../shared/rules.ts';
import type { Outcome } from '../../shared/types.ts';
import type { Player, RoundEvent, RoundPlan, Settings, TrapdoorsState } from './types.ts';

export { sanitizeName };

export const MIN_ROUND_MS = 60_000;
/** The default longest round. The dashboard's round length setting replaces it. */
export const MAX_ROUND_MS = 300_000;
/** With auto on, how long a winner stays up before joining reopens. */
export const WINNER_PAUSE_MS = 10_000;
export const DEFAULT_SETTINGS: Settings = Object.freeze({ joinSeconds: 60, roundSeconds: MAX_ROUND_MS / 1000, maxPlayers: 50, auto: false });
/** Join countdowns in a row that may end with too few players before joining closes by itself. */
export const MAX_EMPTY_COUNTDOWNS = 5;
const BASE_ROUND_MS = 30_000;
const PER_PLAYER_MS = 3_000;
const BEAT_MS = 3_500;
const MIN_PLAYERS = 2;
const JOIN_COMMAND = /^!join(\s|$)/i;

/**
 * Decide the whole "Trapdoors" round up front: a shuffled drop order, spread
 * over evenly spaced beats, with near-miss wobbles on the beats in between.
 * The last beat is always the drop that leaves one winner.
 * @param maxMs the longest the round may last; the winner is decided by then
 */
export function planRound(playerIds: readonly string[], rng: () => number, maxMs = MAX_ROUND_MS): RoundPlan {
  const count = playerIds.length;
  const durationMs = Math.min(maxMs, Math.max(MIN_ROUND_MS, BASE_ROUND_MS + PER_PLAYER_MS * count));
  const beatCount = Math.max(count + 1, Math.floor(durationMs / BEAT_MS));
  const order = shuffle(playerIds, rng);
  const winnerId = expected(order.at(-1), 'a player who wins');
  const drops = order.slice(0, -1);
  const lastBeat = beatCount - 1;
  const earlierBeats = Array.from({ length: lastBeat }, (_, i) => i);
  const dropBeats = new Set([...shuffle(earlierBeats, rng).slice(0, count - MIN_PLAYERS), lastBeat]);

  const events: RoundEvent[] = [];
  let alive = [...playerIds];
  let nextDrop = 0;
  for (let beat = 0; beat < beatCount; beat++) {
    const at = Math.round(((beat + 1) * durationMs) / beatCount);
    if (dropBeats.has(beat)) {
      const playerId = expected(drops[nextDrop++], 'a player to drop');
      alive = alive.filter((id) => id !== playerId);
      events.push({ at, type: 'drop', playerId });
    } else {
      events.push({ at, type: 'wobble', playerId: expected(alive[Math.floor(rng() * alive.length)], 'a player who is still in') });
    }
  }
  return { durationMs, winnerId, events };
}

const SETTING_ERRORS: SettingErrors<Settings> = {
  joinSeconds: (value) => (whole(value, 5, 600) ? null : 'The join countdown must be a whole number of seconds from 5 to 600.'),
  roundSeconds: (value) => (whole(value, 10, 3600) ? null : 'The round length must be a whole number of seconds from 10 to 3600.'),
  maxPlayers: (value) => (value === 0 || whole(value, MIN_PLAYERS, 1000) ? null : `The player limit must be 0 (no limit) or a whole number from ${MIN_PLAYERS} to 1000.`),
  auto: (value) => (typeof value === 'boolean' ? null : 'Auto rounds must be on or off.'),
};

/**
 * Settings come from the dashboard, a file and the environment: all untrusted.
 * It takes some or all of the settings.
 */
export const checkSettings = settingsChecker(SETTING_ERRORS);

/** The settings to start with. One that is undefined counts as left out. */
type GameOptions = { readonly [Name in keyof Settings]?: Settings[Name] | undefined } & {
  /** A fixed seed makes every round repeatable (tests). */
  readonly seed?: number | undefined;
};

/**
 * The game: a join countdown, one self-playing round, one winner. Holds no
 * timers; the caller passes the time in.
 */
export function createGame({ seed, ...overrides }: GameOptions = {}) {
  const given = Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== undefined));
  const checked = checkSettings(given);
  if (!checked.ok) throw new Error(checked.error);
  let state: TrapdoorsState = Object.freeze({
    phase: 'idle', players: [], settings: Object.freeze({ ...DEFAULT_SETTINGS, ...checked.settings }),
    joinEndsAt: null, reopenAt: null, round: null, winner: null, lastWinner: null, notice: null,
  });
  let plan: { readonly events: readonly RoundEvent[]; readonly cursor: number } | null = null;
  /** Countdowns that ended with too few players since the streamer opened the round or a round started. */
  let emptyCountdowns = 0;
  const listeners = new Set<(state: TrapdoorsState) => void>();

  const update = (patch: Partial<TrapdoorsState>): void => {
    state = Object.freeze({ ...state, ...patch });
    for (const listener of listeners) listener(state);
  };
  const isFull = (): boolean => state.settings.maxPlayers > 0 && state.players.length >= state.settings.maxPlayers;
  const joinDeadline = (now: number): number => now + state.settings.joinSeconds * 1000;

  const open = (now: number): Outcome => {
    plan = null;
    emptyCountdowns = 0;
    update({ phase: 'joining', players: [], round: null, winner: null, reopenAt: null, notice: null, joinEndsAt: joinDeadline(now) });
    return OK;
  };

  const start = (now: number): Outcome => {
    const roundSeed = seed ?? randomInt(2 ** 32);
    const { durationMs, events } = planRound(state.players.map((player) => player.id), createRng(roundSeed), state.settings.roundSeconds * 1000);
    plan = { events, cursor: 0 };
    emptyCountdowns = 0;
    update({ phase: 'running', joinEndsAt: null, round: { seed: roundSeed, startedAt: now, durationMs, feed: [] } });
    return OK;
  };

  // The one way a round or countdown is stopped: End round, and joining closing by itself.
  const close = (notice: string | null = null): Outcome => {
    plan = null;
    const settings = state.settings.auto ? Object.freeze({ ...state.settings, auto: false }) : state.settings;
    update({ phase: 'idle', players: [], round: null, winner: null, joinEndsAt: null, reopenAt: null, settings, notice });
    return OK;
  };

  return {
    get state(): TrapdoorsState { return state; },

    onChange(listener: (state: TrapdoorsState) => void): void { listeners.add(listener); },

    /**
     * Open joining and start the join countdown.
     * @param now epoch milliseconds
     */
    openJoining(now = Date.now()): Outcome {
      if (state.phase === 'running') return refuse('A round is running. End it first.');
      if (state.phase === 'joining') return OK;
      return open(now);
    },

    /**
     * @param now epoch milliseconds
     * @returns true when the message added a player
     */
    handleChat(message: unknown, now = Date.now()): boolean {
      if (state.phase !== 'joining' || !isChatMessage(message)) return false;
      if (!JOIN_COMMAND.test(message.text.slice(0, MAX_TEXT_LENGTH).trim())) return false;
      if (isFull()) return false;
      const id = `${message.platform}:${message.userId}`.slice(0, MAX_ID_LENGTH);
      if (state.players.some((player) => player.id === id)) return false;
      const player: Player = { id, platform: message.platform, name: sanitizeName(message.displayName), out: false };
      update({ players: [...state.players, player] });
      if (isFull()) start(now); // the limit is a maximum: a full round does not wait for the countdown
      return true;
    },

    /**
     * Start before the countdown ends.
     * @param now epoch milliseconds
     */
    startRound(now: number): Outcome {
      if (state.phase !== 'joining') return refuse('Open the round first.');
      if (state.players.length < MIN_PLAYERS) return refuse(`Need at least ${MIN_PLAYERS} players.`);
      return start(now);
    },

    /** Stops the countdown or the round and clears the board, with no winner. Also switches auto off: the streamer said stop. */
    endRound(): Outcome { return close(); },

    /**
     * Auto and the player limit apply at once; the countdown and round length from the next one.
     * @param patch some or all of the settings
     * @param now epoch milliseconds
     */
    setSettings(patch: unknown, now = Date.now()): Outcome {
      const result = checkSettings(patch);
      if (!result.ok) return result;
      const settings = Object.freeze({ ...state.settings, ...result.settings });
      const waiting = state.phase === 'finished' && settings.auto;
      update({ settings, reopenAt: waiting ? state.reopenAt ?? now + WINNER_PAUSE_MS : null });
      if (state.phase === 'joining' && isFull() && state.players.length >= MIN_PLAYERS) start(now);
      return OK;
    },

    /**
     * Move the game on: end the join countdown, apply every planned event that is due, reopen after a winner.
     * @param now epoch milliseconds
     */
    tick(now: number): void {
      if (state.phase === 'joining') {
        if (state.joinEndsAt !== null && now < state.joinEndsAt) return;
        if (state.players.length >= MIN_PLAYERS) return void start(now);
        // Too few players: count down again, but not for ever. Open joining keeps costing YouTube quota.
        emptyCountdowns += 1;
        if (emptyCountdowns < MAX_EMPTY_COUNTDOWNS) return update({ joinEndsAt: joinDeadline(now) });
        return void close(`Joining closed and auto rounds are off, because ${MAX_EMPTY_COUNTDOWNS} countdowns in a row ended with fewer than ${MIN_PLAYERS} players.`);
      }
      if (state.phase === 'finished') {
        if (state.reopenAt !== null && now >= state.reopenAt) open(now);
        return;
      }
      if (state.phase !== 'running' || !plan || !state.round) return;
      const elapsed = now - state.round.startedAt;
      const { events, cursor } = plan;
      const end = events.findIndex((event, index) => index >= cursor && event.at > elapsed);
      const due = events.slice(cursor, end === -1 ? undefined : end);
      if (!due.length) return;
      plan = { events, cursor: cursor + due.length };

      const dropped = new Set(due.filter((event) => event.type === 'drop').map((event) => event.playerId));
      const players = state.players.map((player) => (dropped.has(player.id) ? { ...player, out: true } : player));
      const nameOf = (id: string): string => expected(players.find((player) => player.id === id), 'the player of an event').name;
      const feed = [...state.round.feed, ...due.map(({ type, playerId }) => ({ type, playerId, name: nameOf(playerId) }))];
      const round = { ...state.round, feed };

      if (plan.cursor < plan.events.length) return update({ players, round });
      const { id, name, platform } = expected(players.find((player) => !player.out), 'a winner');
      const winner = { id, name, platform };
      plan = null;
      update({ phase: 'finished', players, round, winner, lastWinner: winner, reopenAt: state.settings.auto ? now + WINNER_PAUSE_MS : null });
    },
  };
}

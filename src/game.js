import { randomInt } from 'node:crypto';
import { createRng, shuffle } from './rng.js';

export const MIN_ROUND_MS = 60_000;
export const MAX_ROUND_MS = 180_000;
const BASE_ROUND_MS = 30_000;
const PER_PLAYER_MS = 3_000;
const BEAT_MS = 3_500;
const MIN_PLAYERS = 2;
const DEFAULT_MAX_PLAYERS = 50;
const MAX_NAME_LENGTH = 24;
const MAX_TEXT_LENGTH = 200;
const MAX_ID_LENGTH = 80;
const JOIN_COMMAND = /^!join(\s|$)/i;
const INVISIBLE_CHARS = /[\p{Cc}\p{Cf}]/gu;

/**
 * @typedef {{platform: string, userId: string, displayName: string, text: string}} ChatMessage
 * @typedef {{at: number, type: 'drop' | 'wobble', playerId: string}} RoundEvent
 */

/**
 * Chat names are untrusted: strip control/format characters, trim, limit length.
 * @param {unknown} raw
 * @returns {string}
 */
export function sanitizeName(raw) {
  const clean = String(raw ?? '').replace(INVISIBLE_CHARS, '').trim();
  return [...clean].slice(0, MAX_NAME_LENGTH).join('').trim() || 'anon';
}

/**
 * Decide the whole "Trapdoors" round up front: a shuffled drop order, spread
 * over evenly spaced beats, with near-miss wobbles on the beats in between.
 * The last beat is always the drop that leaves one winner.
 * @param {readonly string[]} playerIds
 * @param {() => number} rng
 * @returns {{durationMs: number, winnerId: string, events: RoundEvent[]}}
 */
export function planRound(playerIds, rng) {
  const count = playerIds.length;
  const durationMs = Math.min(MAX_ROUND_MS, Math.max(MIN_ROUND_MS, BASE_ROUND_MS + PER_PLAYER_MS * count));
  const beatCount = Math.max(count + 1, Math.floor(durationMs / BEAT_MS));
  const order = shuffle(playerIds, rng);
  const winnerId = order.at(-1);
  const drops = order.slice(0, -1);
  const lastBeat = beatCount - 1;
  const earlierBeats = Array.from({ length: lastBeat }, (_, i) => i);
  const dropBeats = new Set([...shuffle(earlierBeats, rng).slice(0, count - MIN_PLAYERS), lastBeat]);

  const events = [];
  let alive = [...playerIds];
  let nextDrop = 0;
  for (let beat = 0; beat < beatCount; beat++) {
    const at = Math.round(((beat + 1) * durationMs) / beatCount);
    if (dropBeats.has(beat)) {
      const playerId = drops[nextDrop++];
      alive = alive.filter((id) => id !== playerId);
      events.push({ at, type: 'drop', playerId });
    } else {
      events.push({ at, type: 'wobble', playerId: alive[Math.floor(rng() * alive.length)] });
    }
  }
  return { durationMs, winnerId, events };
}

/**
 * @param {unknown} message
 * @returns {message is ChatMessage}
 */
function isChatMessage(message) {
  if (!message || typeof message !== 'object') return false;
  const { platform, userId, text } = /** @type {Record<string, unknown>} */ (message);
  return typeof platform === 'string' && platform !== '' && typeof userId === 'string' && userId !== '' && typeof text === 'string';
}

const refuse = (error) => ({ ok: false, error });
const OK = Object.freeze({ ok: true });

/**
 * The game: join window, one self-playing round, one winner. Holds no timers;
 * the caller passes the time to startRound() and tick().
 * @param {{maxPlayers?: number, seed?: number}} [options] A fixed seed makes every round repeatable (tests).
 */
export function createGame({ maxPlayers = DEFAULT_MAX_PLAYERS, seed } = {}) {
  let state = Object.freeze({ phase: 'idle', players: [], maxPlayers, round: null, winner: null, lastWinner: null });
  /** @type {{events: RoundEvent[], cursor: number} | null} */
  let plan = null;
  const listeners = new Set();

  const update = (patch) => {
    state = Object.freeze({ ...state, ...patch });
    for (const listener of listeners) listener(state);
  };

  return {
    get state() { return state; },

    /** @param {(state: object) => void} listener */
    onChange(listener) { listeners.add(listener); },

    openJoining() {
      if (state.phase === 'running') return refuse('A round is running. End it first.');
      if (state.phase === 'joining') return OK;
      plan = null;
      update({ phase: 'joining', players: [], round: null, winner: null });
      return OK;
    },

    /**
     * @param {unknown} message
     * @returns {boolean} true when the message added a player
     */
    handleChat(message) {
      if (state.phase !== 'joining' || !isChatMessage(message)) return false;
      if (!JOIN_COMMAND.test(message.text.slice(0, MAX_TEXT_LENGTH).trim())) return false;
      if (state.players.length >= state.maxPlayers) return false;
      const id = `${message.platform}:${message.userId}`.slice(0, MAX_ID_LENGTH);
      if (state.players.some((player) => player.id === id)) return false;
      const player = { id, platform: message.platform, name: sanitizeName(message.displayName), out: false };
      update({ players: [...state.players, player] });
      return true;
    },

    /** @param {number} now epoch milliseconds */
    startRound(now) {
      if (state.phase !== 'joining') return refuse('Open joining first.');
      if (state.players.length < MIN_PLAYERS) return refuse(`Need at least ${MIN_PLAYERS} players.`);
      const roundSeed = seed ?? randomInt(2 ** 32);
      const { durationMs, events } = planRound(state.players.map((player) => player.id), createRng(roundSeed));
      plan = { events, cursor: 0 };
      update({ phase: 'running', round: { seed: roundSeed, startedAt: now, durationMs, feed: [] } });
      return OK;
    },

    /** Stops whatever is happening and clears the board. A stopped round has no winner. */
    endRound() {
      plan = null;
      update({ phase: 'idle', players: [], round: null, winner: null });
      return OK;
    },

    /**
     * Apply every planned event that is due.
     * @param {number} now epoch milliseconds
     */
    tick(now) {
      if (state.phase !== 'running' || !plan) return;
      const elapsed = now - state.round.startedAt;
      const end = plan.events.findIndex((event, index) => index >= plan.cursor && event.at > elapsed);
      const due = plan.events.slice(plan.cursor, end === -1 ? undefined : end);
      if (!due.length) return;
      plan = { ...plan, cursor: plan.cursor + due.length };

      const dropped = new Set(due.filter((event) => event.type === 'drop').map((event) => event.playerId));
      const players = state.players.map((player) => (dropped.has(player.id) ? { ...player, out: true } : player));
      const nameOf = (id) => players.find((player) => player.id === id).name;
      const feed = [...state.round.feed, ...due.map(({ type, playerId }) => ({ type, playerId, name: nameOf(playerId) }))];
      const round = { ...state.round, feed };

      if (plan.cursor < plan.events.length) return update({ players, round });
      const { id, name, platform } = players.find((player) => !player.out);
      const winner = { id, name, platform };
      plan = null;
      update({ phase: 'finished', players, round, winner, lastWinner: winner });
    },
  };
}

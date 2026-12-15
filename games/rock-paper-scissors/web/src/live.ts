// The shape of the public state while rock paper scissors is selected. The public event stream needs no token and
// never carries the split before the reveal.
import type { PublicState } from '../../../../shared/ui/live';

/** A chat that can be a side. */
export type Chat = 'twitch' | 'youtube';
/** A side of a match: a chat, or the streamer when only one chat is in the match. */
export type Side = Chat | 'streamer';
export type Hand = 'rock' | 'paper' | 'scissors';
/** One value for each of the two sides of the match. */
export type PerSide<T> = Record<Side, T>;
/** The votes per hand in each chat of the match. The streamer's side has a pick, not a split. */
export type Split = Partial<Record<Side, Record<Hand, number>>>;

export interface Result {
  hands: PerSide<Hand | null>;
  split: Split;
  tied: PerSide<boolean>;
  outcome: Side | 'draw' | 'void';
  /** The streamer did not pick in time, so the house picked at random. */
  house: boolean;
  /** One random voter who chose the hand that took the point. Null when nobody did, or when the streamer did. */
  clutch: { side: Side; name: string } | null;
}

export interface Settings {
  joinSeconds: number;
  voteSeconds: number;
  graceSeconds: number;
  pointsToWin: number;
  auto: boolean;
}

export interface Match extends PublicState {
  game: 'rps';
  phase: 'idle' | 'joining' | 'vote' | 'lock' | 'reveal' | 'finished';
  /** The two sides, left then right: the two chats, or one chat and the streamer. Fixed when the match opens. */
  sides: Side[];
  joined: PerSide<number>;
  newest: PerSide<string[]>;
  voters: PerSide<number>;
  replay: number;
  /** How long this round's lock lasts: the grace time when its vote opened. */
  graceMs: number;
  result: Result | null;
  winner: Side | null;
  /** The last side that won a match. A match nobody won, or that was ended early, does not change it. */
  lastWinner: Side | null;
  /** Points so far. A point is added with its reveal. */
  score: PerSide<number>;
  /** The round being played, from 1. A replay is the same round. */
  round: number;
  /** Points to win, fixed when the match opens. */
  target: number;
  /** Matches won in a row by the side that won the last one. */
  streak: { side: Side; count: number } | null;
  endsAt: number | null;
  settings: Settings;
  /** Why the match closed. During a vote: why the round is being played again (a chat dropped with no votes in). */
  notice: string | null;
}

/** What the server sends to every page. */
export type ServerState = Match | (PublicState & { game: 'trapdoors' });

export const CHATS: Chat[] = ['twitch', 'youtube'];
export const STREAMER = 'streamer';
export const HANDS: Hand[] = ['rock', 'paper', 'scissors'];

// What a rock paper scissors match is made of. Types only: load it with `import type`.
import type { RealChat } from '../../shared/types.ts';

/** A side of a match: a chat, or the streamer when only one chat is in the match. */
export type Side = RealChat | 'streamer';
export type Sides = readonly [Side, Side];
export type Hand = 'rock' | 'paper' | 'scissors';
/** One value for each side of the match. A side that is not in this match has none. */
export type PerSide<Value> = { readonly [Name in Side]?: Value };
/** The votes per hand in each chat of the match. The streamer's side has a pick, not a split. */
export type Split = { readonly [Name in RealChat]?: Readonly<Record<Hand, number>> };

export interface Settings {
  readonly joinSeconds: number;
  readonly voteSeconds: number;
  readonly graceSeconds: number;
  readonly pointsToWin: number;
  readonly auto: boolean;
}

/** One person's vote. It is private until the reveal, so it has no place in the state below. */
export interface Vote { readonly side: RealChat; readonly hand: Hand; readonly name: string }

/** A round that was played, as the reveal shows it. */
export interface Result {
  /** Null: nobody voted on that side. */
  readonly hands: PerSide<Hand | null>;
  readonly split: Split;
  /** The hand was picked at random among the most voted ones. */
  readonly tied: PerSide<boolean>;
  readonly outcome: Side | 'draw' | 'void';
  /** The streamer did not pick in time, so the house picked at random. */
  readonly house: boolean;
  /** One random voter who chose the hand that took the point. Null when nobody did, or when the streamer did. */
  readonly clutch: { readonly side: Side; readonly name: string } | null;
}

/** What every page is sent. Times are epoch milliseconds. Nothing here may tell a vote or the streamer's pick before the reveal. */
export interface RpsState {
  readonly phase: 'idle' | 'joining' | 'vote' | 'lock' | 'reveal' | 'finished';
  /** Left, then right. Fixed when the match opens. */
  readonly sides: Sides;
  readonly joined: PerSide<number>;
  readonly newest: PerSide<readonly string[]>;
  readonly voters: PerSide<number>;
  readonly replay: number;
  /** How long this round's lock lasts: the grace time when its vote opened. */
  readonly graceMs: number;
  /** Null until the reveal. */
  readonly result: Result | null;
  readonly winner: Side | null;
  readonly endsAt: number | null;
  /** Points so far. A point is added with its reveal. */
  readonly score: PerSide<number>;
  /** The round being played, from 1. A replay is the same round. */
  readonly round: number;
  readonly settings: Settings;
  /** Points to win, fixed when the match opens. */
  readonly target: number;
  /** Matches won in a row by the side that won the last one. */
  readonly streak: { readonly side: Side; readonly count: number } | null;
  /** The last side that won a match. A match nobody won, or that was ended early, does not change it. */
  readonly lastWinner: Side | null;
  /** Why the match closed. During a vote: why the round is being played again (a chat dropped with no votes in). */
  readonly notice: string | null;
}

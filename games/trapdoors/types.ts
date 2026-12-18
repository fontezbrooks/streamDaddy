// What a Trapdoors round is made of. Types only: load it with `import type`.

/** maxPlayers 0 means no limit. */
export interface Settings {
  readonly joinSeconds: number;
  readonly roundSeconds: number;
  readonly maxPlayers: number;
  readonly auto: boolean;
}

export interface Player {
  /** The platform and the user id. */
  readonly id: string;
  readonly platform: string;
  readonly name: string;
  readonly out: boolean;
}
export type Winner = Omit<Player, 'out'>;

/** Something that is planned to happen, `at` milliseconds into the round. */
export interface RoundEvent { readonly at: number; readonly type: 'drop' | 'wobble'; readonly playerId: string }
/** A whole round, decided before it starts. It never goes to a page: it names the winner. */
export interface RoundPlan { readonly durationMs: number; readonly winnerId: string; readonly events: readonly RoundEvent[] }

/** Something that has happened. */
export interface FeedItem { readonly type: RoundEvent['type']; readonly playerId: string; readonly name: string }
export interface Round { readonly seed: number; readonly startedAt: number; readonly durationMs: number; readonly feed: readonly FeedItem[] }

/** What every page is sent. Times are epoch milliseconds. */
export interface TrapdoorsState {
  readonly phase: 'idle' | 'joining' | 'running' | 'finished';
  readonly players: readonly Player[];
  readonly settings: Settings;
  readonly joinEndsAt: number | null;
  /** With auto on, when joining opens again after a winner. */
  readonly reopenAt: number | null;
  readonly round: Round | null;
  readonly winner: Winner | null;
  readonly lastWinner: Winner | null;
  /** Why joining closed by itself. */
  readonly notice: string | null;
}

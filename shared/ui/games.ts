// The games, as the home page and the dashboards name them.
import type { GameName } from '../types.ts';

export interface Game {
  name: GameName;
  title: string;
  /** The address of its dashboard. */
  path: string;
  /** One line on how it plays. */
  line: string;
  /** What one play of it is called. */
  word: 'round' | 'match';
}

export const GAMES: Record<GameName, Game> = {
  trapdoors: {
    name: 'trapdoors', title: 'Trapdoors', path: '/trapdoors', word: 'round',
    line: 'Viewers type !join, the trapdoors open one by one, and the last one standing wins.',
  },
  rps: {
    name: 'rps', title: 'Rock paper scissors', path: '/rps', word: 'match',
    line: 'Chat votes !rock, !paper or !scissors: Twitch chat against YouTube chat, or one chat against you.',
  },
};

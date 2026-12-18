// What goes between the server and the pages. Types only: load it with `import type`.
import type { RpsState, Split } from '../games/rock-paper-scissors/types.ts';
import type { TrapdoorsState } from '../games/trapdoors/types.ts';
import type { ChatState, GameName, RealChat, SignInCode, TwitchSignIn } from './types.ts';

/** What every page is sent, whichever game is selected. */
export interface Common {
  /** A round or match that choosing the other game would cut short. */
  readonly isOn: boolean;
  /** Every chat with its real state. `sim` is the fake chatters. */
  readonly chats: readonly ChatState[];
  /** The real chats in the round or match that is on. */
  readonly realChats: readonly RealChat[];
  readonly twitch?: TwitchSignIn;
  /** Whether there is an API key, never the key. `videoId` is the stream that was pasted. */
  readonly youtube: { readonly hasKey: boolean; readonly videoId: string | null };
  /** What a round or match costs of YouTube's daily quota, by the server's count. */
  readonly youtubeNote: string | null;
  /** Set when the quota could run out. */
  readonly youtubeWarning: string | null;
  /** Changes when the server restarts. */
  readonly bootId: string;
  /** The server's clock. */
  readonly now: number;
}

/**
 * A message of /events: the selected game's state and what is common. The selected game is the one that hears chat and is
 * shown on stream. The message needs no token, so it never carries a vote or the streamer's pick before the reveal.
 */
export type PublicState = ({ readonly game: 'trapdoors' } & TrapdoorsState & Common) | ({ readonly game: 'rps' } & RpsState & Common);

/** The message while this game is selected. */
export type StateOf<Name extends GameName> = Extract<PublicState, { readonly game: Name }>;

/** Each action of /api and what it answers. Null: nothing but that it worked. */
export interface Answers {
  'youtube-link': null;
  'youtube-disconnect': null;
  'twitch-connect': SignInCode;
  'twitch-disconnect': null;
  open: null;
  start: null;
  end: null;
  settings: null;
  'sim-join': null;
  'sim-vote': null;
  'sim-say': null;
  split: Split;
  pick: null;
  picked: { readonly picked: boolean };
}

/** How every answer of /api is sent. `error` is in words for the page. */
export type Reply<Data> = { readonly success: true; readonly data: Data | null; readonly error: null } | { readonly success: false; readonly error: string };

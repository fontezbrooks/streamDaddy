// The live connection every React page uses, and what the server sends to all of them whichever game is selected.
// The public event stream needs no token. It never carries a vote or the streamer's pick before the reveal.
import { useEffect, useRef, useState } from 'react';
import type { ChatState, TwitchSignIn } from './words.js';

export type GameName = 'trapdoors' | 'rps';

export interface PublicState {
  /** The selected game: the one that hears chat and is shown on stream. */
  game: GameName;
  phase: string;
  /** A round or match that choosing the other game would cut short. */
  isOn: boolean;
  /** Every chat with its real state. `sim` is the fake chatters. */
  chats: ChatState[];
  /** The real chats in the round or match that is on. */
  realChats: string[];
  twitch?: TwitchSignIn;
  /** Whether there is an API key, never the key. `videoId` is the stream that was pasted. */
  youtube: { hasKey: boolean; videoId: string | null };
  /** What a match costs of YouTube's daily quota, by the server's count. */
  youtubeNote: string | null;
  /** Set when the quota could run out. */
  youtubeWarning: string | null;
  /** Changes when the server restarts. */
  bootId: string;
  /** The server's clock. */
  now: number;
}

export interface Live<State> {
  state: State | null;
  isLive: boolean;
  /** The server's time now: its last time stamp plus the time this page has measured since. */
  now: number;
}

const CLOCK_MS = 250;
const RECONNECT_MS = 2000;

/** The public event stream, redrawn four times a second so countdowns run from the server's clock. */
export function useLive<State extends { bootId: string; now: number } = PublicState>(): Live<State> {
  const [state, setState] = useState<State | null>(null);
  const [isLive, setIsLive] = useState(false);
  const [, setBeat] = useState(0);
  const receivedAt = useRef(0);
  const bootId = useRef<string | null>(null);

  useEffect(() => {
    let source: EventSource;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      source = new EventSource('/events');
      source.onmessage = (message: MessageEvent<string>) => {
        const next = JSON.parse(message.data) as State;
        // A restarted server has a new control token and perhaps new pages, so the page must reload.
        if (bootId.current && next.bootId !== bootId.current) return location.reload();
        bootId.current = next.bootId;
        receivedAt.current = performance.now();
        setIsLive(true);
        setState(next);
      };
      source.onerror = () => {
        setIsLive(false);
        // EventSource retries by itself unless the browser gave up on it. Then connect again.
        // Not a reload: with the server down, a reload would leave an error page in OBS.
        if (source.readyState !== EventSource.CLOSED) return;
        source.close();
        retry = setTimeout(connect, RECONNECT_MS);
      };
    };
    connect();
    // A wrong clock on this computer does not matter: only the time since the last message is measured here.
    const beat = setInterval(() => setBeat((count) => count + 1), CLOCK_MS);
    return () => {
      source.close();
      clearTimeout(retry);
      clearInterval(beat);
    };
  }, []);

  return { state, isLive, now: state ? state.now + (performance.now() - receivedAt.current) : 0 };
}

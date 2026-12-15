// What every rock paper scissors page shares: the shape of the public state and the live connection.
// The public event stream needs no token and never carries the split before the reveal.
import { useEffect, useRef, useState } from 'react';

export type Side = 'twitch' | 'youtube';
export type Hand = 'rock' | 'paper' | 'scissors';
export type PerSide<T> = Record<Side, T>;
export type Split = PerSide<Record<Hand, number>>;

export interface Result {
  hands: PerSide<Hand | null>;
  split: Split;
  tied: PerSide<boolean>;
  outcome: Side | 'draw' | 'void';
}

export interface Settings {
  joinSeconds: number;
  voteSeconds: number;
  graceSeconds: number;
  auto: boolean;
}

export interface Match {
  game: 'rps';
  phase: 'idle' | 'joining' | 'vote' | 'lock' | 'reveal' | 'finished';
  joined: PerSide<number>;
  newest: PerSide<string[]>;
  voters: PerSide<number>;
  replay: number;
  /** How long this round's lock lasts: the grace time when its vote opened. */
  graceMs: number;
  result: Result | null;
  winner: Side | null;
  endsAt: number | null;
  settings: Settings;
  notice: string | null;
}

/** What the server sends to every page. `now` is the server's clock; `bootId` changes when it restarts. */
export type ServerState = (Match | { game: 'trapdoors' }) & { bootId: string; now: number };

export const SIDES: Side[] = ['twitch', 'youtube'];
export const HANDS: Hand[] = ['rock', 'paper', 'scissors'];
export const SIDE_NAMES: PerSide<string> = { twitch: 'Twitch chat', youtube: 'YouTube chat' };
const CLOCK_MS = 250;
const RECONNECT_MS = 2000;

interface Live {
  state: ServerState | null;
  isLive: boolean;
  /** The server's time now: its last time stamp plus the time this page has measured since. */
  now: number;
}

/** The public event stream, redrawn four times a second so countdowns run from the server's clock. */
export function useLive(): Live {
  const [state, setState] = useState<ServerState | null>(null);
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
        const next = JSON.parse(message.data) as ServerState;
        // A restarted server has a new control token and perhaps new pages, so the page must reload.
        if (bootId.current && next.bootId !== bootId.current) return location.reload();
        bootId.current = next.bootId;
        receivedAt.current = performance.now();
        setIsLive(true);
        setState(next);
      };
      source.onerror = () => {
        setIsLive(false);
        // EventSource retries by itself unless the browser gave up on it. Then connect again, as Trapdoors'
        // pages do. Not a reload: with the server down, a reload would leave an error page in OBS.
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

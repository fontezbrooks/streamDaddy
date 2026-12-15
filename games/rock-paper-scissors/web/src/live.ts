// What every rock paper scissors page shares: the shape of the public state and the live connection.
// The public event stream needs no token and never carries the split before the reveal.
import { useEffect, useRef, useState } from 'react';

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

export interface Match {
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
  chats: { platform: string; status: string; detail?: string }[];
  /** What a match costs of YouTube's daily quota, by the server's count. Null when YouTube is not set up. */
  youtubeNote: string | null;
  /** Set when the next match could use up what is left of the quota. */
  youtubeWarning: string | null;
}

/** What the server sends to every page. `now` is the server's clock; `bootId` changes when it restarts. */
export type ServerState = (Match | { game: 'trapdoors' }) & { bootId: string; now: number };

export const CHATS: Chat[] = ['twitch', 'youtube'];
export const STREAMER = 'streamer';
export const HANDS: Hand[] = ['rock', 'paper', 'scissors'];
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

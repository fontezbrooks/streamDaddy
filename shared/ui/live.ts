// The live connection every React page uses. The public event stream needs no token. It never carries a vote or the
// streamer's pick before the reveal.
import { useEffect, useRef, useState } from 'react';
import { openStream, publicState } from './stream.ts';
import type { PublicState } from '../messages.ts';

export interface Live {
  state: PublicState | null;
  isLive: boolean;
  /** The server's time now: its last time stamp plus the time this page has measured since. */
  now: number;
}

const CLOCK_MS = 250;

/** The public event stream, redrawn four times a second so countdowns run from the server's clock. */
export function useLive(): Live {
  const [state, setState] = useState<PublicState | null>(null);
  const [isLive, setIsLive] = useState(false);
  const [, setBeat] = useState(0);
  const receivedAt = useRef(0);
  const bootId = useRef<string | null>(null);

  useEffect(() => {
    const close = openStream({
      onState(message) {
        const next = publicState(message);
        // A restarted server has a new control token and perhaps new pages, so the page must reload.
        if (bootId.current && next.bootId !== bootId.current) return location.reload();
        bootId.current = next.bootId;
        receivedAt.current = performance.now();
        setIsLive(true);
        setState(next);
      },
      onLost: () => setIsLive(false),
    });
    // A wrong clock on this computer does not matter: only the time since the last message is measured here.
    const beat = setInterval(() => setBeat((count) => count + 1), CLOCK_MS);
    return () => {
      close();
      clearInterval(beat);
    };
  }, []);

  return { state, isLive, now: state ? state.now + (performance.now() - receivedAt.current) : 0 };
}

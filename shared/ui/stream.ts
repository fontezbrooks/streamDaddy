// The live connection of every page, the Trapdoors pages on stream included. No React here.
// A browser opens at most six connections to one address, for all its tabs together, and a stream holds one for as
// long as it is open. With six held nothing else gets through, not even a button. So a tab nobody looks at lets go.
import type { PublicState } from '../messages.ts';

const RECONNECT_MS = 2000;

/** What is used of `document`. */
interface Tab {
  readonly hidden: boolean;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}
/** What is used of the browser's EventSource. The handlers are only ever set here, never read. */
interface Source {
  readonly readyState: number;
  get onmessage(): unknown;
  set onmessage(handler: (message: { readonly data: string }) => void);
  get onerror(): unknown;
  set onerror(handler: () => void);
  close(): void;
}
interface SourceClass { new (url: string): Source; readonly CLOSED: number }

export interface StreamOptions {
  readonly onState: (message: unknown) => void;
  /** The connection broke. It is made again by itself. */
  readonly onLost?: () => void;
  /** Replaceable for tests, like Source. */
  readonly tab?: Tab;
  readonly Source?: SourceClass;
  /** OBS has connections of its own, and a source must be up to date the moment its scene is shown, so there the stream stays open. */
  readonly isInObs?: boolean;
}

/**
 * It looks only at the outside and promises the whole type. The sender is our own server, started from the same files,
 * and both sides are checked against messages.ts. The game may be one this page does not know: a page that is still
 * open after an update must get that far, or it never loads itself again.
 */
const isPublicState = (message: unknown): message is PublicState => typeof message === 'object' && message !== null
  && 'game' in message && typeof message.game === 'string'
  && 'bootId' in message && typeof message.bootId === 'string'
  && 'now' in message && typeof message.now === 'number';

/** A message of the stream, for a page. */
export function publicState(message: unknown): PublicState {
  if (!isPublicState(message)) throw new Error('The server sent something that is not the state of a game.');
  return message;
}

/**
 * Reads the public event stream and keeps it open while the page is looked at. It needs no token.
 * @returns closes it for good
 */
export function openStream({ onState, onLost = () => {}, tab = document, Source = EventSource, isInObs = 'obsstudio' in globalThis }: StreamOptions): () => void {
  let source: Source | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const close = (): void => {
    clearTimeout(retry);
    source?.close();
    source = null;
  };
  const connect = (): void => {
    close();
    const opened = new Source('/events');
    source = opened;
    opened.onmessage = (message) => onState(JSON.parse(message.data));
    opened.onerror = () => {
      onLost();
      // EventSource retries by itself unless the browser gave up on it. Then connect again.
      // Not a reload: with the server down, a reload would leave an error page in OBS.
      if (opened.readyState !== Source.CLOSED) return;
      close();
      retry = setTimeout(connect, RECONNECT_MS);
    };
  };
  const follow = (): void => {
    if (tab.hidden && !isInObs) close();
    else if (!source) connect();
  };

  tab.addEventListener('visibilitychange', follow);
  follow();
  return () => {
    tab.removeEventListener('visibilitychange', follow);
    close();
  };
}

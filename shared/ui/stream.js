// The live connection of every page, the plain Trapdoors pages on stream included. No build and no React here.
// A browser opens at most six connections to one address, for all its tabs together, and a stream holds one for as
// long as it is open. With six held nothing else gets through, not even a button. So a tab nobody looks at lets go.

const RECONNECT_MS = 2000;

/**
 * Reads the public event stream and keeps it open while the page is looked at. It needs no token.
 * @template State
 * @param {object} options
 * @param {(state: State) => void} options.onState
 * @param {() => void} [options.onLost] the connection broke. It is made again by itself.
 * @param {Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'>} [options.tab] replaceable for tests
 * @param {typeof EventSource} [options.Source] replaceable for tests
 * @param {boolean} [options.isInObs] OBS has connections of its own, and a source must be up to date the moment its
 *   scene is shown, so there the stream stays open.
 * @returns {() => void} closes it for good
 */
export function openStream({ onState, onLost = () => {}, tab = document, Source = EventSource, isInObs = 'obsstudio' in globalThis }) {
  /** @type {EventSource | null} */
  let source = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let retry;

  const close = () => {
    clearTimeout(retry);
    source?.close();
    source = null;
  };
  const connect = () => {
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
  const follow = () => {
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

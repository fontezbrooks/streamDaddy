// How a page asks the server for something. No React here, so `npm test` can run it with nothing installed.

/** Every action is answered at once, or after one question to Twitch. Longer than this, the request is stuck. */
const LIMIT_MS = 5000;
const NO_ANSWER = 'No answer from the server after 5 seconds. Close other streamDaddy windows and try again: too many open at once keep the browser from sending anything. If that does not help, restart streamDaddy.';
const UNREACHABLE = 'Could not reach the server. Is it still running?';

/**
 * @template T
 * @typedef {{data: T | null, error: string | null}} Answer
 */

/**
 * Sends one action. It never throws and it always ends: what went wrong is in `error`, in words for the page.
 * @template T
 * @param {string} action
 * @param {object} [body]
 * @param {{token?: string, base?: string, limitMs?: number}} [options] base and limitMs are for tests
 * @returns {Promise<Answer<T>>}
 */
export async function post(action, body = {}, { token = '', base = '', limitMs = LIMIT_MS } = {}) {
  try {
    const response = await fetch(`${base}/api/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Control-Token': token },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(limitMs),
    });
    /** @type {{success: boolean, data?: T | null, error: string | null}} */
    const result = await response.json();
    return result.success ? { data: result.data ?? null, error: null } : { data: null, error: result.error ?? 'The server refused.' };
  } catch (error) {
    return { data: null, error: error instanceof DOMException && error.name === 'TimeoutError' ? NO_ANSWER : UNREACHABLE };
  }
}

/**
 * Does something now and again and again, one at a time: the wait starts when the last one is done.
 * @param {() => Promise<void>} job must not throw
 * @param {number} gapMs
 * @returns {() => void} stops it
 */
export function repeat(job, gapMs) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  let isStopped = false;
  const run = async () => {
    await job();
    if (!isStopped) timer = setTimeout(run, gapMs);
  };
  void run();
  return () => {
    isStopped = true;
    clearTimeout(timer);
  };
}

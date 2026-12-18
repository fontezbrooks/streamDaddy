// How a page asks the server for something. No React here, so `npm test` can run it with nothing installed.
import type { Answers, Reply } from '../messages.ts';

/** Every action is answered at once, or after one question to Twitch. Longer than this, the request is stuck. */
const LIMIT_MS = 5000;
const NO_ANSWER = 'No answer from the server after 5 seconds. Close other streamDaddy windows and try again: too many open at once keep the browser from sending anything. If that does not help, restart streamDaddy.';
const UNREACHABLE = 'Could not reach the server. Is it still running?';

/** What a page gets back: the answer, or what went wrong, in words for the page. */
export interface Answer<Data> { readonly data: Data | null; readonly error: string | null }

interface PostOptions {
  readonly token?: string;
  /** For tests, like limitMs. */
  readonly base?: string;
  readonly limitMs?: number;
}

/**
 * It looks only at the outside and promises the whole type. The sender is our own server, started from the same files,
 * and both sides are checked against messages.ts.
 */
const isReply = <Data>(answer: unknown): answer is Reply<Data> => typeof answer === 'object' && answer !== null
  && 'success' in answer && 'error' in answer && (answer.success === true || typeof answer.error === 'string');

/** Sends one action. It never throws and it always ends: what went wrong is in `error`, in words for the page. */
export async function post<Name extends keyof Answers>(
  action: Name,
  body: object = {},
  { token = '', base = '', limitMs = LIMIT_MS }: PostOptions = {},
): Promise<Answer<Answers[Name]>> {
  try {
    const response = await fetch(`${base}/api/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Control-Token': token },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(limitMs),
    });
    const reply: unknown = await response.json();
    if (!isReply<Answers[Name]>(reply)) return { data: null, error: 'The server refused.' };
    return reply.success ? { data: reply.data, error: null } : { data: null, error: reply.error };
  } catch (error) {
    return { data: null, error: error instanceof DOMException && error.name === 'TimeoutError' ? NO_ANSWER : UNREACHABLE };
  }
}

/**
 * Does something now and again and again, one at a time: the wait starts when the last one is done.
 * @param job must not throw
 * @returns stops it
 */
export function repeat(job: () => Promise<void>, gapMs: number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isStopped = false;
  const run = async (): Promise<void> => {
    await job();
    if (!isStopped) timer = setTimeout(run, gapMs);
  };
  void run();
  return () => {
    isStopped = true;
    clearTimeout(timer);
  };
}

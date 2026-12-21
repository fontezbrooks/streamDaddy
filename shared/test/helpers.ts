// What more than one test file needs: waiting, a server of its own for each test, chats that say what they are told to,
// and a match of rock paper scissors. It is not a test file: its name does not end in .test.ts, so the patterns in
// package.json do not run it.
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { typingInto } from '../dev/fake-youtube.ts';
import { createApp, type AppOptions } from '../server.ts';
import { at, expected, messageOf, textAt } from '../read.ts';
import { publicState } from '../ui/stream.ts';
import { createRps, DEFAULT_SETTINGS } from '../../games/rock-paper-scissors/rps.ts';
import type { PublicState, StateOf } from '../messages.ts';
import type { Answer, ChatAdapter, ChatMessage, ChatStatus, Fetch, RealChat } from '../types.ts';
import type { Result } from '../../games/rock-paper-scissors/types.ts';

// --- waiting ---

/** The real ones. A test can put its own in their place, and then these still go on. */
const { setTimeout: startTimer, clearTimeout: endTimer } = globalThis;
/** Far longer than anything here takes, also on a busy computer. Only a test that fails waits this long. */
const LIMIT_MS = 15_000;

export const tick = (ms = 5): Promise<void> => new Promise((resolve) => { startTimer(resolve, ms); });

/** Waits until `check` says yes. While it throws, such as for a file that is not there yet, the answer is no. */
export const until = async (check: () => unknown, what: string): Promise<void> => {
  const end = performance.now() + LIMIT_MS;
  for (;;) {
    let trouble = '';
    try {
      if (await check()) return;
    } catch (error) { trouble = `: ${messageOf(error)}`; }
    if (performance.now() >= end) assert.fail(`timed out waiting for ${what}${trouble}`);
    await tick();
  }
};

/** The outcome of something that has to end. When it does not, the test fails: a test that waits for ever tells nothing. */
export async function within<Value>(work: Promise<Value>, what: string): Promise<Value> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = startTimer(() => reject(new assert.AssertionError({ message: `timed out waiting for ${what}` })), LIMIT_MS);
  });
  try { return await Promise.race([work, limit]); } finally { endTimer(timer); }
}

/**
 * Types in the stand-in for YouTube's chat, and comes back when the message has reached the game. A message that never
 * does fails the test.
 */
export const typingTo = (...chat: Parameters<typeof typingInto>): ReturnType<typeof typingInto> => {
  const type = typingInto(...chat);
  return (name, text, sentAt) => within(type(name, text, sentAt), `the message of ${name} to reach the game`);
};

// --- reading what came back ---

/** A text that has to be there. */
export const said = (text: string | null | undefined): string => expected(text, 'a text');
/** Why something was refused. */
export const errorOf = (answer: unknown): string => expected(textAt(answer, 'error'), 'a reason');
/** The same for an answer of the server. */
export const reasonOf = async (res: Response): Promise<string> => errorOf(await res.json());
/** What the dashboard was told last about a chat. */
export const detailOf = (statuses: readonly ChatStatus[]): string => expected(statuses.at(-1)?.detail, 'a detail');
export const json = (body: unknown, status = 200): Response => Response.json(body, { status });

// --- a service that does not answer ---

/** The limit for a request in a test that waits for it to be over. */
export const SHORT_MS = 60;
/** The ways a service leaves a request open for ever: the status it sends before it stops, or none. */
export const WAYS_TO_HANG: readonly (readonly [what: string, status?: number])[] = [
  ['never answers'],
  ['stops in the middle of its answer', 200],
];

/**
 * A service that can hang: while `network.hangs` every request is taken and left open, with a status after the headers
 * and the start of the body. `asked` has the paths of those. At other times `well` answers, and has all the time it
 * needs: a busy computer must not run into the short limit of a test. Make it before anything that cleans up by sending
 * a request: it ends first, and then nothing hangs.
 */
export async function serviceThatHangs(t: TestContext, status?: number) {
  const server = http.createServer((req, res) => { if (status) res.writeHead(status, { 'Content-Type': 'application/json' }).write('{"message":'); });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => { server.close(); server.closeAllConnections(); });
  const network = { hangs: false };
  const asked: string[] = [];
  const fetchOr = <Given extends Answer>(well: Fetch<Given>): Fetch<Given | Response> => (url, { signal, ...options }) => {
    if (!network.hangs) return well(url, options);
    asked.push(new URL(url).pathname);
    return fetch(`http://127.0.0.1:${at(server.address(), 'port')}`, { ...options, ...(signal && { signal }) });
  };
  return { network, asked, fetchOr };
}

// --- the server ---

export type App = ReturnType<typeof createApp>;
export type ReadState = () => Promise<PublicState>;
export const TOKEN = 'test-token';

/** The folders `tempDir` made in this test file. Each test file is a process of its own, so they go when it ends. */
const tempDirs: string[] = [];
process.once('exit', () => { for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true }); });

/** A new empty folder in the temp folder, its name starting with `prefix`. It is removed when the test file ends. */
export const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

/** A file in a new folder of its own. The file is not there yet. */
export const tempFile = (name: string): string => join(tempDir('streamdaddy-'), name);

/** The first message in what /events sent. */
export const stateIn = (text: string): PublicState => publicState(JSON.parse(expected(text.match(/^data: (.*)$/m)?.[1], 'a message')));

/** What /events sends to someone who connects now, as it came over the line. */
export async function firstMessage(base: string): Promise<string> {
  const reader = expected((await fetch(`${base}/events`)).body, 'a stream').getReader();
  const { value } = await reader.read();
  await reader.cancel();
  return new TextDecoder().decode(value);
}

/** A server of its own for one test. `send` is a press on the dashboard, and `state` is what every page is sent. */
export async function appWith(t: TestContext, options?: AppOptions) {
  const app = createApp({ token: TOKEN, seed: 3, ...options });
  await app.listen(0);
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  const send = (path: string, body: object = {}): Promise<Response> => fetch(`${base}/api/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Token': TOKEN }, body: JSON.stringify(body),
  });
  const state: ReadState = async () => stateIn(await firstMessage(base));
  return { app, base, send, state };
}

/** The selected game, in a test that knows which one it is. */
export const trapdoorsIn = ({ game }: App) => {
  if ('pick' in game) throw new Error('Expected Trapdoors to be selected.');
  return game;
};
export const rpsIn = ({ game }: App) => {
  if (!('pick' in game)) throw new Error('Expected rock paper scissors to be selected.');
  return game;
};
/** The same for a message of /events. */
export const rpsOf = (state: PublicState): StateOf<'rps'> => {
  if (state.game !== 'rps') throw new Error('Expected a message of rock paper scissors.');
  return state;
};

/** A chat adapter that says what it is told to: `report` sets its status, `say` is a chat message. */
export interface StubChat extends ChatAdapter {
  report(status: ChatStatus): void;
  say(userId: string, text: string, extra?: { readonly sentAt: number }): void;
}
export const stubChat = (platform: RealChat, status: ChatStatus['status'] = 'connected'): StubChat => {
  const chat: StubChat = { platform, report: () => {}, say: () => {}, start() {}, stop() {}, setListening() {} };
  chat.start = (onMessage, report) => {
    chat.report = report;
    chat.say = (userId, text, extra) => onMessage({ platform, userId, displayName: userId, text, ...extra });
    report({ status });
  };
  return chat;
};

// --- rock paper scissors without a server ---

export const T0 = 1_000_000;
export const JOIN_MS = DEFAULT_SETTINGS.joinSeconds * 1000;
export const VOTE_MS = DEFAULT_SETTINGS.voteSeconds * 1000;
export const GRACE_MS = DEFAULT_SETTINGS.graceSeconds * 1000;
/** What nobody may read before the reveal. */
export const HAND_WORDS = /rock|paper|scissors/i;

export type RpsGame = ReturnType<typeof createRps>;
export type RpsOptions = Parameters<typeof createRps>[0];
/** What someone types in a round. */
export type Line = readonly [userId: string, text: string, platform?: string];

export const resultOf = (game: RpsGame): Result => expected(game.state.result, 'a result');
export const noticeOf = (game: RpsGame): string => expected(game.state.notice, 'a notice');
export const chat = (userId: string, text: string, platform = 'twitch'): ChatMessage => ({ platform, userId, displayName: userId, text });

/** A match in its vote, with one joined player on each side. `at` is the time the vote opened. */
export const inVote = (options: RpsOptions = {}): { game: RpsGame; at: number } => {
  const game = createRps({ seed: 1, ...options });
  game.openJoining(T0);
  game.handleChat(chat('tess', '!join', 'twitch'), T0);
  game.handleChat(chat('yuri', '!join', 'youtube'), T0);
  game.tick(T0 + JOIN_MS);
  return { game, at: T0 + JOIN_MS };
};

/** Runs the clock from the open vote to the reveal. Returns the time of the reveal. */
export const toReveal = (game: RpsGame, at: number, voteMs = VOTE_MS): number => {
  game.tick(at + voteMs);
  game.tick(at + voteMs + GRACE_MS);
  return at + voteMs + GRACE_MS;
};

export const playRound = (votes: readonly Line[], options?: RpsOptions): { game: RpsGame; revealedAt: number } => {
  const { game, at } = inVote(options);
  for (const [userId, text, platform] of votes) game.handleChat(chat(userId, text, platform), at + 1000);
  const revealedAt = toReveal(game, at);
  return { game, revealedAt };
};

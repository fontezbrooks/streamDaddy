// A one-off test for the streamer's own channel: does Twitch keep !rock, !paper and !scissors
// out of chat and still hand them to this app? docs/hidden-votes-test.md says how to run it.
//
//   npm run test-hidden-votes
//
// Twitch holds a message that contains a public blocked term, and sends it to the app:
// https://dev.twitch.tv/docs/eventsub/reference/automod/#automod-message-hold-v2
// https://dev.twitch.tv/docs/api/reference/moderation/#add-blocked-term
//
// It has its own small sign-in, so that the extra permissions never reach the game's saved one.
// The token stays in memory. A note on disk, without any token, says which words were added, so
// the next start can remove them if this one crashes.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { at, entryOf, expected, listAt, messageOf, textAt } from '../read.ts';
import { DEFAULT_TWITCH_CLIENT_ID } from '../server.ts';
import { userSettingsDir } from '../twitch-auth.ts';
import type { Answer, Fetch, RequestOptions, Socket, SocketClass } from '../types.ts';

const AUTH_URL = 'https://id.twitch.tv/oauth2';
const HELIX_URL = 'https://api.twitch.tv/helix';
const EVENTSUB_URL = 'wss://eventsub.wss.twitch.tv/ws';
const CHAT_EVENT = 'channel.chat.message';
const HOLD_EVENT = 'automod.message.hold';
const SCOPES = ['user:read:chat', 'moderator:manage:automod', 'moderator:manage:blocked_terms'];
const VOTES = ['!rock', '!paper', '!scissors'];
const OTHER_SPELLINGS = ['!rock*', '*!rock']; // a * is allowed only at the start or the end
const MODERATOR_BADGES = ['moderator', 'lead_moderator'];
const QUEUE = 'the AutoMod Queue in Mod View'; // https://help.twitch.tv/s/article/mod-view
const NOTE_NAME = 'hidden-votes-test.json';
const PAGE_SIZE = 100;
const REQUEST_MS = 10_000;
const SAME_MOMENT_MS = 60_000;
const IDLE_MS = 10 * 60_000;
const LOOK_EVERY_MS = 10;
const KEEPALIVE_GRACE_MS = 5_000;
const RECONNECT_WAIT_MS = 60_000;
const TRIES = 3;
const TIMING = { settleMs: 3_000, takeEffectMs: 5_000, arriveMs: 60_000, retryMs: 2_000, reconnectMs: 2_000 };

/** Twitch's answers carry its own time. */
type TwitchFetch = Fetch<Answer & { readonly headers: Pick<Headers, 'get'> }>;
/** What Twitch answered. */
interface Reply { readonly ok: boolean; readonly status: number; readonly body: unknown }
interface Account { readonly id: string; readonly login: string | undefined }
/** The second account. */
interface Viewer extends Account { readonly name: string | undefined }
/** A blocked term of the channel. `createdAt` is in epoch milliseconds. */
interface Term { readonly id: string; readonly text: string; readonly createdAt: number }
/** A term this test asked for. Without an id Twitch has not answered yet. */
interface AskedTerm { readonly text: string; readonly askedAt: number; readonly id: string | null }
/** What this test did on a channel: the terms it asked for, and the ids of the held messages it has to clear. */
interface Note { readonly channel: string; readonly terms: readonly AskedTerm[]; readonly held: readonly string[] }
/** A message that arrived, in chat or as a held one. `order` counts them all. */
interface Seen {
  readonly isHeld: boolean;
  /** Held because of one of the test's words. */
  readonly isOurs: boolean;
  readonly userId: string;
  readonly name: string | undefined;
  readonly login: string | undefined;
  readonly text: string;
  readonly badges: readonly string[];
  readonly order: number;
  /** Not a number for a message in chat. */
  readonly tookMs: number;
}
/** A text that was typed, and where it turned up. */
interface Typed { readonly text: string; readonly held: Seen | null; readonly chat: Seen | null }
/** One vote of a step. Missing or null when the step was not tried. */
type MaybeTyped = Typed | null | undefined;
/** What the steps found. Null or missing: not tried. */
interface Facts {
  first: readonly Typed[] | null;
  burst: readonly Typed[] | null;
  sentence: MaybeTyped;
  readonly roles: { streamer?: MaybeTyped; vip?: MaybeTyped; moderator?: MaybeTyped };
  spellings: readonly { readonly term: string; readonly works: boolean }[];
  wasSlow: boolean;
  isVisible: boolean | null;
  notice: string;
  isNoticeFine: boolean | null;
  laterNotice: string;
  cleanUp: string;
}
type Say = (text: string) => void;

const simple = (text: string): string => text.replace(/[^\x20-\x7e]/g, '').trim().replace(/\s+/g, ' ').toLowerCase(); // some chat add-ons append invisible characters
const isSame = (a: string, b: string): boolean => simple(a) === simple(b);
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
const refused = (what: string, { status }: Reply): Error => new Error(`Twitch refused ${what} (HTTP ${status}).`);

// --- Twitch ---

function termIn(item: unknown): Term {
  const term = expected(item, 'a blocked term');
  return { id: String(at(term, 'id')), text: String(at(term, 'text')), createdAt: Date.parse(String(at(term, 'created_at'))) };
}

function createTwitch({ clientId, fetch }: { readonly clientId: string; readonly fetch: TwitchFetch }) {
  let token: string | null = null;
  let user: Account | null = null;
  let clock = Date.now(); // Twitch's own clock, from its last answer

  async function request(url: string, init: RequestOptions): Promise<Reply> {
    let response;
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_MS) });
    } catch {
      throw new Error('Could not reach Twitch. Check your internet connection.');
    }
    clock = Date.parse(String(response.headers.get('date'))) || Date.now();
    return { ok: response.ok, status: response.status, body: await response.json().catch(() => null) };
  }
  const post = (path: string, params: Readonly<Record<string, string>>): Promise<Reply> => request(`${AUTH_URL}/${path}`, { method: 'POST', body: new URLSearchParams({ client_id: clientId, ...params }) });
  const helix = (method: string, path: string, query: Readonly<Record<string, string>>, json?: object): Promise<Reply> => request(`${HELIX_URL}/${path}?${new URLSearchParams(query)}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Client-Id': clientId, ...(json && { 'Content-Type': 'application/json' }) },
    ...(json && { body: JSON.stringify(json) }),
  });
  /** Who signed in. Only asked for after the sign-in. */
  const signedIn = (): Account => expected(user, 'a sign-in');
  const channel = () => ({ broadcaster_id: signedIn().id, moderator_id: signedIn().id });

  return {
    get user(): Account { return signedIn(); },
    /** Missing until somebody signed in. */
    get login(): string | undefined { return user?.login; },
    get isSignedIn(): boolean { return token !== null; },
    get clock(): number { return clock; },

    async signIn(say: Say, pause: (ms: number) => Promise<unknown>): Promise<void> {
      const scopes = SCOPES.join(' ');
      const { ok, body } = await post('device', { scopes });
      const [deviceCode, page] = [textAt(body, 'device_code'), textAt(body, 'verification_uri')];
      if (!ok || !deviceCode || !page?.startsWith('https://')) throw new Error('Twitch did not start the sign-in. Try again in a minute.');
      say(`\nOpen this page in the browser where you are signed in as the streamer, check the code ${at(body, 'user_code')}, and approve:\n\n  ${page}\n\nWaiting for you...`);
      while (token === null) {
        await pause(Number(at(body, 'interval') ?? 5) * 1000);
        const reply = await post('token', { scopes, device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
        if (reply.ok) token = expected(textAt(reply.body, 'access_token'), 'a token in the answer of Twitch');
        else if (reply.status < 500 && at(reply.body, 'message') !== 'authorization_pending') throw new Error('The sign-in was refused, or the code ran out. Start the test again.');
      }
      const check = await request(`${AUTH_URL}/validate`, { headers: { Authorization: `OAuth ${token}` } });
      if (!check.ok) throw refused('the sign-in', check);
      if (!SCOPES.every((scope) => listAt(check.body, 'scopes').includes(scope))) throw new Error('Twitch did not give all three permissions. Start the test again.');
      user = { id: expected(textAt(check.body, 'user_id'), 'a user id in the answer of Twitch'), login: textAt(check.body, 'login') };
    },
    async signOut(): Promise<void> {
      const { ok } = await post('revoke', { token: expected(token, 'a sign-in') });
      token = null;
      if (!ok) throw new Error('not cancelled');
    },

    async subscribe(sessionId: string): Promise<void> {
      const transport = { method: 'websocket', session_id: sessionId };
      const wanted = [
        { type: CHAT_EVENT, version: '1', condition: { broadcaster_user_id: signedIn().id, user_id: signedIn().id } },
        { type: HOLD_EVENT, version: '2', condition: { broadcaster_user_id: signedIn().id, moderator_user_id: signedIn().id } },
      ];
      for (const subscription of wanted) {
        const reply = await helix('POST', 'eventsub/subscriptions', {}, { ...subscription, transport });
        if (!reply.ok) throw refused(`to send "${subscription.type}"`, reply);
      }
    },

    async listTerms(): Promise<readonly Term[]> {
      let terms: readonly Term[] = [];
      let after: string | undefined;
      do {
        const reply = await helix('GET', 'moderation/blocked_terms', { ...channel(), first: String(PAGE_SIZE), ...(after && { after }) });
        if (!reply.ok || !Array.isArray(at(reply.body, 'data'))) throw refused('to show your blocked terms', reply);
        const page = listAt(reply.body, 'data').map(termIn);
        terms = [...terms, ...page];
        after = page.length ? textAt(reply.body, 'pagination', 'cursor') : undefined;
      } while (after);
      return terms;
    },
    addTerm: (text: string): Promise<Reply> => helix('POST', 'moderation/blocked_terms', channel(), { text }),
    async removeTerm(id: string): Promise<void> {
      const reply = await helix('DELETE', 'moderation/blocked_terms', { ...channel(), id });
      if (!reply.ok) throw refused('to remove a blocked term', reply);
    },
    /** Clears a held message without publishing it. 400 and 404 mean it was already decided or ran out. */
    async deny(messageId: string): Promise<void> {
      const reply = await helix('POST', 'moderation/automod/message', {}, { user_id: signedIn().id, msg_id: messageId, action: 'DENY' });
      if (!reply.ok && reply.status !== 400 && reply.status !== 404) throw refused('to clear a held message', reply);
    },
  };
}

type Twitch = ReturnType<typeof createTwitch>;
/** `drops` counts how often the connection was lost. With an `error` the test cannot go on. */
interface Link { isUp: boolean; drops: number; error: unknown; close(): void }

/** One connection for both normal chat and held messages, so that a gap in one is a gap in both. */
function listen(twitch: Twitch, Socket: SocketClass, reconnectMs: number, onEvent: (metadata: unknown, event: unknown) => void): Link {
  let current: Socket | null = null;
  let closed = false;
  const link: Link = { isUp: false, drops: 0, error: null, close() { closed = true; current?.close(); } };

  function open(url: string, isMove: boolean): void {
    const socket = new Socket(url);
    let quiet: NodeJS.Timeout | undefined;
    let quietMs = REQUEST_MS + KEEPALIVE_GRACE_MS;
    if (!isMove) current = socket;
    const lost = (): void => {
      clearTimeout(quiet);
      if (closed || socket !== current) return;
      current = null;
      link.isUp = false;
      link.drops++;
      socket.close();
      setTimeout(() => { if (!closed) open(EVENTSUB_URL, false); }, reconnectMs);
    };
    const welcome = (payload: unknown): void => {
      const old = current;
      current = socket;
      if (old !== socket) old?.close();
      const sessionId = expected(textAt(payload, 'session', 'id'), 'a session in the welcome');
      quietMs = Number(at(payload, 'session', 'keepalive_timeout_seconds') ?? 10) * 1000 + KEEPALIVE_GRACE_MS;
      if (isMove) return; // Twitch moved us; the subscriptions came along
      twitch.subscribe(sessionId).then(() => { link.isUp = socket === current; }, (error: unknown) => { link.error = error; });
    };
    const arm = (): void => { clearTimeout(quiet); quiet = setTimeout(lost, quietMs); quiet.unref(); };
    socket.onclose = lost;
    socket.onerror = () => {}; // a close follows
    socket.onmessage = ({ data }) => {
      if (closed) return;
      try {
        const frame: unknown = JSON.parse(String(data));
        const metadata = expected(at(frame, 'metadata'), 'metadata in what Twitch sent');
        const type = at(metadata, 'message_type');
        if (type === 'session_welcome') welcome(at(frame, 'payload'));
        else if (type === 'session_reconnect') open(expected(textAt(frame, 'payload', 'session', 'reconnect_url'), 'an address to move to'), true);
        else if (type === 'revocation') link.error = new Error('Twitch took the permission back.');
        else if (type === 'notification') onEvent(metadata, at(frame, 'payload', 'event'));
      } catch (error) { link.error = error; }
      arm();
    };
    arm();
  }
  open(EVENTSUB_URL, false);
  return link;
}

// --- The note of what this test added ---

const isText = (value: unknown): value is string => typeof value === 'string';
const isAskedTerm = (value: unknown): value is AskedTerm => isText(at(value, 'text')) && typeof at(value, 'askedAt') === 'number' && (at(value, 'id') === null || isText(at(value, 'id')));
const isNote = (value: unknown): value is Note => {
  const [terms, held] = [at(value, 'terms'), at(value, 'held')];
  return isText(at(value, 'channel')) && Array.isArray(terms) && terms.every(isAskedTerm) && Array.isArray(held) && held.every(isText);
};

function openNote(file: string) {
  let value: Note | null = null;
  try {
    const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
    value = expected([saved].find(isNote), 'a note of this test');
  } catch (error) {
    if (at(error, 'code') !== 'ENOENT') throw new Error(`The note from the last run could not be read: ${file}\nLook for ${VOTES.join(', ')} in your blocked terms, remove them if they are not yours, and delete that file.`);
  }
  const write = (next: Note): void => {
    value = next;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
    renameSync(`${file}.tmp`, file); // one step, so a crash cannot leave half a note
  };
  /** The note, where there has to be one. */
  const kept = (): Note => expected(value, 'a note of this test');
  return {
    get value(): Note | null { return value; },
    get kept(): Note { return kept(); },
    begin(channel: string): void { write({ channel, terms: [], held: [] }); },
    save(change: Partial<Note>): void { write({ ...kept(), ...change }); },
    remove(): void { value = null; rmSync(file, { force: true }); },
  };
}

/**
 * Take back everything in the note. Answers the channel's terms as they are afterwards.
 * `listenOn` waits, once the words are gone, for what Twitch still has to tell. That goes into the note meanwhile.
 */
async function cleanUp(twitch: Twitch, note: ReturnType<typeof openNote>, say: Say, listenOn?: () => Promise<void>): Promise<readonly Term[]> {
  const { terms } = note.kept;
  const listed = await twitch.listTerms();
  for (const { text, id, askedAt } of terms) {
    // Without an id the answer to our request was lost. Only a word made at that moment can be ours.
    const ours = listed.find((term) => (id ? term.id === id : isSame(term.text, text) && Math.abs(term.createdAt - askedAt) < SAME_MOMENT_MS));
    if (ours) await twitch.removeTerm(ours.id);
    else if (listed.some((term) => isSame(term.text, text))) say(`"${text}" is in your blocked terms, but not from this test, so I left it alone.`);
  }
  const after = await twitch.listTerms();
  if (terms.some(({ id }) => id && after.some((term) => term.id === id))) throw new Error('Twitch still lists a word this test added.');
  note.save({ terms: [] }); // from here on only held messages can be left
  await listenOn?.();
  for (let [id] = note.kept.held; id; [id] = note.kept.held) { // read again each time: more can come in meanwhile
    await twitch.deny(id);
    note.save({ held: note.kept.held.slice(1) });
  }
  note.remove();
  return after;
}

// --- The result ---

function whereItWent({ text, held, chat }: Typed): string {
  if (held) {
    const after = Number.isFinite(held.tookMs) ? ` after ${seconds(held.tookMs)}` : '';
    return `${text}: held, ${chat ? 'but ALSO shown in chat' : 'not in chat'}. The app got it from ${held.name}${after}.${held.isOurs ? '' : ' It was not held because of the test.'}`;
  }
  return `${text}: ${chat ? 'shown in chat' : 'nowhere. Not in chat, and the app did not get it'}.`;
}

function describe(facts: Facts, hideNames: (text: string) => string): string {
  const { first, burst, sentence, roles, spellings } = facts;
  const votes = [...(first ?? []), ...(burst ?? [])];
  const held = votes.flatMap((vote) => vote.held ?? []);
  const NOT_TRIED = 'NOT TRIED';

  const missing = (): string => {
    const shown = votes.filter((vote) => vote.chat).length;
    if (!votes.length) return NOT_TRIED;
    if (shown) return `FAIL. No: ${shown} of ${votes.length} votes showed in chat.`;
    if (facts.isVisible) return 'FAIL. No: the app saw nothing in chat, but one was visible when looking.';
    return `PASS. Yes: none of ${votes.length} votes showed in chat${facts.isVisible === false ? ', and nobody could see one when looking' : '. Nobody looked at chat by eye'}.${facts.wasSlow ? ' The very first one did: a new word needs a moment to work.' : ''}`;
  };
  const received = (): string => {
    if (!votes.length) return NOT_TRIED;
    if (held.length < votes.length) return `FAIL. No: the app got ${held.length} of ${votes.length} as held messages.`;
    const times = held.map((message) => message.tookMs).filter(Number.isFinite);
    return `${held.every((message) => message.name) ? 'PASS. Yes, with' : 'FAIL. Yes, but without'} the sender's name.${times.length ? ` Twitch took ${seconds(Math.min(...times))} to ${seconds(Math.max(...times))} to send each one on.` : ''}`;
  };
  const role = (vote: MaybeTyped): string => {
    if (!vote) return NOT_TRIED;
    if (vote.chat) return 'FAIL. No: the vote showed in chat.';
    return vote.held ? 'PASS. Yes, held too.' : 'FAIL. Not in chat, but the app did not get it.';
  };
  const plainWord = (): string => {
    if (!sentence || !first?.[0]?.held?.isOurs) return NOT_TRIED;
    if (!sentence.held) return sentence.chat ? 'PASS. No: only !rock is caught.' : `${NOT_TRIED}. The sentence never arrived anywhere.`;
    if (!sentence.held.isOurs) return `${NOT_TRIED}. Something else on the channel held the sentence.`;
    const good = spellings.find((spelling) => spelling.works);
    if (good) return `PASS. Yes with "!rock", but written as "${good.term}" only !rock is caught.`;
    return `FAIL. Yes, "rock" in a sentence is caught.${spellings.length ? ` Written as ${spellings.map(({ term }) => `"${term}"`).join(' or ')} it did not work either.` : ' Other spellings were not tried.'}`;
  };
  const changed = (): string => {
    if (!burst) return NOT_TRIED;
    const arrived = burst.flatMap((vote) => vote.held ?? []);
    if (arrived.length < burst.length) return `FAIL. No: ${arrived.length} of ${burst.length} in a row arrived.`;
    const inOrder = arrived.every((message, i) => i === 0 || expected(arrived[i - 1], 'the one before').order < message.order);
    return inOrder ? `PASS. Yes: ${burst.length} in a row arrived, in the order they were typed.` : `FAIL. All ${burst.length} arrived, but not in the order they were typed.`;
  };
  const sender = (): string => {
    if (!facts.notice) return NOT_TRIED;
    const verdict = entryOf({ true: 'PASS', false: 'FAIL' }, String(facts.isNoticeFine)) ?? 'NOT JUDGED';
    return `${verdict}. "${hideNames(facts.notice)}"${facts.laterNotice ? ` After it was cleared: "${hideNames(facts.laterNotice)}"` : ''}`;
  };

  return [
    'Hidden votes on Twitch, test result',
    `1. Kept out of chat? ${missing()}`,
    `2. Did the app get it? ${received()}`,
    `3a. Streamer held too? ${role(roles.streamer)}`,
    `3b. Moderator held too? ${role(roles.moderator)}`,
    `3c. VIP held too? ${role(roles.vip)}`,
    `4. Is a plain "rock" caught? ${plainWord()}`,
    `5. Change a vote, several in a row? ${changed()}`,
    `6. What the sender sees: ${sender()}`,
    `Clean-up: ${facts.cleanUp}`,
  ].join('\n');
}

// --- The test ---

/** The streamer. */
export interface Person {
  say(text: string): void;
  ask(question: string): Promise<string>;
  /** Aborted means stop. */
  readonly signal: AbortSignal;
}
/** All but the first two are replaceable for tests. */
export interface TestConfig {
  readonly clientId: string;
  readonly noteFile: string;
  readonly fetch?: TwitchFetch;
  readonly WebSocket?: SocketClass;
  readonly timing?: Readonly<typeof TIMING>;
}

/** @returns ok: the test got to its end, and all it knows of on the channel is taken back */
export async function runTest({ say, ask, signal }: Person, { clientId, noteFile, fetch = globalThis.fetch, WebSocket = globalThis.WebSocket, timing = TIMING }: TestConfig): Promise<{ ok: boolean; result: string }> {
  const twitch = createTwitch({ clientId, fetch });
  const note = openNote(noteFile);
  const facts: Facts = {
    first: null, burst: null, sentence: null, roles: {}, spellings: [], wasSlow: false,
    isVisible: null, notice: '', isNoticeFine: null, laterNotice: '', cleanUp: 'nothing was added to the channel.',
  };
  const ids = new Set<string>(); // blocked terms that count as the test's
  const openRoles = new Set<string>(); // commands the streamer still has to type
  let seen: readonly Seen[] = [];
  let others = 0; // messages caught by the test's words that the test did not ask for
  const requested = new Set<string>(); // every text the test asked someone to type
  let viewer: Viewer | null = null;
  let link: Link | null = null;
  let before: readonly Term[] | null = null;
  let isMine = false; // true once we know the note is about this channel

  // Wait for something, for at most `ms`. Stopping, or a lost permission, ends the wait at once.
  async function until(check: () => boolean, ms: number): Promise<boolean> {
    for (const end = Date.now() + ms; ;) {
      signal.throwIfAborted();
      if (link?.error) throw link.error;
      if (check()) return true;
      if (Date.now() >= end) return false;
      await delay(LOOK_EVERY_MS);
    }
  }
  const pause = (ms: number): Promise<boolean> => until(() => false, ms);
  async function yesNo(question: string): Promise<boolean | null> {
    for (;;) {
      const answer = simple(await ask(`${question} (y or n, Enter to skip) `));
      if (!answer) return null;
      if ('yes'.startsWith(answer)) return true;
      if ('no'.startsWith(answer)) return false;
    }
  }

  function onEvent(metadata: unknown, event: unknown): void {
    const isHeld = at(metadata, 'subscription_type') === HOLD_EVENT;
    const userId = String(at(event, isHeld ? 'user_id' : 'chatter_user_id'));
    const text = String(at(expected(at(event, 'message'), 'a message in what Twitch sent'), 'text'));
    const isTest = (userId === twitch.user.id || userId === viewer?.id) && requested.has(simple(text));
    const isOurs = isHeld && at(event, 'reason') === 'blocked_term' && listAt(event, 'blocked_term', 'terms_found').some((term) => ids.has(String(at(term, 'term_id'))));
    if (isHeld && isTest && note.value) note.save({ held: [...note.value.held, String(at(event, 'message_id'))] });
    else if (isOurs) others++;
    seen = [...seen, {
      isHeld, isOurs, userId, text,
      name: textAt(event, isHeld ? 'user_name' : 'chatter_user_name'),
      login: textAt(event, 'chatter_user_login'),
      badges: listAt(event, 'badges').map((badge) => String(at(badge, 'set_id'))),
      order: seen.length,
      // Both times are Twitch's own, so a wrong clock on this computer does not matter.
      tookMs: Math.max(0, Date.parse(String(at(metadata, 'message_timestamp'))) - Date.parse(String(at(event, 'held_at')))),
    }];
  }

  /** Have the streamer type some messages and see where each one turns up. Null when skipped. */
  async function send(who: 'anyone' | 'viewer' | 'streamer', messages: readonly string[], title: string): Promise<readonly Typed[] | null> {
    const isSecond = who !== 'streamer';
    const name = isSecond ? viewer?.name : twitch.login;
    const connection = expected(link, 'a connection to Twitch');
    messages.forEach((text) => requested.add(simple(text)));
    for (;;) {
      if (!await until(() => connection.isUp, RECONNECT_WAIT_MS)) throw new Error('The connection to Twitch did not come back.');
      const start = seen.length;
      const { drops } = connection;
      const find = (text: string, isHeld: boolean): Seen | null => seen.slice(start).find((item) => item.isHeld === isHeld && isSame(item.text, text) && (!viewer || item.userId === (isSecond ? viewer : twitch.user).id)) ?? null;
      const hasArrived = (text: string): boolean => Boolean(find(text, true) || find(text, false));
      const isComplete = (): boolean => connection.drops !== drops || messages.every(hasArrived);
      say(`\n${title}\nType this in your channel's chat with your ${isSecond ? 'SECOND' : 'STREAMING'} account${name ? ` (${name})` : ''}${messages.length > 1 ? ', one after the other as separate messages' : ''}:\n\n${messages.map((text) => `      ${text}`).join('\n')}\n`);
      while (!await until(isComplete, timing.arriveMs)) {
        const waiting = messages.filter((text) => !hasArrived(text));
        const answer = simple(await ask(`Still waiting for: ${waiting.join(', ')}. Twitch can refuse the same message twice within 30 seconds.\nEnter = keep waiting, x = I sent it and it never arrived, s = skip this part: `));
        if (answer === 's') return null;
        if (answer === 'x') break;
      }
      if (connection.drops === drops) await until(() => connection.drops !== drops, timing.settleMs); // could still show up in chat as well
      if (connection.drops === drops) {
        const results = messages.map((text) => ({ text, held: find(text, true), chat: find(text, false) }));
        say(results.map((item) => `  -> ${whereItWent(item)}`).join('\n'));
        return results;
      }
      say('The connection to Twitch dropped, so that try does not count. Once more, please.');
    }
  }

  async function findViewer(): Promise<Viewer> {
    for (;;) {
      const hello = `hello ${1000 + Math.floor(Math.random() * 9000)}`;
      const sent = await send('anyone', [hello], 'First, a normal message, to check that I can read your chat.');
      const message = sent?.[0]?.chat;
      if (!message) throw new Error('I need one normal message from a second account before I can test anything. If chat refuses it, check whether your chat is for followers or subscribers only.');
      if (message.userId === twitch.user.id) { say('That came from your streaming account. Use the second one.'); continue; }
      const role = message.badges.find((badge) => badge === 'vip' || MODERATOR_BADGES.includes(badge));
      if (role) { say(`That account is a ${role === 'vip' ? 'VIP' : 'moderator'} on your channel. Use one that is a plain viewer, or take the role away first.`); continue; }
      return { id: message.userId, name: message.name, login: message.login };
    }
  }

  function useExisting(text: string, id: string): false {
    ids.add(id);
    say(`"${text}" is already in your blocked terms. I use it as it is and will not remove it. If it is set to Private, the app gets nothing for it.`);
    return false;
  }

  /** Whether it is the test's own: false when the channel had it already. */
  async function addTerm(text: string): Promise<boolean> {
    for (let tries = 1; ; tries++) {
      signal.throwIfAborted();
      const listed = await twitch.listTerms(); // read right before adding: a moderator may have added it meanwhile
      const existing = listed.find((term) => isSame(term.text, text));
      if (existing) return useExisting(text, existing.id);
      const { terms } = note.kept;
      const asked: AskedTerm = { text, askedAt: twitch.clock, id: null };
      note.save({ terms: [...terms, asked] }); // on disk before Twitch is asked
      const reply = await twitch.addTerm(text);
      const id = textAt(reply.body, 'data', 0, 'id');
      if (reply.ok && id) {
        const isNew = !listed.some((term) => term.id === id); // Twitch answers an existing term if it finds them alike
        note.save({ terms: isNew ? [...terms, { ...asked, id }] : terms });
        if (!isNew) return useExisting(text, id);
        ids.add(id);
        return true;
      }
      if (reply.status < 500) note.save({ terms }); // a clear no: nothing was added
      if (tries === TRIES || ![400, 409].includes(reply.status)) throw refused(`to block "${text}"`, reply);
      await pause(timing.retryMs); // Twitch documents 400 and 409 for "busy, please retry"
    }
  }

  async function tryRole(role: 'vip' | 'mod', badges: readonly string[], vote: string): Promise<MaybeTyped> {
    const login = viewer?.login;
    const command = `/${role} ${login}`;
    const undo = `/un${role} ${login}`;
    const label = role === 'mod' ? 'a moderator' : 'a VIP';
    const answer = await ask(`\nNow the same as ${label}. With your streaming account, type ${command} in chat.\nPress Enter when Twitch confirms it, or type s to skip: `);
    if (simple(answer) === 's') return null;
    openRoles.add(undo);
    const sent = await send('viewer', [`hello as ${label}`, vote], `As ${label}:`);
    await ask(`Now take the role away: type ${undo} with your streaming account, then press Enter: `);
    openRoles.delete(undo);
    if (!sent) return null;
    const hasRole = sent[0]?.chat?.badges.some((badge) => badges.includes(badge));
    if (!hasRole) say(`Twitch did not show that account as ${label}, so this part does not count.`);
    return hasRole ? sent[1] : null;
  }

  async function trySpellings(isRockOurs: boolean): Promise<void> {
    if (!isRockOurs) return say('"!rock" is your own term, so I do not try other spellings of it.');
    say('\nA plain "rock" is caught too. I will try other spellings of the term.');
    for (const term of OTHER_SPELLINGS) {
      const last = note.kept.terms.find(({ text }) => text === '!rock' || OTHER_SPELLINGS.includes(text));
      if (last) {
        await twitch.removeTerm(expected(last.id, 'the id of a word this test added'));
        note.save({ terms: note.kept.terms.filter((entry) => entry !== last) });
      }
      if (!await addTerm(term)) return;
      await pause(timing.takeEffectMs);
      const sent = await send('viewer', ['!rock', `they really rock ${facts.spellings.length + 1}`], `With the term written as "${term}":`);
      if (!sent) return;
      const [vote, sentence] = sent;
      const works = Boolean(vote?.held && !vote.chat && !sentence?.held && sentence?.chat);
      facts.spellings = [...facts.spellings, { term, works }];
      if (works) return;
    }
  }

  async function steps(): Promise<void> {
    await ask([
      'This tests whether Twitch can keep votes out of your chat. It takes about 10 minutes.',
      '',
      '- You need a second Twitch account that is a plain viewer on your channel, signed in on your phone or in a private window.',
      '- You do not have to be live, and it is better if you are not.',
      '- Close streamDaddy first if it is running.',
      `- It adds ${VOTES.join(', ')} to your channel's blocked terms and removes them at the end. Press Ctrl+C to stop at any time; it cleans up then too.`,
      ...(note.value ? ['', 'The last run did not finish cleaning up. I will do that first. If another copy of this test is still running, stop that one.'] : []),
      '',
      'Press Enter to start: ',
    ].join('\n'));
    signal.throwIfAborted();
    await twitch.signIn(say, pause);
    if (!await yesNo(`\nSigned in as ${twitch.login}. Is that your streaming channel?`)) throw new Error('Then sign in to Twitch as the streamer in that browser, and start the test again. Nothing was changed.');
    if (note.value && note.value.channel !== twitch.user.id) throw new Error('The last run was on another channel and left words there. Start again and sign in as that channel first.');
    isMine = true;
    if (note.value) { await cleanUp(twitch, note, say); say(`The words of the last run are gone, and so are the held messages it knew of. One that was held after it stopped may still be in ${QUEUE}.`); }

    before = await twitch.listTerms();
    link = listen(twitch, WebSocket, timing.reconnectMs, onEvent);
    viewer = await findViewer();
    note.begin(twitch.user.id);
    const isRockOurs = await addTerm('!rock');
    await addTerm('!paper');
    await addTerm('!scissors');
    say('\nThe three words are on. Messages with them should now be held.');
    await pause(timing.takeEffectMs);

    facts.first = await send('viewer', ['!rock'], 'A vote:');
    if (facts.first?.[0]?.chat) {
      say('That one showed in chat. A new word may need a moment, so one more try.');
      await pause(timing.takeEffectMs);
      const second = await send('viewer', ['!rock'], 'The same vote again:');
      if (second) { facts.wasSlow = !second[0]?.chat; facts.first = second; }
    }
    if (facts.first) {
      facts.isVisible = await yesNo(`Look at your chat from the second account, or signed out in a private window: https://www.twitch.tv/popout/${twitch.login}/chat\nCan you see !rock there as a normal chat message? A notice that it is being held does not count.`);
      facts.notice = (await ask('What did Twitch show the second account after it sent !rock? Type it in your own words (Enter to skip): ')).trim();
      if (facts.notice) facts.isNoticeFine = await yesNo('Would that be all right for your viewers?');
    }
    facts.sentence = (await send('viewer', ['this band will rock tonight'], 'A normal sentence with the word in it:'))?.[0];
    facts.burst = await send('viewer', VOTES, 'A viewer who keeps changing their mind. Type these quickly:');
    facts.roles.streamer = (await send('streamer', ['!paper'], 'Your own vote:'))?.[0];
    facts.roles.vip = await tryRole('vip', ['vip'], '!scissors');
    facts.roles.moderator = await tryRole('mod', MODERATOR_BADGES, '!paper');
    if (facts.sentence?.held?.isOurs) await trySpellings(isRockOurs);

    for (const id of note.kept.held) await twitch.deny(id);
    if (facts.notice) facts.laterNotice = (await ask('\nI cleared the held messages without publishing them. Did the second account see anything new? Type it (Enter for nothing): ')).trim();
  }

  // How long the clean-up listens on once the words are gone. A message can be held until the removal takes effect, and
  // the notice of it takes a moment: the steps above allow Twitch these two times for the same two things. Twitch
  // documents no longest delay and has no list of held messages, so no wait can prove that the queue is empty.
  const listenMs = timing.takeEffectMs + timing.settleMs;
  let listened: Promise<void> | undefined; // another try does not wait again
  async function listenOn(): Promise<void> {
    say(`\nThe test's words are gone. I listen ${seconds(listenMs)} more, in case Twitch is late to tell me about a held message.`);
    await delay(listenMs);
  }
  function aboutHeld(): string {
    const heardAll = link?.isUp && !link.drops && !link.error; // Twitch does not repeat what a lost connection missed
    if (!heardAll) return `I was not listening to Twitch all the time, so a held test message may be left. Look in ${QUEUE}.`;
    return `Every held test message I was told of within ${seconds(listenMs)} after that is cleared. Twitch can be later than that, so look once in ${QUEUE}.`;
  }

  async function finish(): Promise<void> {
    const atStart = before;
    const added = note.value?.terms.map(({ text }) => text) ?? [];
    for (let tries = 1; isMine && note.value; tries++) {
      try {
        const after = await cleanUp(twitch, note, say, link ? () => listened ??= listenOn() : undefined);
        const isSameList = atStart && after.length === atStart.length && after.every((term) => atStart.some(({ id }) => id === term.id));
        facts.cleanUp = `the test's words are gone${isSameList ? ' and the list of blocked terms is as it was.' : '. The list of blocked terms changed in another way meanwhile.'} ${aboutHeld()}`;
        const extra = atStart ? after.filter((term) => !atStart.some(({ id }) => id === term.id)) : [];
        if (extra.length) say(`New in your blocked terms, not added by me: ${extra.map((term) => `"${term.text}"`).join(', ')}. Remove them if you do not want them.`);
      } catch (error) {
        if (tries < TRIES) { await delay(timing.retryMs); continue; }
        const isWordLeft = Boolean(note.value?.terms.length);
        facts.cleanUp = `NOT DONE. ${isWordLeft ? 'Words are still blocked, and' : "The test's words are gone, but"} held test messages may still be in ${QUEUE}.`;
        const words = isWordLeft ? `\nMay still be in your blocked terms: ${added.join(', ')}. By hand: Creator Dashboard, Settings, Moderation, Blocked terms and phrases.` : '';
        say(`\nThe clean-up did not work: ${messageOf(error)}${words}\nHeld test messages may still be in ${QUEUE}. Deny them there.\nOr start this test again: it takes back what it knows of first.`);
        break;
      }
    }
    link?.close();
    if (twitch.isSignedIn) {
      await twitch.signOut().catch(() => say('Twitch did not confirm that the sign-in of this test was cancelled. It is not saved anywhere and runs out by itself.'));
    }
    if (others) say(`\n${others} other message${others > 1 ? 's' : ''} had one of the test's words and ${others > 1 ? 'are' : 'is'} waiting in your AutoMod queue. You decide there.`);
    if (openRoles.size) say(`\nStill to do, with your streaming account: ${[...openRoles].join(', ')}`);
  }

  let failure: unknown = null;
  try { await steps(); } catch (error) { failure = error; }
  if (failure) say(`\n${messageOf(failure)}`);
  await finish();

  const names = (): readonly string[] => [twitch.login, viewer?.login, viewer?.name].filter((name): name is string => Boolean(name));
  const hideNames = (text: string): string => names().reduce((clean, name) => clean.replace(new RegExp(name, 'gi'), '(name)'), text);
  const result = describe(facts, hideNames);
  if (isMine) say(`\nCopy from here:\n\n${result}\n`);
  return { ok: !failure && !note.value, result };
}

export async function main({ clientId = process.env.TWITCH_CLIENT_ID?.trim() || DEFAULT_TWITCH_CLIENT_ID, ...deps }: Partial<Omit<TestConfig, 'noteFile'>> = {}): Promise<void> {
  const stopping = new AbortController();
  const { signal } = stopping;
  const say = (text: string): void => { process.stdout.write(`${text}\n`); };
  const stop = (why: string): void => {
    if (signal.aborted) return say('\nStill cleaning up. One moment.');
    stopping.abort(new Error(why));
  };
  const onSignal = (): void => stop('Stopped. Cleaning up...');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  prompt.on('SIGINT', onSignal);
  prompt.on('close', () => { if (!signal.aborted) onSignal(); });
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, onSignal);
  process.stdout.on('error', () => {}); // the window is gone; the clean-up still has to finish

  const ask = async (question: string): Promise<string> => {
    signal.throwIfAborted();
    const idle = AbortSignal.timeout(IDLE_MS);
    try {
      return await prompt.question(question, { signal: AbortSignal.any([signal, idle]) });
    } catch (error) {
      if (idle.aborted) stop('Nobody answered for 10 minutes, so I stopped. Cleaning up...');
      throw signal.reason ?? error;
    }
  };
  try {
    const { ok } = await runTest({ say, ask, signal }, { clientId, noteFile: join(userSettingsDir(), NOTE_NAME), ...deps });
    process.exitCode = ok ? 0 : 1;
  } finally {
    prompt.removeAllListeners('close');
    prompt.close();
    for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.off(name, onSignal);
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    process.stderr.write(`${messageOf(error)}\n`);
    process.exitCode = 1;
  });
}

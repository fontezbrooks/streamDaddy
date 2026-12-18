// A local stand-in for Twitch's sign-in and chat endpoints, for tests and for
// trying the Connect Twitch button with no Twitch app. It follows the request
// and response shapes in Twitch's docs (device code flow, refresh, validate,
// revoke). Where the docs are silent the fake guesses, and says so below.
//
//   npm run fake-twitch     starts the game wired to this fake
import http from 'node:http';
import { at, expected, textAt } from '../read.ts';
import type { RequestOptions, Socket } from '../types.ts';

const SCOPE = 'user:read:chat';
const ACCESS_TOKEN_SECONDS = 4 * 60 * 60;
const KEEPALIVE_MS = 5_000;
const HOLD_EVENT = 'automod.message.hold';
const MANAGE_AUTOMOD = 'moderator:manage:automod';
const MANAGE_TERMS = 'moderator:manage:blocked_terms';
const PAGE_SIZE = 20;

// Twitch's guide: a term matches when all its words are in the message, in any order, in any
// case, and * stands for the rest of a word. https://dev.twitch.tv/docs/chat/moderation/
// Guess: the docs do not say whether "!rock" also matches "rock". `ignoresPunctuation` tries both.
function termMatches(term: string, text: string, ignoresPunctuation: boolean): boolean {
  const clean = (word: string): string => (ignoresPunctuation ? word.replace(/[^\p{L}\p{N}*]/gu, '') : word);
  const words = (value: string): string[] => value.toLowerCase().split(/\s+/).map(clean).filter(Boolean);
  const said = words(text);
  return words(term).every((wanted) => said.some((word) => {
    const core = wanted.replaceAll('*', '');
    if (wanted.startsWith('*') && wanted.endsWith('*')) return word.includes(core);
    if (wanted.startsWith('*')) return word.endsWith(core);
    if (wanted.endsWith('*')) return word.startsWith(core);
    return word === core;
  }));
}

/** What a request carries in its address and its body. A body of JSON can hold anything. */
type Params = Readonly<Record<string, unknown>>;
type Answer = readonly [status: number, body: object | null];
/** A sign-in that was started. `scopes` is missing when none were asked for. */
interface Device { readonly userCode: string; state: 'pending' | 'approved' | 'denied' | 'expired' | 'used'; readonly scopes: readonly string[] | undefined }
/** A blocked term of the channel. `isPrivate` is never shown by Twitch. */
export interface FakeTerm {
  readonly broadcaster_id: string;
  readonly moderator_id: string;
  readonly id: string;
  readonly text: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly expires_at: string | null;
  readonly isPrivate?: boolean;
}
/** Who types. `badges` are the names of their badges, such as 'vip'. */
export interface FakeViewer { readonly id: string; readonly name: string; readonly badges?: readonly string[] }
/** One connection, seen from Twitch's side. */
export interface FakeSocket extends Socket {
  readonly id: string;
  /** What this connection subscribed to. */
  readonly types: Set<string>;
  readonly closed: boolean;
  receive(frame: unknown): void;
  /** Twitch asks to continue on another connection. */
  move(): void;
  /** The network went away. */
  drop(): void;
}

export interface FakeTwitch {
  readonly url: string;
  clientId: string;
  readonly user: { readonly login: string; readonly user_id: string };
  /** Every request, in order. */
  readonly requests: { readonly path: string; readonly params: Params; readonly token: string }[];
  /** Under the device code. */
  readonly devices: Map<string, Device>;
  /** Under the token: the seconds left. */
  readonly accessTokens: Map<string, number>;
  readonly refreshTokens: Set<string>;
  readonly sockets: FakeSocket[];
  /** true: every request answers 503 */
  down: boolean;
  /** Under an access or refresh token: its scopes, when not just reading chat. */
  readonly grants: Map<string, readonly string[]>;
  /** The channel's blocked terms, the newest first. */
  terms: readonly FakeTerm[];
  /** Under the message id: 'held', 'ALLOW' or 'DENY'. */
  readonly held: Map<string, string>;
  /** Given the term. true: "!rock" also catches "rock" */
  ignoresPunctuation: (term: string) => boolean;
  /** Badge names whose messages are never held, such as 'vip'. */
  exempt: readonly string[];
  /** Act as the streamer on twitch.tv/activate. */
  approve(): void;
  deny(): void;
  expireCode(): void;
  /** The 4 hours ran out. */
  expireAccess(): void;
  /** The streamer pressed Disconnect in their Twitch settings, or 30 days passed. */
  revokeAll(): void;
  chat(text: string, name?: string): void;
  addTerm(text: string, more?: Partial<FakeTerm>): FakeTerm;
  /** Someone types in the channel's chat. A public blocked term holds it and tells the app; a private one only holds it. */
  type(text: string, viewer: FakeViewer): void;
  /** Give this to the code under test in place of fetch: Twitch's hosts lead here. */
  fetch(url: string | URL, options?: RequestOptions): Promise<Response>;
  /** Give this to the adapter in place of WebSocket: it welcomes, then sends keepalives. */
  readonly WebSocket: new (url: string) => FakeSocket;
  close(): void;
}

export async function startFakeTwitch({ interval = 5 }: { readonly interval?: number } = {}): Promise<FakeTwitch> {
  const server = http.createServer();
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const url = `http://127.0.0.1:${at(server.address(), 'port')}`;
  let counter = 0;

  class FakeEventSub implements FakeSocket {
    onmessage: ((message: { readonly data: unknown }) => void) | undefined;
    onclose: (() => void) | undefined;
    onerror: (() => void) | undefined;
    closed = false;
    readonly id: string;
    readonly types: Set<string>;
    readonly beat: NodeJS.Timeout;
    constructor(address: string) {
      const moved = fake.sockets.find((socket) => address.endsWith(socket.id));
      fake.sockets.push(this);
      this.id = `fake-session-${++counter}`;
      this.types = new Set(moved?.types); // a move keeps what the connection subscribed to
      setImmediate(() => this.receive({ metadata: { message_type: 'session_welcome' }, payload: { session: { id: this.id, keepalive_timeout_seconds: 10 } } }));
      this.beat = setInterval(() => this.receive({ metadata: { message_type: 'session_keepalive' }, payload: {} }), KEEPALIVE_MS);
      this.beat.unref();
    }
    receive(frame: unknown): void { if (!this.closed) this.onmessage?.({ data: JSON.stringify(frame) }); }
    close(): void { this.closed = true; clearInterval(this.beat); }
    move(): void { this.receive({ metadata: { message_type: 'session_reconnect' }, payload: { session: { id: this.id, reconnect_url: `wss://fake/ws?session=${this.id}` } } }); }
    drop(): void { this.close(); this.onclose?.(); }
  }

  const fake: FakeTwitch = {
    url,
    clientId: 'fake-client-id',
    user: { login: 'fakestreamer', user_id: '4242' },
    requests: [],
    devices: new Map(),
    accessTokens: new Map(),
    refreshTokens: new Set(),
    sockets: [],
    down: false,
    grants: new Map(),
    terms: [],
    held: new Map(),
    ignoresPunctuation: () => false,
    exempt: [],
    approve() { for (const device of fake.devices.values()) if (device.state === 'pending') device.state = 'approved'; },
    deny() { for (const device of fake.devices.values()) if (device.state === 'pending') device.state = 'denied'; },
    expireCode() { for (const device of fake.devices.values()) if (device.state === 'pending') device.state = 'expired'; },
    expireAccess() { fake.accessTokens.clear(); },
    revokeAll() { fake.accessTokens.clear(); fake.refreshTokens.clear(); },
    chat(text, name = 'FakeViewer') {
      const frame = {
        metadata: { message_type: 'notification', subscription_type: 'channel.chat.message' },
        payload: { event: { chatter_user_id: `fake-${name.toLowerCase()}`, chatter_user_name: name, message: { text } } },
      };
      for (const socket of fake.sockets) socket.receive(frame);
    },
    addTerm(text, more = {}) {
      const now = new Date().toISOString();
      const term: FakeTerm = { broadcaster_id: fake.user.user_id, moderator_id: fake.user.user_id, id: `fake-term-${++counter}`, text, created_at: now, updated_at: now, expires_at: null, ...more };
      fake.terms = [term, ...fake.terms];
      return term;
    },
    type(text, { id, name, badges = [] }) {
      const isExempt = badges.some((badge) => fake.exempt.includes(badge));
      const found = isExempt ? [] : fake.terms.filter((term) => termMatches(term.text, text, fake.ignoresPunctuation(term.text)));
      const messageId = `fake-message-${++counter}`;
      const message = { text, fragments: [{ type: 'text', text, emote: null, cheermote: null }] };
      const send = (type: string, event: object): void => {
        const frame = { metadata: { message_type: 'notification', subscription_type: type, message_timestamp: new Date().toISOString() }, payload: { event } };
        for (const socket of fake.sockets) if (socket.types.has(type)) socket.receive(frame);
      };
      if (!found.length) {
        send('channel.chat.message', { chatter_user_id: id, chatter_user_login: name.toLowerCase(), chatter_user_name: name, message_id: messageId, message, badges: badges.map((badge) => ({ set_id: badge, id: '1', info: '' })) });
        return;
      }
      fake.held.set(messageId, 'held');
      if (found.some((term) => term.isPrivate)) return;
      send(HOLD_EVENT, {
        broadcaster_user_id: fake.user.user_id, user_id: id, user_login: name.toLowerCase(), user_name: name, message_id: messageId, message,
        reason: 'blocked_term', automod: null, held_at: new Date().toISOString(),
        blocked_term: { terms_found: found.map((term) => ({ term_id: term.id, owner_broadcaster_user_id: fake.user.user_id, boundary: { start_pos: 0, end_pos: text.length - 1 } })) },
      });
    },
    fetch: (wanted, options) => fetch(String(wanted).replace(/^https:\/\/(id|api)\.twitch\.tv/, url), options),
    WebSocket: FakeEventSub,
    close() { for (const socket of fake.sockets) socket.close(); server.close(); server.closeAllConnections(); },
  };

  const scopesOf = (token: string): readonly string[] => fake.grants.get(token) ?? [SCOPE];
  // Answers the error Twitch documents when the token or its permission is missing.
  const lacks = (token: string, scope: string): Answer | null => {
    if (!fake.accessTokens.has(token)) return bad('Invalid OAuth token', 401);
    return scopesOf(token).includes(scope) ? null : bad(`Missing scope: ${scope}`, 401);
  };
  const shown = ({ isPrivate, ...term }: FakeTerm): object => term;

  const issue = (scopes: readonly string[] = [SCOPE]): object => {
    const pair = { access: `fake-access-${++counter}`, refresh: `fake-refresh-${counter}` };
    fake.accessTokens.set(pair.access, ACCESS_TOKEN_SECONDS);
    fake.refreshTokens.add(pair.refresh);
    for (const token of Object.values(pair)) fake.grants.set(token, scopes);
    return { access_token: pair.access, refresh_token: pair.refresh, expires_in: ACCESS_TOKEN_SECONDS, scope: scopes, token_type: 'bearer' };
  };
  const bad = (message: string, status = 400): Answer => [status, { status, message }];

  const routes: Readonly<Record<string, (request: { readonly params: Params; readonly token: string }) => Answer>> = {
    'POST /oauth2/device': ({ params }) => {
      if (params.client_id !== fake.clientId) return bad('invalid client');
      const userCode = `FAKE${String(++counter).padStart(4, '0')}`;
      const deviceCode = `fake-device-${counter}`;
      fake.devices.set(deviceCode, { userCode, state: 'pending', scopes: textAt(params, 'scopes')?.split(' ') });
      return [200, { device_code: deviceCode, expires_in: 1800, interval, user_code: userCode, verification_uri: `https://www.twitch.tv/activate?public=true&device-code=${userCode}` }];
    },
    'POST /oauth2/token': ({ params }) => {
      if (params.client_id !== fake.clientId) return bad('invalid client');
      if (params.grant_type === 'refresh_token') {
        // One-time use: the old refresh token dies here, as the docs describe for Public apps.
        const used = String(params.refresh_token);
        if (!fake.refreshTokens.delete(used)) return [400, { error: 'Bad Request', status: 400, message: 'Invalid refresh token' }];
        return [200, issue(scopesOf(used))];
      }
      if (params.grant_type !== 'urn:ietf:params:oauth:grant-type:device_code') return bad('invalid grant type');
      const device = fake.devices.get(String(params.device_code));
      if (device?.state === 'pending') return bad('authorization_pending');
      // Guess: Twitch's docs do not show its answer for a refused sign-in. This is the OAuth standard's name.
      if (device?.state === 'denied') return bad('access_denied');
      if (device?.state !== 'approved') return bad('invalid device code');
      device.state = 'used';
      return [200, issue(device.scopes)];
    },
    'GET /oauth2/validate': ({ token }) => {
      if (!fake.accessTokens.has(token)) return bad('invalid access token', 401);
      return [200, { client_id: fake.clientId, ...fake.user, scopes: scopesOf(token), expires_in: fake.accessTokens.get(token) }];
    },
    'POST /oauth2/revoke': ({ params }) => (fake.accessTokens.delete(String(params.token)) ? [200, null] : bad('Invalid token')),
    'GET /helix/users': ({ params }) => [200, { data: [{ id: '9999', login: params.login }] }],
    'POST /helix/eventsub/subscriptions': ({ params, token }) => {
      const problem = lacks(token, params.type === HOLD_EVENT ? MANAGE_AUTOMOD : SCOPE);
      if (problem) return problem;
      fake.sockets.find((socket) => socket.id === at(params, 'transport', 'session_id'))?.types.add(String(params.type));
      return [202, { data: [{ id: 'fake-sub' }] }];
    },
    'GET /helix/moderation/blocked_terms': ({ params, token }) => {
      const start = Number(params.after ?? 0);
      const size = Number(params.first ?? PAGE_SIZE);
      const page = fake.terms.slice(start, start + size);
      // As documented: a full page has a cursor even when nothing is left.
      return lacks(token, MANAGE_TERMS) ?? [200, { data: page.map(shown), pagination: page.length === size ? { cursor: String(start + size) } : {} }];
    },
    'POST /helix/moderation/blocked_terms': ({ params, token }) => {
      // "If the blocked term already exists, the response contains the existing blocked term."
      // Guess: if punctuation does not count, "rock" and "!rock" are the same term here too.
      const bare = (term = ''): string => (fake.ignoresPunctuation(term) ? term.replace(/[^\p{L}\p{N}*]/gu, '') : term).toLowerCase();
      const text = textAt(params, 'text');
      const existing = fake.terms.find((term) => bare(term.text) === bare(text));
      return lacks(token, MANAGE_TERMS) ?? (text ? [200, { data: [shown(existing ?? fake.addTerm(text))] }] : bad('The text field is required.'));
    },
    'DELETE /helix/moderation/blocked_terms': ({ params, token }) => {
      const problem = lacks(token, MANAGE_TERMS);
      if (problem) return problem;
      fake.terms = fake.terms.filter((term) => term.id !== params.id);
      return [204, null];
    },
    'POST /helix/moderation/automod/message': ({ params, token }) => {
      const problem = lacks(token, MANAGE_AUTOMOD);
      if (problem) return problem;
      const message = String(params.msg_id);
      if (!fake.held.has(message)) return bad('The message was not found.', 404);
      if (fake.held.get(message) !== 'held') return bad('The message was already allowed or denied.');
      fake.held.set(message, String(params.action));
      return [204, null];
    },
    // Buttons for a person trying the fake by hand.
    'GET /fake/approve': () => { fake.approve(); return [200, { done: 'approved' }]; },
    'GET /fake/deny': () => { fake.deny(); return [200, { done: 'denied' }]; },
    'GET /fake/expire-code': () => { fake.expireCode(); return [200, { done: 'code expired' }]; },
    'GET /fake/expire-access': () => { fake.expireAccess(); return [200, { done: 'access token expired' }]; },
    'GET /fake/revoke': () => { fake.revokeAll(); return [200, { done: 'sign-in revoked' }]; },
    'GET /fake/chat': ({ params }) => { fake.chat(textAt(params, 'text') ?? '!join', textAt(params, 'name')); return [200, { done: 'sent' }]; },
  };

  server.on('request', async (req, res) => {
    const address = new URL(expected(req.url, 'the address of a request'), 'http://fake');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const isJson = /json/.test(req.headers['content-type'] ?? '');
    const isForm = /x-www-form-urlencoded/.test(req.headers['content-type'] ?? '');
    const sent: unknown = isJson && raw ? JSON.parse(raw) : {};
    const params: Params = Object.assign({}, Object.fromEntries(address.searchParams), isForm ? Object.fromEntries(new URLSearchParams(raw)) : {}, sent);
    const token = (req.headers.authorization ?? '').replace(/^(OAuth|Bearer) /, '');
    fake.requests.push({ path: address.pathname, params, token });
    const route = routes[`${req.method} ${address.pathname}`];
    const [status, body]: Answer = fake.down ? [503, { message: 'service unavailable' }] : route ? route({ params, token }) : bad('not found', 404);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(body ? JSON.stringify(body) : '');
  });
  return fake;
}

if (import.meta.main) {
  const { prepare } = await import('../prepare.ts');
  const { createApp } = await import('../server.ts');
  const { createTwitchAuth } = await import('../twitch-auth.ts');
  const { createTwitchAdapter } = await import('../adapters/twitch.ts');
  prepare();
  const fake = await startFakeTwitch();
  const deps = { fetch: fake.fetch, WebSocket: fake.WebSocket };
  const auth = createTwitchAuth({ clientId: fake.clientId, tokenFile: new URL('../../.twitch-tokens.fake.json', import.meta.url) }, deps);
  const app = createApp({ twitch: { auth, adapter: createTwitchAdapter({ tokens: auth.tokens }, deps) } });
  await app.listen(Number(process.env.PORT) || 4748);
  process.stdout.write([
    'streamDaddy is running against a FAKE Twitch. Nothing here talks to the real Twitch.',
    `  Open this:         http://127.0.0.1:${app.port}/`,
    '  Press Connect Twitch there, or on either dashboard, then open one of these in a browser:',
    `  Approve sign-in:   ${fake.url}/fake/approve`,
    `  Refuse sign-in:    ${fake.url}/fake/deny`,
    `  Let the code expire: ${fake.url}/fake/expire-code`,
    `  Send "!join":      ${fake.url}/fake/chat?name=Viewer1`,
    `  4 hours pass:      ${fake.url}/fake/expire-access   (refreshes at the next check)`,
    `  Revoke sign-in:    ${fake.url}/fake/revoke`,
    '',
  ].join('\n'));
}

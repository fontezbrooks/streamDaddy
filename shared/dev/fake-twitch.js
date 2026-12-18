// A local stand-in for Twitch's sign-in and chat endpoints, for tests and for
// trying the Connect Twitch button with no Twitch app. It follows the request
// and response shapes in Twitch's docs (device code flow, refresh, validate,
// revoke). Where the docs are silent the fake guesses, and says so below.
//
//   npm run fake-twitch     starts the game wired to this fake
import http from 'node:http';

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
function termMatches(term, text, ignoresPunctuation) {
  const clean = (word) => (ignoresPunctuation ? word.replace(/[^\p{L}\p{N}*]/gu, '') : word);
  const words = (value) => value.toLowerCase().split(/\s+/).map(clean).filter(Boolean);
  const said = words(text);
  return words(term).every((wanted) => said.some((word) => {
    const core = wanted.replaceAll('*', '');
    if (wanted.startsWith('*') && wanted.endsWith('*')) return word.includes(core);
    if (wanted.startsWith('*')) return word.endsWith(core);
    if (wanted.endsWith('*')) return word.startsWith(core);
    return word === core;
  }));
}

export async function startFakeTwitch({ interval = 5 } = {}) {
  let counter = 0;
  const fake = {
    clientId: 'fake-client-id',
    user: { login: 'fakestreamer', user_id: '4242' },
    requests: [], // every request, in order: { path, params, token }
    devices: new Map(), // device_code -> { userCode, state }
    accessTokens: new Map(), // token -> seconds left
    refreshTokens: new Set(),
    sockets: [],
    down: false, // true: every request answers 503
    grants: new Map(), // access or refresh token -> its scopes, when not just reading chat
    terms: [], // the channel's blocked terms: { id, text, created_at, updated_at, expires_at }, plus isPrivate, which Twitch never shows
    held: new Map(), // message id -> 'held' | 'ALLOW' | 'DENY'
    ignoresPunctuation: () => false, // given the term; true: "!rock" also catches "rock"
    exempt: [], // badge names whose messages are never held, such as 'vip'
    /** Act as the streamer on twitch.tv/activate. */
    approve() { for (const device of fake.devices.values()) if (device.state === 'pending') device.state = 'approved'; },
    deny() { for (const device of fake.devices.values()) if (device.state === 'pending') device.state = 'denied'; },
    expireCode() { for (const device of fake.devices.values()) if (device.state === 'pending') device.state = 'expired'; },
    /** The 4 hours ran out. */
    expireAccess() { fake.accessTokens.clear(); },
    /** The streamer pressed Disconnect in their Twitch settings, or 30 days passed. */
    revokeAll() { fake.accessTokens.clear(); fake.refreshTokens.clear(); },
    chat(text, name = 'FakeViewer') {
      const frame = {
        metadata: { message_type: 'notification', subscription_type: 'channel.chat.message' },
        payload: { event: { chatter_user_id: `fake-${name.toLowerCase()}`, chatter_user_name: name, message: { text } } },
      };
      for (const socket of fake.sockets) socket.receive(frame);
    },
    addTerm(text, more = {}) {
      const at = new Date().toISOString();
      const term = { broadcaster_id: fake.user.user_id, moderator_id: fake.user.user_id, id: `fake-term-${++counter}`, text, created_at: at, updated_at: at, expires_at: null, ...more };
      fake.terms = [term, ...fake.terms];
      return term;
    },
    /** Someone types in the channel's chat. A public blocked term holds it and tells the app; a private one only holds it. */
    type(text, { id, name, badges = [] }) {
      const isExempt = badges.some((badge) => fake.exempt.includes(badge));
      const found = isExempt ? [] : fake.terms.filter((term) => termMatches(term.text, text, fake.ignoresPunctuation(term.text)));
      const messageId = `fake-message-${++counter}`;
      const message = { text, fragments: [{ type: 'text', text, emote: null, cheermote: null }] };
      const send = (type, event) => {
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
  };

  const scopesOf = (token) => fake.grants.get(token) ?? [SCOPE];
  // Answers the error Twitch documents when the token or its permission is missing.
  const lacks = (token, scope) => {
    if (!fake.accessTokens.has(token)) return bad('Invalid OAuth token', 401);
    return scopesOf(token).includes(scope) ? null : bad(`Missing scope: ${scope}`, 401);
  };
  const shown = ({ isPrivate, ...term }) => term;

  const issue = (scopes = [SCOPE]) => {
    const pair = { access: `fake-access-${++counter}`, refresh: `fake-refresh-${counter}` };
    fake.accessTokens.set(pair.access, ACCESS_TOKEN_SECONDS);
    fake.refreshTokens.add(pair.refresh);
    for (const token of Object.values(pair)) fake.grants.set(token, scopes);
    return { access_token: pair.access, refresh_token: pair.refresh, expires_in: ACCESS_TOKEN_SECONDS, scope: scopes, token_type: 'bearer' };
  };
  const bad = (message, status = 400) => [status, { status, message }];

  const routes = {
    'POST /oauth2/device': ({ params }) => {
      if (params.client_id !== fake.clientId) return bad('invalid client');
      const userCode = `FAKE${String(++counter).padStart(4, '0')}`;
      const deviceCode = `fake-device-${counter}`;
      fake.devices.set(deviceCode, { userCode, state: 'pending', scopes: params.scopes?.split(' ') });
      return [200, { device_code: deviceCode, expires_in: 1800, interval, user_code: userCode, verification_uri: `https://www.twitch.tv/activate?public=true&device-code=${userCode}` }];
    },
    'POST /oauth2/token': ({ params }) => {
      if (params.client_id !== fake.clientId) return bad('invalid client');
      if (params.grant_type === 'refresh_token') {
        // One-time use: the old refresh token dies here, as the docs describe for Public apps.
        if (!fake.refreshTokens.delete(params.refresh_token)) return [400, { error: 'Bad Request', status: 400, message: 'Invalid refresh token' }];
        return [200, issue(scopesOf(params.refresh_token))];
      }
      if (params.grant_type !== 'urn:ietf:params:oauth:grant-type:device_code') return bad('invalid grant type');
      const device = fake.devices.get(params.device_code);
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
    'POST /oauth2/revoke': ({ params }) => (fake.accessTokens.delete(params.token) ? [200, null] : bad('Invalid token')),
    'GET /helix/users': ({ params }) => [200, { data: [{ id: '9999', login: params.login }] }],
    'POST /helix/eventsub/subscriptions': ({ params, token }) => {
      const problem = lacks(token, params.type === HOLD_EVENT ? MANAGE_AUTOMOD : SCOPE);
      if (problem) return problem;
      fake.sockets.find((socket) => socket.id === params.transport?.session_id)?.types.add(params.type);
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
      const bare = (text = '') => (fake.ignoresPunctuation(text) ? text.replace(/[^\p{L}\p{N}*]/gu, '') : text).toLowerCase();
      const existing = fake.terms.find((term) => bare(term.text) === bare(params.text));
      return lacks(token, MANAGE_TERMS) ?? (params.text ? [200, { data: [shown(existing ?? fake.addTerm(params.text))] }] : bad('The text field is required.'));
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
      if (!fake.held.has(params.msg_id)) return bad('The message was not found.', 404);
      if (fake.held.get(params.msg_id) !== 'held') return bad('The message was already allowed or denied.');
      fake.held.set(params.msg_id, params.action);
      return [204, null];
    },
    // Buttons for a person trying the fake by hand.
    'GET /fake/approve': () => { fake.approve(); return [200, { done: 'approved' }]; },
    'GET /fake/deny': () => { fake.deny(); return [200, { done: 'denied' }]; },
    'GET /fake/expire-code': () => { fake.expireCode(); return [200, { done: 'code expired' }]; },
    'GET /fake/expire-access': () => { fake.expireAccess(); return [200, { done: 'access token expired' }]; },
    'GET /fake/revoke': () => { fake.revokeAll(); return [200, { done: 'sign-in revoked' }]; },
    'GET /fake/chat': ({ params }) => { fake.chat(params.text ?? '!join', params.name); return [200, { done: 'sent' }]; },
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fake');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const isJson = /json/.test(req.headers['content-type'] ?? '');
    const isForm = /x-www-form-urlencoded/.test(req.headers['content-type'] ?? '');
    const params = { ...Object.fromEntries(url.searchParams), ...(isForm ? Object.fromEntries(new URLSearchParams(raw)) : {}), ...(isJson && raw ? JSON.parse(raw) : {}) };
    const token = (req.headers.authorization ?? '').replace(/^(OAuth|Bearer) /, '');
    fake.requests.push({ path: url.pathname, params, token });
    const route = routes[`${req.method} ${url.pathname}`];
    const [status, body] = fake.down ? [503, { message: 'service unavailable' }] : route ? route({ params, token }) : bad('not found', 404);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(body ? JSON.stringify(body) : '');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  fake.url = `http://127.0.0.1:${server.address().port}`;
  fake.close = () => { for (const socket of fake.sockets) socket.close(); server.close(); server.closeAllConnections(); };

  /** Give this to the code under test in place of fetch: Twitch's hosts lead here. */
  fake.fetch = (url, init) => fetch(String(url).replace(/^https:\/\/(id|api)\.twitch\.tv/, fake.url), init);

  /** Give this to the adapter in place of WebSocket: it welcomes, then sends keepalives. */
  fake.WebSocket = class FakeEventSub {
    constructor(url) {
      const moved = fake.sockets.find((socket) => String(url).endsWith(socket.id));
      fake.sockets.push(this);
      this.id = `fake-session-${++counter}`;
      this.types = new Set(moved?.types); // what this connection subscribed to; a move keeps it
      setImmediate(() => this.receive({ metadata: { message_type: 'session_welcome' }, payload: { session: { id: this.id, keepalive_timeout_seconds: 10 } } }));
      this.beat = setInterval(() => this.receive({ metadata: { message_type: 'session_keepalive' }, payload: {} }), KEEPALIVE_MS);
      this.beat.unref();
    }
    receive(frame) { if (!this.closed) this.onmessage?.({ data: JSON.stringify(frame) }); }
    close() { this.closed = true; clearInterval(this.beat); }
    /** Twitch asks to continue on another connection. */
    move() { this.receive({ metadata: { message_type: 'session_reconnect' }, payload: { session: { id: this.id, reconnect_url: `wss://fake/ws?session=${this.id}` } } }); }
    /** The network went away. */
    drop() { this.close(); this.onclose?.(); }
  };
  return fake;
}

if (import.meta.main) {
  const { prepare } = await import('../prepare.ts');
  const { createApp } = await import('../server.js');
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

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
  };

  const issue = () => {
    const pair = { access: `fake-access-${++counter}`, refresh: `fake-refresh-${counter}` };
    fake.accessTokens.set(pair.access, ACCESS_TOKEN_SECONDS);
    fake.refreshTokens.add(pair.refresh);
    return { access_token: pair.access, refresh_token: pair.refresh, expires_in: ACCESS_TOKEN_SECONDS, scope: [SCOPE], token_type: 'bearer' };
  };
  const bad = (message, status = 400) => [status, { status, message }];

  const routes = {
    'POST /oauth2/device': ({ params }) => {
      if (params.client_id !== fake.clientId) return bad('invalid client');
      const userCode = `FAKE${String(++counter).padStart(4, '0')}`;
      const deviceCode = `fake-device-${counter}`;
      fake.devices.set(deviceCode, { userCode, state: 'pending' });
      return [200, { device_code: deviceCode, expires_in: 1800, interval, user_code: userCode, verification_uri: `https://www.twitch.tv/activate?public=true&device-code=${userCode}` }];
    },
    'POST /oauth2/token': ({ params }) => {
      if (params.client_id !== fake.clientId) return bad('invalid client');
      if (params.grant_type === 'refresh_token') {
        // One-time use: the old refresh token dies here, as the docs describe for Public apps.
        if (!fake.refreshTokens.delete(params.refresh_token)) return [400, { error: 'Bad Request', status: 400, message: 'Invalid refresh token' }];
        return [200, issue()];
      }
      if (params.grant_type !== 'urn:ietf:params:oauth:grant-type:device_code') return bad('invalid grant type');
      const device = fake.devices.get(params.device_code);
      if (device?.state === 'pending') return bad('authorization_pending');
      // Guess: Twitch's docs do not show its answer for a refused sign-in. This is the OAuth standard's name.
      if (device?.state === 'denied') return bad('access_denied');
      if (device?.state !== 'approved') return bad('invalid device code');
      device.state = 'used';
      return [200, issue()];
    },
    'GET /oauth2/validate': ({ token }) => {
      if (!fake.accessTokens.has(token)) return bad('invalid access token', 401);
      return [200, { client_id: fake.clientId, ...fake.user, scopes: [SCOPE], expires_in: fake.accessTokens.get(token) }];
    },
    'POST /oauth2/revoke': ({ params }) => (fake.accessTokens.delete(params.token) ? [200, null] : bad('Invalid token')),
    'GET /helix/users': ({ params }) => [200, { data: [{ id: '9999', login: params.login }] }],
    'POST /helix/eventsub/subscriptions': ({ token }) => (fake.accessTokens.has(token) ? [202, { data: [{ id: 'fake-sub' }] }] : bad('Invalid OAuth token', 401)),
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
    constructor() {
      fake.sockets.push(this);
      setImmediate(() => this.receive({ metadata: { message_type: 'session_welcome' }, payload: { session: { id: `fake-session-${++counter}`, keepalive_timeout_seconds: 10 } } }));
      this.beat = setInterval(() => this.receive({ metadata: { message_type: 'session_keepalive' }, payload: {} }), KEEPALIVE_MS);
      this.beat.unref();
    }
    receive(frame) { if (!this.closed) this.onmessage?.({ data: JSON.stringify(frame) }); }
    close() { this.closed = true; clearInterval(this.beat); }
  };
  return fake;
}

if (import.meta.main) {
  const { createApp } = await import('../server.js');
  const { createTwitchAuth } = await import('../src/twitch-auth.js');
  const { createTwitchAdapter } = await import('../src/adapters/twitch.js');
  const fake = await startFakeTwitch();
  const deps = { fetch: fake.fetch, WebSocket: fake.WebSocket };
  const auth = createTwitchAuth({ clientId: fake.clientId, tokenFile: new URL('../.twitch-tokens.fake.json', import.meta.url) }, deps);
  const app = createApp({ twitch: { auth, adapter: createTwitchAdapter({ tokens: auth.tokens }, deps) } });
  await app.listen(Number(process.env.PORT) || 4748);
  process.stdout.write([
    'streamDaddy is running against a FAKE Twitch. Nothing here talks to the real Twitch.',
    `  Dashboard:         http://127.0.0.1:${app.port}/dashboard`,
    '  Press Connect Twitch there, then open one of these in a browser:',
    `  Approve sign-in:   ${fake.url}/fake/approve`,
    `  Refuse sign-in:    ${fake.url}/fake/deny`,
    `  Let the code expire: ${fake.url}/fake/expire-code`,
    `  Send "!join":      ${fake.url}/fake/chat?name=Viewer1`,
    `  4 hours pass:      ${fake.url}/fake/expire-access   (refreshes at the next check)`,
    `  Revoke sign-in:    ${fake.url}/fake/revoke`,
    '',
  ].join('\n'));
}

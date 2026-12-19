import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, readFileSync, readdirSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SETTINGS_FILE, OLD_TWITCH_TOKEN_FILE } from '../server.ts';
import { startFakeTwitch } from '../dev/fake-twitch.ts';
import { createTwitchAuth } from '../twitch-auth.ts';
import { createTwitchAdapter } from '../adapters/twitch.ts';
import { at, expected, isObject, textAt } from '../read.ts';
import { appWith, firstMessage, reasonOf, said, stateIn, tempFile, tick, TOKEN, trapdoorsIn, until, type ReadState } from './helpers.ts';
import type { ChatAdapter, ChatState } from '../types.ts';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const tempFolder = (): string => mkdtempSync(join(tmpdir(), 'streamdaddy-pages-'));

/**
 * Stands in for the built pages, so these tests need no build: each file says which page it is and has a place for the
 * token. They are in a folder `dist`, and beside it is a file that must never be served.
 */
const builtPages = (): string => {
  const root = tempFolder();
  const dir = join(root, 'dist');
  for (const [file, name] of [
    ['shared/home/index.html', 'home page'], ['games/trapdoors/web/index.html', 'Trapdoors dashboard'],
    ['games/trapdoors/web/full.html', 'Trapdoors full view'], ['games/trapdoors/web/overlay.html', 'Trapdoors overlay'],
    ['games/rock-paper-scissors/web/index.html', 'rock paper scissors dashboard'], ['games/rock-paper-scissors/web/stage.html', 'rock paper scissors stage'],
  ] as const) {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), `<title>${name}</title><meta content="__CONTROL_TOKEN__">`);
  }
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'assets', 'index-Ab_1-2.js'), 'built();');
  writeFileSync(join(root, 'outside.js'), 'secret();');
  return dir;
};

interface Post { readonly token?: string | null; readonly origin?: string; readonly body?: object }
/** A server of its own with pages. `post` is a control action as anyone could send it, and `rawGet` asks for a path as it is written. */
const withPages = async (t: TestContext) => {
  const pagesDir = builtPages();
  const made = await appWith(t, { pagesDir });
  const post = (path: string, { token = TOKEN, origin, body = {} }: Post = {}): Promise<Response> => fetch(made.base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token && { 'X-Control-Token': token }), ...(origin && { Origin: origin }) },
    body: JSON.stringify(body),
  });
  const rawGet = (path: string, host = `127.0.0.1:${made.app.port}`): Promise<number | undefined> => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: made.app.port, path, headers: { Host: host } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  return { ...made, pagesDir, post, rawGet };
};

test('the server listens on 127.0.0.1 only', async (t) => {
  const { app } = await appWith(t);
  assert.equal(at(app.server.address(), 'address'), '127.0.0.1');
});

test('control actions without the token are refused', async (t) => {
  const { app, post } = await withPages(t);
  assert.equal((await post('/api/open', { token: null })).status, 403);
  assert.equal((await post('/api/open', { token: 'wrong' })).status, 403);
  assert.equal(app.game.state.phase, 'idle');
});

test('control actions from another website are refused even with the token', async (t) => {
  const { app, post } = await withPages(t);
  assert.equal((await post('/api/open', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('/api/open', { origin: 'null' })).status, 403);
  assert.equal(app.game.state.phase, 'idle');
});

test('control actions cannot be sent as a plain form post', async (t) => {
  const { app, base } = await appWith(t);
  const res = await fetch(`${base}/api/open`, { method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-Control-Token': TOKEN }, body: '{}' });
  assert.equal(res.status, 415);
  assert.equal(app.game.state.phase, 'idle');
});

test('requests for another host name are refused (DNS rebinding)', async (t) => {
  const { app, rawGet } = await withPages(t);
  assert.equal(await rawGet('/dashboard', 'evil.example'), 403);
  assert.equal(await rawGet('/dashboard', `localhost:${app.port}`), 200);
});

test('other sites get no permission to read responses', async (t) => {
  const { base } = await withPages(t);
  const res = await fetch(`${base}/full`, { headers: { Origin: 'https://evil.example' } });
  assert.equal(res.headers.get('access-control-allow-origin'), null);
});

test('no answer may be put in a frame, taken for another type or kept by the browser', async (t) => {
  const { base } = await withPages(t);
  const requests: readonly (readonly [path: string, options?: RequestInit])[] = [['/'], ['/full'], ['/assets/index-Ab_1-2.js'], ['/events'], ['/nothing'], ['/api/nope', { method: 'POST' }]];
  for (const [path, options] of requests) {
    const { headers, body } = await fetch(base + path, options);
    await body?.cancel();
    assert.equal(headers.get('content-security-policy'), "default-src 'self'; frame-ancestors 'none'", path);
    assert.equal(headers.get('x-content-type-options'), 'nosniff', path);
    assert.equal(headers.get('cache-control'), 'no-store', path);
  }
});

test('only the home page and the dashboards carry the control token', async (t) => {
  const { base } = await withPages(t);
  const page = async (path: string): Promise<string> => (await fetch(base + path)).text();
  for (const path of ['/', '/dashboard', '/trapdoors', '/rps']) assert.ok((await page(path)).includes(TOKEN), path);
  assert.ok(!(await page('/full')).includes(TOKEN));
  assert.ok(!(await page('/overlay')).includes(TOKEN));
});

test('a full round can be driven through the dashboard actions', async (t) => {
  const { app, base, post } = await withPages(t);
  assert.equal((await post('/api/open', { origin: base })).status, 200);
  assert.equal((await post('/api/sim-join', { body: { count: 4 } })).status, 200);
  assert.equal((await post('/api/sim-say', { body: { name: 'Zed', text: '!join' } })).status, 200);
  assert.equal(trapdoorsIn(app).state.players.length, 5);
  assert.equal((await post('/api/start')).status, 200);
  assert.equal(app.game.state.phase, 'running');
  assert.equal((await post('/api/start')).status, 409);
  assert.equal((await post('/api/end')).status, 200);
  assert.equal(app.game.state.phase, 'idle');
  assert.equal((await post('/api/nope')).status, 404);
});

for (const [count, joined] of [[50, 50], [51, 50], [5_000, 50], [0, 1], [-3, 1], [2.5, 1], ['7', 1]] as const) {
  test(`one press for ${JSON.stringify(count)} fake chatters adds ${joined}`, async (t) => {
    const { app, send } = await appWith(t, { settings: { maxPlayers: 0 } });
    await send('open');
    assert.equal((await send('sim-join', { count })).status, 200);
    assert.equal(trapdoorsIn(app).state.players.length, joined);
  });
}

test('the event stream sends the current state on connect', async (t) => {
  const { app, base, send } = await appWith(t);
  await send('open');
  const res = await fetch(`${base}/events`);
  await res.body?.cancel();
  assert.match(said(res.headers.get('content-type')), /text\/event-stream/);
  const state = stateIn(await firstMessage(base));
  assert.equal(state.phase, 'joining');
  assert.equal(state.phase, app.game.state.phase);
  assert.ok(Array.isArray(state.chats) && state.chats.some((c) => c.platform === 'sim'));
  assert.ok(!JSON.stringify(state).includes(TOKEN));
});

test('oversized request bodies are refused', async (t) => {
  const { post } = await withPages(t);
  const res = await post('/api/sim-say', { body: { name: 'a', text: 'x'.repeat(50_000) } });
  assert.equal(res.status, 413);
});

test('files outside the folder of the built pages are not served', async (t) => {
  const { pagesDir, rawGet } = await withPages(t);
  assert.ok(existsSync(join(pagesDir, '..', 'outside.js')) && existsSync(join(REPO_ROOT, 'shared/server.ts')), 'the files that are asked for are there');
  assert.equal(await rawGet('/assets/index-Ab_1-2.js'), 200, 'a file inside it is served');
  for (const path of ['/../outside.js', '/%2e%2e/outside.js', '/assets/../../outside.js', '/assets/%2e%2e/%2e%2e/outside.js', '/assets/%2e%2e%2f%2e%2e%2foutside.js', '/shared/server.ts', '/../shared/server.ts']) {
    assert.equal(await rawGet(path), 404, path);
  }
});

test('pages never build HTML from chat data', () => {
  const folders = ['games/trapdoors/web', 'games/rock-paper-scissors/web', 'shared/ui', 'shared/home'];
  const files = folders.flatMap((folder) => readdirSync(join(REPO_ROOT, folder), { encoding: 'utf8', recursive: true }).map((file) => join(REPO_ROOT, folder, file)))
    .filter((file) => /\.(html|js|tsx?)$/.test(file) && !/node_modules|dist/.test(file));
  assert.ok(files.length > 10);
  for (const file of files) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /innerHTML|outerHTML|insertAdjacentHTML|document\.write/i, file);
  }
});

// --- Connect Twitch, against the local fake (dev/fake-twitch.ts). Nothing here talks to the real Twitch. ---

const twitchIn = ({ chats }: Awaited<ReturnType<ReadState>>): ChatState => expected(chats.find((chat) => chat.platform === 'twitch'), 'the chat of Twitch');

/** A server with the Connect Twitch button, and a stand-in for Twitch. Nobody has pressed it yet. */
const withTwitch = async (t: TestContext) => {
  const fake = await startFakeTwitch({ interval: 0 });
  const tokenFile = tempFile('tokens.json');
  const deps = { fetch: fake.fetch, WebSocket: fake.WebSocket, sleep: () => tick() };
  const auth = createTwitchAuth({ clientId: fake.clientId, tokenFile }, deps);
  // A sign-in that waits for the streamer asks Twitch again and again, also when nobody answers any more. A test that
  // failed in the middle of one would never end.
  t.after(async () => { await auth.disconnect(); fake.close(); });
  const made = await appWith(t, { twitch: { auth, adapter: createTwitchAdapter({ tokens: auth.tokens }, deps) } });
  /** Presses the button, and approves the sign-in as the streamer. Comes back when the chat is connected. */
  const connect = async (): Promise<void> => {
    assert.equal((await made.send('twitch-connect')).status, 200);
    fake.approve();
    await until(async () => twitchIn(await made.state()).status === 'connected', 'the chat of Twitch');
  };
  return { ...made, fake, tokenFile, connect };
};

test('connecting and disconnecting Twitch need the token and a page of this server', async (t) => {
  const { fake, base } = await withTwitch(t);
  const post = (path: string, headers: Readonly<Record<string, string>>): Promise<Response> => fetch(`${base}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{}' });
  for (const path of ['twitch-connect', 'twitch-disconnect']) {
    assert.equal((await post(path, {})).status, 403, `${path} without the token`);
    assert.equal((await post(path, { 'X-Control-Token': TOKEN, Origin: 'https://evil.example' })).status, 403, `${path} from another website`);
  }
  assert.equal(fake.requests.length, 0, 'Twitch is asked nothing');
});

test('Connect Twitch answers with a code for the dashboard, and the views are not sent it', async (t) => {
  const { send, base } = await withTwitch(t);
  const started: unknown = await (await send('twitch-connect')).json();
  assert.equal(at(started, 'success'), true);
  const data = at(started, 'data');
  if (!isObject(data)) throw new Error('Expected a code to sign in with.');
  const userCode = said(textAt(data, 'userCode'));
  assert.match(userCode, /^FAKE/);
  assert.deepEqual(Object.keys(data).sort(), ['expiresAt', 'userCode', 'verificationUri']);
  const sent = await firstMessage(base);
  assert.equal(stateIn(sent).twitch?.status, 'pending');
  assert.ok(!sent.includes(userCode), 'the code is not sent to the views');
});

test('once the streamer has approved the sign-in, the chat is connected with their name', async (t) => {
  const { state, connect } = await withTwitch(t);
  await connect();
  const now = await state();
  assert.deepEqual(twitchIn(now), { platform: 'twitch', status: 'connected', detail: '#fakestreamer' });
  assert.deepEqual([now.twitch?.status, now.twitch?.login], ['connected', 'fakestreamer']);
});

test('chat from the streamer\'s own channel reaches the game', async (t) => {
  const { app, fake, send, connect } = await withTwitch(t);
  await connect();
  await send('open');
  fake.chat('!join', 'RealViewer');
  assert.deepEqual(trapdoorsIn(app).state.players.map((p) => p.name), ['RealViewer']);
});

test('no token of Twitch is in what the views are sent, in a page or in an answer', async (t) => {
  const { base, fake, tokenFile, send } = await withTwitch(t);
  const outputs = [await (await send('twitch-connect')).text()];
  fake.approve();
  await until(async () => twitchIn(stateIn(await firstMessage(base))).status === 'connected', 'the chat of Twitch');
  outputs.push(await firstMessage(base), await (await send('twitch-connect')).text());
  for (const path of ['/dashboard', '/full', '/overlay']) outputs.push(await (await fetch(base + path)).text());
  const tokens: unknown = JSON.parse(readFileSync(tokenFile, 'utf8'));
  const [accessToken, refreshToken] = [said(textAt(tokens, 'accessToken')), said(textAt(tokens, 'refreshToken'))];
  for (const output of outputs) {
    assert.ok(!output.includes(accessToken) && !output.includes(refreshToken) && !output.includes('fake-device'));
  }
});

test('Disconnect turns the chat of Twitch off and closes its connection', async (t) => {
  const { fake, send, state, connect } = await withTwitch(t);
  await connect();
  assert.equal((await send('twitch-disconnect')).status, 200);
  const now = await state();
  assert.equal(now.twitch?.status, 'idle');
  assert.equal(twitchIn(now).status, 'off');
  assert.ok(fake.sockets.length > 0 && fake.sockets.every((socket) => socket.closed));
});

test('with no Twitch set up the connect action explains and the game still works', async (t) => {
  const { app, send } = await appWith(t);
  const res = await send('twitch-connect');
  assert.equal(res.status, 409);
  assert.match(await reasonOf(res), /TWITCH_CLIENT_ID/);
  assert.equal((await send('open')).status, 200);
  assert.equal(app.game.state.phase, 'joining');
});

// --- timed rounds and settings ---

test('the server clock runs the countdown, the round and the auto reopen', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const { app: timed, send, state } = await appWith(t, { settings: { auto: true } });
  await send('open');
  await send('sim-join', { count: 2 });
  const joining = await state();
  assert.equal(at(joining, 'joinEndsAt'), 1_060_000);
  assert.equal(joining.now, 1_000_000, 'pages get the server time, so they need not trust their own clock');
  t.mock.timers.tick(60_000);
  assert.equal(timed.game.state.phase, 'running');
  t.mock.timers.tick(60_000);
  assert.equal(timed.game.state.phase, 'finished');
  t.mock.timers.tick(10_000);
  assert.equal(timed.game.state.phase, 'joining');
  assert.equal((await send('end')).status, 200);
  assert.equal(timed.game.state.settings.auto, false);
  t.mock.timers.tick(600_000);
  assert.equal(timed.game.state.phase, 'idle');
});

test('nobody joins: after 5 countdowns the server closes joining, stops chat reading, turns auto off and says why', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const listening: boolean[] = [];
  const youtube: ChatAdapter = { platform: 'youtube', start: (_onMessage, report) => report({ status: 'connected' }), stop() {}, setListening: (on) => { listening.push(on); } };
  const { app: timed, send, state } = await appWith(t, { adapters: [youtube], settings: { auto: true } });
  await send('open');
  await send('sim-join', { count: 1 });
  // One countdown at a time: inside one long tick() the fake clock already shows the end time.
  for (let i = 0; i < 4; i++) t.mock.timers.tick(60_000);
  assert.equal(timed.game.state.phase, 'joining');
  assert.deepEqual(listening, [true], 'chat is still being read');
  t.mock.timers.tick(60_000);
  const closed = await state();
  assert.equal(closed.phase, 'idle');
  assert.equal(closed.settings.auto, false);
  assert.match(said(closed.notice), /^Joining closed and auto rounds are off, because 5 countdowns in a row ended with fewer than 2 players\.$/);
  assert.equal(closed.youtubeWarning, null);
  assert.deepEqual(listening, [true, false], 'chat reading stopped, as End round does');
  assert.equal((await send('open')).status, 200, 'Open round works straight away');
  assert.equal((await state()).notice, null);
  assert.deepEqual(listening, [true, false, true]);
});

test('settings: bad ones are refused with a reason, good ones are kept across a restart', async (t) => {
  const settingsFile = tempFile('settings.json');
  const first = await appWith(t, { settingsFile, settings: { maxPlayers: 20 } });
  assert.equal(trapdoorsIn(first.app).state.settings.maxPlayers, 20, 'MAX_PLAYERS is the starting value');

  for (const body of [{ joinSeconds: 2 }, { roundSeconds: 'long' }, { maxPlayers: 1 }, { auto: 1 }, { colour: 'red' }]) {
    const res = await first.send('settings', body);
    assert.equal(res.status, 409, JSON.stringify(body));
    assert.ok((await reasonOf(res)).length > 10);
  }
  assert.deepEqual(first.app.game.state.settings, { joinSeconds: 60, roundSeconds: 300, maxPlayers: 20, auto: false });

  const wanted = { joinSeconds: 30, roundSeconds: 120, maxPlayers: 0, auto: true };
  assert.equal((await first.send('settings', wanted)).status, 200);
  assert.deepEqual((await first.state()).settings, wanted);

  const second = await appWith(t, { settingsFile, settings: { maxPlayers: 20 } });
  assert.deepEqual(second.app.game.state.settings, { ...wanted, auto: false }, 'saved settings win over the starting value, and auto is off at every start');
});

test('a damaged or tampered settings file falls back to the defaults', async (t) => {
  for (const content of ['{not json', '{"maxPlayers":1}', '{"evil":true}', '[]']) {
    const settingsFile = tempFile('settings.json');
    writeFileSync(settingsFile, content);
    const { app: made } = await appWith(t, { settingsFile });
    assert.deepEqual(made.game.state.settings, { joinSeconds: 60, roundSeconds: 300, maxPlayers: 50, auto: false }, content);
  }
});

test('settings are a control action and never need a file to work', async (t) => {
  const { base, send } = await appWith(t);
  const res = await fetch(`${base}/api/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"auto":true}' });
  assert.equal(res.status, 403);
  assert.equal((await send('settings', { auto: true })).status, 200);
});

test('YouTube with auto rounds: the dashboard is warned when the free quota would not last a stream', async (t) => {
  const youtube: ChatAdapter = { platform: 'youtube', start: (_onMessage, report) => report({ status: 'connected' }), stop() {}, setListening() {} };
  const { send, state } = await appWith(t, { adapters: [youtube] });
  assert.equal((await state()).youtubeWarning, null, 'auto is off');
  await send('settings', { auto: true });
  assert.equal((await state()).youtubeWarning, null, 'at the default times the quota lasts 12 hours of small rounds');
  youtube.quota = () => ({ used: 0, readMs: 5_000, oldReads: 'YouTube would not push chat.' });
  await send('settings', { joinSeconds: 60 });
  assert.match(said((await state()).youtubeWarning), /about 6 hours/, 'half that when YouTube does not push');
  delete youtube.quota;
  await send('settings', { joinSeconds: 300 });
  const warning = said((await state()).youtubeWarning);
  assert.match(warning, /about 7 hours/);
  assert.doesNotMatch(warning, /nobody joins/, 'joining now closes by itself, so that case no longer drains the quota');
  await send('settings', { roundSeconds: 3600, joinSeconds: 5 });
  assert.equal((await state()).youtubeWarning, null, 'joining is open so little that the quota lasts');

  const none = await appWith(t, { settings: { auto: true } });
  assert.equal((await none.state()).youtubeWarning, null, 'YouTube is not set up');
});

// --- rock paper scissors: one chat against the streamer ---

test('the pick and "picked" are control actions of rock paper scissors against the streamer only', async (t) => {
  const { base, send } = await appWith(t);
  for (const [path, body] of [['pick', { hand: 'rock' }], ['picked', {}]] as const) {
    assert.equal((await send(path, body)).status, 409, `${path} while Trapdoors is selected`);
    const noToken = await fetch(`${base}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(noToken.status, 403, `${path} without the token`);
  }
  await send('settings', { game: 'rps' });
  await send('open');
  await send('sim-join', { count: 1, side: 'twitch' });
  await send('sim-join', { count: 1, side: 'youtube' });
  await send('start');
  const refused = await send('pick', { hand: 'rock' });
  assert.equal(refused.status, 409);
  assert.match(await reasonOf(refused), /two chats/);
  assert.deepEqual(at(await (await send('picked')).json(), 'data'), { picked: false });
});

// --- the pages, and the files the server keeps ---

test('the pages: the home page at / and /dashboard, and a dashboard for each game', async (t) => {
  const { base } = await withPages(t);
  for (const [path, name] of [['/', 'home page'], ['/dashboard', 'home page'], ['/trapdoors', 'Trapdoors dashboard'], ['/rps', 'rock paper scissors dashboard']]) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    assert.match(said(res.headers.get('content-type')), /^text\/html/);
    assert.match(said(res.headers.get('content-security-policy')), /^default-src 'self'/, path);
    assert.match(await res.text(), new RegExp(`<title>${name}</title>`), path);
  }
  const asset = await fetch(`${base}/assets/index-Ab_1-2.js`);
  assert.equal(await asset.text(), 'built();');
  assert.match(said(asset.headers.get('content-type')), /^text\/javascript/);
});

test('only built files are served from the built pages', async (t) => {
  const { rawGet } = await withPages(t);
  for (const path of ['/assets/../../package.json', '/assets/%2e%2e%2f%2e%2e%2fpackage.json', '/assets/nothing.js', '/assets/', '/ui/live.ts', '/shared/home/index.html', '/constructor', '/__proto__']) {
    assert.equal(await rawGet(path), 404, path);
  }
});

test('pages that are not built say what to run', async (t) => {
  const { base } = await appWith(t, { pagesDir: tempFolder() });
  for (const path of ['/', '/dashboard', '/trapdoors', '/rps']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 404, path);
    assert.match(await reasonOf(res), /bun run start/, path);
  }
});

// The addresses a streamer put in OBS never change: /full and /overlay show whichever game is selected.
test('the full view and overlay addresses serve the selected game\'s page', async (t) => {
  const { base, send } = await withPages(t);
  const page = async (path: string): Promise<string> => {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    assert.match(said(res.headers.get('content-type')), /^text\/html/);
    return res.text();
  };
  for (const path of ['/full', '/overlay']) assert.match(await page(path), /Trapdoors/, `${path} with Trapdoors selected`);

  await send('settings', { game: 'rps' });
  for (const path of ['/full', '/overlay']) {
    const body = await page(path);
    assert.match(body, /rock paper scissors stage/, `${path} with rock paper scissors selected`);
    assert.ok(!body.includes(TOKEN), 'a page shown on stream never carries the control token');
  }
  assert.match(await page('/trapdoors'), /Trapdoors/, 'the Trapdoors dashboard stays at its address');

  await send('settings', { game: 'trapdoors' });
  assert.match(await page('/full'), /Trapdoors/);
});

test('a stream page that is not built says what to run', async (t) => {
  const { base, send } = await appWith(t, { pagesDir: tempFolder() });
  for (const game of ['trapdoors', 'rps']) {
    await send('settings', { game });
    for (const path of ['/full', '/overlay']) {
      const res = await fetch(base + path);
      assert.equal(res.status, 404, `${path} with ${game} selected`);
      assert.match(await reasonOf(res), /bun run start/, `${path} with ${game} selected`);
    }
  }
});

// A streamer's saved settings and older sign-in are found by these paths; moving them would lose both.
test('saved settings and the older sign-in file stay in the repo root', () => {
  assert.ok(readdirSync(REPO_ROOT).includes('README.md'), 'the repo root');
  assert.equal(SETTINGS_FILE, join(REPO_ROOT, '.streamdaddy-settings.json'));
  assert.equal(OLD_TWITCH_TOKEN_FILE, join(REPO_ROOT, '.twitch-tokens.json'));
});

import { test, before, after, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync, readdirSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, SETTINGS_FILE, OLD_TWITCH_TOKEN_FILE, type AppOptions } from '../server.ts';
import { startFakeTwitch } from '../dev/fake-twitch.ts';
import { createTwitchAuth } from '../twitch-auth.ts';
import { createTwitchAdapter } from '../adapters/twitch.ts';
import { createYouTubeAdapter, LAST_WAIT_SECONDS, type YouTubeDeps } from '../adapters/youtube.ts';
import { startFakeYouTube, typingInto } from '../dev/fake-youtube.ts';
import { at, expected, isObject, textAt } from '../read.ts';
import { publicState } from '../ui/stream.ts';
import type { PublicState, StateOf } from '../messages.ts';
import type { ChatAdapter, ChatState, ChatStatus, RealChat } from '../types.ts';
import type { Result } from '../../games/rock-paper-scissors/types.ts';

type App = ReturnType<typeof createApp>;
let app: App, base: string;
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TOKEN = 'test-token';

/** The selected game, in a test that knows which one it is. */
const trapdoorsIn = ({ game }: App) => {
  if ('pick' in game) throw new Error('Expected Trapdoors to be selected.');
  return game;
};
const rpsIn = ({ game }: App) => {
  if (!('pick' in game)) throw new Error('Expected rock paper scissors to be selected.');
  return game;
};
const resultIn = (from: App): Result => expected(rpsIn(from).state.result, 'a result');
/** The same for a message of /events. */
const rpsOf = (state: PublicState): StateOf<'rps'> => {
  if (state.game !== 'rps') throw new Error('Expected a message of rock paper scissors.');
  return state;
};
/** The first message in what /events sent. */
const stateIn = (text: string): PublicState => publicState(JSON.parse(expected(text.match(/^data: (.*)$/m)?.[1], 'a message')));
/** A text that has to be there. */
const said = (text: string | null | undefined): string => expected(text, 'a text');
/** Why an action was refused. */
const reasonOf = async (res: Response): Promise<string> => said(textAt(await res.json(), 'error'));

/** Stands in for the built pages, so these tests need no build: each file says which page it is and has a place for the token. */
const builtPages = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'streamdaddy-pages-'));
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
  return dir;
};

before(async () => {
  app = createApp({ token: TOKEN, seed: 3, pagesDir: builtPages() });
  await app.listen(0);
  base = `http://127.0.0.1:${app.port}`;
});
after(() => app.close());

interface Post { readonly token?: string | null; readonly origin?: string; readonly body?: object }
const post = (path: string, { token = TOKEN, origin, body = {} }: Post = {}): Promise<Response> => fetch(base + path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(token && { 'X-Control-Token': token }), ...(origin && { Origin: origin }) },
  body: JSON.stringify(body),
});

const rawGet = (path: string, headers: Readonly<Record<string, string>>): Promise<number | undefined> => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port: app.port, path, headers }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
});

test('the server listens on 127.0.0.1 only', () => {
  assert.equal(at(app.server.address(), 'address'), '127.0.0.1');
});

test('control actions without the token are refused', async () => {
  assert.equal((await post('/api/open', { token: null })).status, 403);
  assert.equal((await post('/api/open', { token: 'wrong' })).status, 403);
  assert.equal(app.game.state.phase, 'idle');
});

test('control actions from another website are refused even with the token', async () => {
  assert.equal((await post('/api/open', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('/api/open', { origin: 'null' })).status, 403);
  assert.equal(app.game.state.phase, 'idle');
});

test('control actions cannot be sent as a plain form post', async () => {
  const res = await fetch(`${base}/api/open`, { method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-Control-Token': TOKEN }, body: '{}' });
  assert.equal(res.status, 415);
});

test('requests for another host name are refused (DNS rebinding)', async () => {
  assert.equal(await rawGet('/dashboard', { Host: 'evil.example' }), 403);
  assert.equal(await rawGet('/dashboard', { Host: `localhost:${app.port}` }), 200);
});

test('other sites get no permission to read responses', async () => {
  const res = await fetch(`${base}/full`, { headers: { Origin: 'https://evil.example' } });
  assert.equal(res.headers.get('access-control-allow-origin'), null);
});

test('no answer may be put in a frame, taken for another type or kept by the browser', async () => {
  const requests: readonly (readonly [path: string, options?: RequestInit])[] = [['/'], ['/full'], ['/assets/index-Ab_1-2.js'], ['/events'], ['/nothing'], ['/api/nope', { method: 'POST' }]];
  for (const [path, options] of requests) {
    const { headers, body } = await fetch(base + path, options);
    await body?.cancel();
    assert.equal(headers.get('content-security-policy'), "default-src 'self'; frame-ancestors 'none'", path);
    assert.equal(headers.get('x-content-type-options'), 'nosniff', path);
    assert.equal(headers.get('cache-control'), 'no-store', path);
  }
});

test('only the home page and the dashboards carry the control token', async () => {
  const page = async (path: string): Promise<string> => (await fetch(base + path)).text();
  for (const path of ['/', '/dashboard', '/trapdoors', '/rps']) assert.ok((await page(path)).includes(TOKEN), path);
  assert.ok(!(await page('/full')).includes(TOKEN));
  assert.ok(!(await page('/overlay')).includes(TOKEN));
});

test('a full round can be driven through the dashboard actions', async () => {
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

test('the event stream sends the current state on connect', async () => {
  const res = await fetch(`${base}/events`);
  assert.match(said(res.headers.get('content-type')), /text\/event-stream/);
  const reader = expected(res.body, 'a stream').getReader();
  const { value } = await reader.read();
  await reader.cancel();
  const state = stateIn(new TextDecoder().decode(value));
  assert.equal(state.phase, app.game.state.phase);
  assert.ok(Array.isArray(state.chats) && state.chats.some((c) => c.platform === 'sim'));
  assert.ok(!JSON.stringify(state).includes(TOKEN));
});

test('oversized request bodies are refused', async () => {
  const res = await post('/api/sim-say', { body: { name: 'a', text: 'x'.repeat(50_000) } });
  assert.equal(res.status, 413);
});

test('files outside the public folder are not served', async () => {
  assert.equal(await rawGet('/../package.json', { Host: `127.0.0.1:${app.port}` }), 404);
  assert.equal(await rawGet('/%2e%2e/server.js', { Host: `127.0.0.1:${app.port}` }), 404);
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

const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check: () => boolean | Promise<boolean>, what: string): Promise<void> => {
  for (let i = 0; i < 400; i++) { if (await check()) return; await tick(); }
  assert.fail(`timed out waiting for ${what}`);
};

test('Connect Twitch from the dashboard: code, connected, chat, disconnect, and no token anywhere', async (t) => {
  const fake = await startFakeTwitch({ interval: 0 });
  const tokenFile = join(mkdtempSync(join(tmpdir(), 'streamdaddy-')), 'tokens.json');
  const deps = { fetch: fake.fetch, WebSocket: fake.WebSocket, sleep: () => tick() };
  const auth = createTwitchAuth({ clientId: fake.clientId, tokenFile }, deps);
  const twitchApp = createApp({ token: TOKEN, twitch: { auth, adapter: createTwitchAdapter({ tokens: auth.tokens }, deps) } });
  await twitchApp.listen(0);
  t.after(() => { twitchApp.close(); fake.close(); });
  const url = `http://127.0.0.1:${twitchApp.port}`;
  const send = (path: string, headers: Readonly<Record<string, string>> = { 'X-Control-Token': TOKEN }): Promise<Response> => fetch(url + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{}' });
  const snapshot = async (): Promise<string> => {
    const reader = expected((await fetch(`${url}/events`)).body, 'a stream').getReader();
    const { value } = await reader.read();
    await reader.cancel();
    return new TextDecoder().decode(value);
  };
  const twitchChat = (): ChatState => expected(stateIn(snapshotText).chats.find((c) => c.platform === 'twitch'), 'the chat of Twitch');
  let snapshotText: string;

  // Connect and disconnect are control actions: token and same-site origin required.
  assert.equal((await send('/api/twitch-connect', {})).status, 403);
  assert.equal((await send('/api/twitch-disconnect', {})).status, 403);
  assert.equal((await send('/api/twitch-connect', { 'X-Control-Token': TOKEN, Origin: 'https://evil.example' })).status, 403);
  assert.equal(fake.requests.length, 0);

  const started: unknown = await (await send('/api/twitch-connect')).json();
  assert.equal(at(started, 'success'), true);
  const data = at(started, 'data');
  if (!isObject(data)) throw new Error('Expected a code to sign in with.');
  const userCode = said(textAt(data, 'userCode'));
  assert.match(userCode, /^FAKE/);
  assert.deepEqual(Object.keys(data).sort(), ['expiresAt', 'userCode', 'verificationUri']);
  snapshotText = await snapshot();
  assert.equal(stateIn(snapshotText).twitch?.status, 'pending');
  assert.ok(!snapshotText.includes(userCode), 'the code is not sent to the views');

  fake.approve();
  await until(() => auth.state.login === 'fakestreamer', 'connected with a name');
  await until(() => twitchApp.game.state && fake.sockets.length > 0, 'chat socket');
  await tick(20);
  snapshotText = await snapshot();
  assert.equal(twitchChat().status, 'connected');
  assert.equal(twitchChat().detail, '#fakestreamer');

  // Chat from the streamer's own channel reaches the game.
  await send('/api/open');
  fake.chat('!join', 'RealViewer');
  assert.deepEqual(trapdoorsIn(twitchApp).state.players.map((p) => p.name), ['RealViewer']);

  // No token in the state, the pages, the API answers or the server's error output.
  const tokens: unknown = JSON.parse(readFileSync(tokenFile, 'utf8'));
  const [accessToken, refreshToken] = [said(textAt(tokens, 'accessToken')), said(textAt(tokens, 'refreshToken'))];
  const outputs = [snapshotText, JSON.stringify(started), JSON.stringify(await (await send('/api/twitch-connect')).json())];
  for (const path of ['/dashboard', '/full', '/overlay']) outputs.push(await (await fetch(url + path)).text());
  for (const output of outputs) {
    assert.ok(!output.includes(accessToken) && !output.includes(refreshToken) && !output.includes('fake-device'));
  }

  assert.equal((await send('/api/twitch-disconnect')).status, 200);
  snapshotText = await snapshot();
  assert.equal(stateIn(snapshotText).twitch?.status, 'idle');
  assert.equal(twitchChat().status, 'off');
  assert.ok(fake.sockets.every((socket) => socket.closed));
});

test('with no Twitch set up the connect action explains and the game still works', async () => {
  const res = await post('/api/twitch-connect');
  assert.equal(res.status, 409);
  assert.match(await reasonOf(res), /TWITCH_CLIENT_ID/);
});

// --- timed rounds and settings ---

const tempFile = (name: string): string => join(mkdtempSync(join(tmpdir(), 'streamdaddy-')), name);
const appWith = async (t: TestContext, options?: AppOptions) => {
  const made = createApp({ token: TOKEN, seed: 3, ...options });
  await made.listen(0);
  t.after(() => made.close());
  const send = (path: string, body: object = {}): Promise<Response> => fetch(`http://127.0.0.1:${made.port}/api/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Token': TOKEN }, body: JSON.stringify(body),
  });
  const state = async (): Promise<PublicState> => {
    const reader = expected((await fetch(`http://127.0.0.1:${made.port}/events`)).body, 'a stream').getReader();
    const { value } = await reader.read();
    await reader.cancel();
    return stateIn(new TextDecoder().decode(value));
  };
  return { app: made, send, state };
};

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
  const { app: made, send } = await appWith(t);
  const res = await fetch(`http://127.0.0.1:${made.port}/api/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"auto":true}' });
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

// --- the Game setting: Trapdoors or rock paper scissors ---

test('Trapdoors is the game until the Game setting says otherwise, and the stream says which game it is', async (t) => {
  const { app: made, send, state } = await appWith(t);
  assert.equal((await state()).game, 'trapdoors');
  assert.equal((await send('settings', { game: 'chess' })).status, 409);
  assert.equal((await send('settings', { game: 'rps', voteSeconds: 5 })).status, 409, 'a refused setting does not switch the game');
  assert.equal((await state()).game, 'trapdoors');

  assert.equal((await send('settings', { game: 'rps', voteSeconds: 15 })).status, 200);
  const rps = await state();
  assert.equal(rps.game, 'rps');
  assert.deepEqual(rps.settings, { joinSeconds: 30, voteSeconds: 15, graceSeconds: 8, pointsToWin: 1, auto: false });
  assert.equal((await send('settings', { maxPlayers: 10 })).status, 409, 'Trapdoors settings belong to Trapdoors');

  await send('open');
  assert.equal(made.game.state.phase, 'joining');
  const res = await send('settings', { game: 'trapdoors' });
  assert.equal(res.status, 409);
  assert.match(await reasonOf(res), /End the match/);
  await send('end');
  assert.equal((await send('settings', { game: 'trapdoors' })).status, 200);
  assert.deepEqual((await state()).settings, { joinSeconds: 60, roundSeconds: 300, maxPlayers: 50, auto: false });
});

test('a whole rock paper scissors match runs through the dashboard actions with fake chatters', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const { app: made, send, state } = await appWith(t);
  await send('settings', { game: 'rps' });
  await send('open');
  assert.equal((await send('sim-join', { count: 3, side: 'twitch' })).status, 200);
  assert.equal((await send('sim-join', { count: 2, side: 'kick' })).status, 409);
  assert.equal((await send('start')).status, 409, 'nobody on the other side yet');
  await send('sim-join', { count: 2, side: 'youtube' });
  assert.deepEqual(rpsOf(await state()).joined, { twitch: 3, youtube: 2 });
  assert.equal((await send('start')).status, 200);
  assert.equal((await send('sim-vote')).status, 200);
  await send('sim-say', { name: 'Zed', side: 'youtube', text: '!rock' });
  assert.deepEqual(rpsOf(await state()).voters, { twitch: 3, youtube: 3 });
  t.mock.timers.tick(20_000);
  t.mock.timers.tick(8_000);
  const reveal = await state();
  assert.equal(reveal.phase, 'reveal');
  assert.equal(Object.values(expected(rpsOf(reveal).result?.split.twitch, 'a split')).reduce((sum, count) => sum + count), 3);
  // A draw is replayed; keep the fake votes coming until the match is over.
  for (let i = 0; i < 12 && made.game.state.phase !== 'finished'; i++) {
    if (made.game.state.phase === 'vote') await send('sim-vote');
    t.mock.timers.tick(10_000);
  }
  assert.equal(made.game.state.phase, 'finished');
});

// --- rock paper scissors: one chat against the streamer ---

/** A chat adapter that says what it is told to: `report` sets its status, `say` is a chat message. */
interface StubChat extends ChatAdapter {
  report(status: ChatStatus): void;
  say(userId: string, text: string, extra?: { readonly sentAt: number }): void;
}
const stubChat = (platform: RealChat, status: ChatStatus['status'] = 'connected'): StubChat => {
  const chat: StubChat = { platform, report: () => {}, say: () => {}, start() {}, stop() {}, setListening() {} };
  chat.start = (onMessage, report) => {
    chat.report = report;
    chat.say = (userId, text, extra) => onMessage({ platform, userId, displayName: userId, text, ...extra });
    report({ status });
  };
  return chat;
};

test('Open match makes it the one connected chat against the streamer, and the two chats with both or none', async (t) => {
  const sidesWith = async (adapters: readonly ChatAdapter[], versus?: string): Promise<StateOf<'rps'>['sides']> => {
    const { send, state } = await appWith(t, { adapters });
    await send('settings', { game: 'rps' });
    assert.equal((await send('open', versus ? { versus } : undefined)).status, 200);
    return rpsOf(await state()).sides;
  };
  assert.deepEqual(await sidesWith([stubChat('twitch')]), ['twitch', 'streamer']);
  assert.deepEqual(await sidesWith([stubChat('youtube')]), ['streamer', 'youtube']);
  assert.deepEqual(await sidesWith([stubChat('twitch'), stubChat('youtube')]), ['twitch', 'youtube']);
  assert.deepEqual(await sidesWith([]), ['twitch', 'youtube'], 'no chat connected: fake chatters play the two chats');
  assert.deepEqual(await sidesWith([stubChat('twitch'), stubChat('youtube', 'error')]), ['twitch', 'streamer'], 'a chat that is set up but not connected does not count');
  // The dashboard can ask for a kind, so fake chatters can play both whatever is connected.
  assert.deepEqual(await sidesWith([], 'streamer'), ['twitch', 'streamer']);
  assert.deepEqual(await sidesWith([stubChat('youtube')], 'streamer'), ['streamer', 'youtube']);
  assert.deepEqual(await sidesWith([stubChat('twitch')], 'chats'), ['twitch', 'youtube']);
  assert.deepEqual(await sidesWith([stubChat('twitch')], 'auto'), ['twitch', 'streamer']);

  const { send, state } = await appWith(t);
  await send('settings', { game: 'rps' });
  const refused = await send('open', { versus: 'everyone' });
  assert.equal(refused.status, 409);
  assert.equal((await state()).phase, 'idle');
});

test('the kind of match is fixed when it opens: a chat that connects or drops later does not change it', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const twitch = stubChat('twitch');
  const youtube = stubChat('youtube', 'connecting');
  const { app: made, send, state } = await appWith(t, { adapters: [twitch, youtube] });
  await send('settings', { game: 'rps' });
  await send('open');
  youtube.report({ status: 'connected' });
  twitch.say('tess', '!join');
  youtube.say('yuri', '!join');
  assert.deepEqual(rpsOf(await state()).joined, { twitch: 1, streamer: 0 }, 'YouTube chat connected too late for this match');
  t.mock.timers.tick(30_000);
  assert.equal(made.game.state.phase, 'vote');
  twitch.say('tess', '!scissors');
  twitch.report({ status: 'error', detail: 'gone' });
  assert.equal((await send('pick', { hand: 'rock' })).status, 200);
  t.mock.timers.tick(28_000);
  const reveal = rpsOf(await state());
  assert.deepEqual(reveal.sides, ['twitch', 'streamer']);
  assert.equal(reveal.result?.outcome, 'streamer', 'the chat dropped, and its vote so far stands');
  t.mock.timers.tick(8_000);
  // The next match is decided afresh: now only YouTube is connected.
  await send('open');
  assert.deepEqual(rpsOf(await state()).sides, ['streamer', 'youtube']);
});

test('a whole match against the streamer runs through the dashboard actions: a pick, then the house', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const { app: made, send, state } = await appWith(t);
  const picked = async (): Promise<unknown> => at(await (await send('picked')).json(), 'data');
  await send('settings', { game: 'rps' });
  assert.equal((await send('pick', { hand: 'rock' })).status, 409, 'no match');
  await send('open', { versus: 'streamer' });
  assert.equal((await send('start')).status, 409, 'nobody in the chat yet');
  await send('sim-join', { count: 2, side: 'youtube' });
  assert.equal((await send('start')).status, 409, 'YouTube chat is not in this match');
  await send('sim-join', { count: 2, side: 'twitch' });
  assert.equal((await send('start')).status, 200);

  await send('sim-say', { name: 'Zed', side: 'twitch', text: '!scissors' });
  assert.deepEqual(await picked(), { picked: false });
  const answer = await send('pick', { hand: 'rock' });
  assert.equal(answer.status, 200);
  assert.deepEqual(await answer.json(), { success: true, data: null, error: null }, 'the answer does not say which hand');
  assert.deepEqual(await picked(), { picked: true });
  assert.equal((await send('pick', { hand: 'spock' })).status, 409);
  const voting = rpsOf(await state());
  assert.deepEqual(voting.voters, { twitch: 1, streamer: 0 }, 'the pick is not counted where viewers can see it');
  t.mock.timers.tick(28_000);
  const reveal = expected(rpsOf(await state()).result, 'a result');
  assert.deepEqual(reveal.hands, { twitch: 'scissors', streamer: 'rock' });
  assert.equal(reveal.house, false);
  t.mock.timers.tick(8_000);
  assert.equal((await state()).winner, 'streamer');

  // The rematch: nobody picks, so the house does.
  await send('open', { versus: 'streamer' });
  await send('sim-join', { count: 1, side: 'twitch' });
  await send('start');
  await send('sim-say', { name: 'Zed', side: 'twitch', text: '!scissors' });
  assert.deepEqual(await picked(), { picked: false }, 'a new round starts with no pick');
  t.mock.timers.tick(28_000);
  const house = expected(rpsOf(await state()).result, 'a result');
  assert.equal(house.house, true);
  assert.match(said(house.hands.streamer), /^(rock|paper|scissors)$/);
  assert.equal(made.game.state.phase, 'reveal');
});

test('the pick and "picked" are control actions of rock paper scissors against the streamer only', async (t) => {
  const { send } = await appWith(t);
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

// --- rock paper scissors: real YouTube chat ---

const SECOND = 1000;
const rpsWith = async (t: TestContext, options: AppOptions) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const made = await appWith(t, options);
  await made.send('settings', { game: 'rps' });
  return made;
};
/** A stub chat that also records when it is told to listen. */
const listeningChat = (platform: RealChat, status?: ChatStatus['status']): StubChat & { readonly listening: readonly boolean[] } => {
  const chat = stubChat(platform, status);
  const listening: boolean[] = [];
  chat.setListening = (on) => { listening.push(on); };
  return Object.assign(chat, { listening });
};

test('YouTube chat is read while joining, the vote and the lock are on, and not during the reveal', async (t) => {
  const twitch = stubChat('twitch');
  const youtube = listeningChat('youtube');
  const { app: made, send } = await rpsWith(t, { adapters: [twitch, youtube] });
  assert.deepEqual(youtube.listening, []);
  await send('open');
  twitch.say('tess', '!join');
  youtube.say('yuri', '!join');
  t.mock.timers.tick(30 * SECOND);
  twitch.say('tess', '!rock');
  youtube.say('yuri', '!rock');
  assert.equal(made.game.state.phase, 'vote');
  t.mock.timers.tick(20 * SECOND);
  assert.equal(made.game.state.phase, 'lock');
  assert.deepEqual(youtube.listening, [true], 'one unbroken listen from the join to the end of the lock');
  t.mock.timers.tick(8 * SECOND);
  assert.equal(made.game.state.phase, 'reveal');
  assert.deepEqual(youtube.listening, [true, false], 'nothing typed during the reveal counts, so nothing is read');
  // A draw: the replay is listened to as well.
  t.mock.timers.tick(8 * SECOND);
  assert.equal(made.game.state.phase, 'vote');
  assert.deepEqual(youtube.listening, [true, false, true]);
  await send('end');
  assert.deepEqual(youtube.listening, [true, false, true, false]);
});

test('YouTube chat is not read in a match it is not in: every read costs quota', async (t) => {
  const twitch = stubChat('twitch');
  const youtube = listeningChat('youtube', 'error');
  const { app: made, send, state } = await rpsWith(t, { adapters: [twitch, youtube] });
  await send('open');
  assert.deepEqual(rpsOf(await state()).sides, ['twitch', 'streamer']);
  twitch.say('tess', '!join');
  t.mock.timers.tick(30 * SECOND);
  assert.equal(made.game.state.phase, 'vote');
  assert.deepEqual(youtube.listening, []);
});

test('after the lock the server waits for what YouTube chat hands over late, and counts votes by when they were sent', async (t) => {
  const twitch = stubChat('twitch');
  const youtube = stubChat('youtube');
  let lastRead = (): void => {};
  const asked: number[] = [];
  youtube.flush = () => new Promise((resolve) => { asked.push(Date.now()); lastRead = resolve; });
  const { app: made, send } = await rpsWith(t, { adapters: [twitch, youtube] });
  await send('open');
  twitch.say('tess', '!join');
  youtube.say('yuri', '!join');
  t.mock.timers.tick(30 * SECOND);
  twitch.say('tess', '!rock');
  t.mock.timers.tick(28 * SECOND);
  const lockEnded = Date.now();
  assert.deepEqual(asked, [lockEnded], 'asked for once, when the lock ends');
  assert.equal(made.game.state.phase, 'lock', 'no reveal before the last read is in');
  t.mock.timers.tick(2 * SECOND);
  assert.deepEqual(asked, [lockEnded], 'and not asked for again while it waits');
  // The read brings one vote typed in time and one typed too late. A Twitch vote that arrives now is too late too.
  const sayAt = (userId: string, text: string, sentAt: number): void => youtube.say(userId, text, { sentAt });
  sayAt('yuri', '!paper', lockEnded - 1);
  sayAt('yana', '!scissors', lockEnded + 1);
  twitch.say('tom', '!scissors');
  assert.deepEqual(rpsIn(made).state.voters, { twitch: 1, youtube: 1 });
  lastRead();
  await until(() => made.game.state.phase === 'reveal', 'the reveal');
  assert.deepEqual(resultIn(made).hands, { twitch: 'rock', youtube: 'paper' });
});

test('a last read that never comes back does not hold the match up for ever', async (t) => {
  const youtube = stubChat('youtube');
  youtube.flush = () => new Promise(() => {});
  const { app: made, send } = await rpsWith(t, { adapters: [youtube], lastReadMs: 30 });
  await send('open');
  youtube.say('yuri', '!join');
  t.mock.timers.tick(30 * SECOND);
  youtube.say('yuri', '!rock');
  t.mock.timers.tick(28 * SECOND);
  assert.equal(made.game.state.phase, 'lock');
  await until(() => made.game.state.phase === 'reveal', 'the reveal');
  assert.equal(resultIn(made).hands.youtube, 'rock');
});

test('the disconnect rule: a chat that drops with no votes in gets the round replayed once, then the match ends', async (t) => {
  const twitch = stubChat('twitch');
  const youtube = stubChat('youtube');
  const { app: made, send, state } = await rpsWith(t, { adapters: [twitch, youtube] });
  await send('settings', { auto: true });
  await send('open');
  twitch.say('tess', '!join');
  youtube.say('yuri', '!join');
  t.mock.timers.tick(30 * SECOND);
  twitch.say('tess', '!rock');
  youtube.report({ status: 'error', detail: 'Could not reach YouTube. Trying again.' });
  t.mock.timers.tick(28 * SECOND);
  const replay = rpsOf(await state());
  assert.equal(replay.phase, 'vote');
  assert.equal(replay.result, null, 'Twitch chat\'s hand is not shown');
  assert.match(said(replay.notice), /^YouTube chat is disconnected and had no votes in\. The round is played again\.$/);
  twitch.say('tess', '!rock');
  t.mock.timers.tick(28 * SECOND);
  const ended = await state();
  assert.equal(ended.phase, 'idle');
  assert.equal(ended.winner, null);
  assert.equal(ended.settings.auto, false);
  assert.match(said(ended.notice), /no winner, because YouTube chat is still disconnected/);
});

test('the disconnect rule: votes already in stand, and a chat that comes back plays on', async (t) => {
  const twitch = stubChat('twitch');
  const youtube = stubChat('youtube');
  const { app: made, send } = await rpsWith(t, { adapters: [twitch, youtube] });
  await send('open');
  twitch.say('tess', '!join');
  youtube.say('yuri', '!join');
  t.mock.timers.tick(30 * SECOND);
  twitch.say('tess', '!rock');
  youtube.say('yuri', '!rock');
  youtube.report({ status: 'error', detail: 'gone' });
  t.mock.timers.tick(28 * SECOND);
  assert.equal(resultIn(made).outcome, 'draw', 'the vote from before the drop counted');
  // The draw's replay: YouTube chat is still down and has no votes, so that round is replayed. Then it comes back.
  t.mock.timers.tick(8 * SECOND);
  twitch.say('tess', '!rock');
  t.mock.timers.tick(18 * SECOND);
  assert.equal(made.game.state.phase, 'vote');
  assert.match(said(made.game.state.notice), /played again/);
  youtube.report({ status: 'connected' });
  twitch.say('tess', '!rock');
  youtube.say('yuri', '!paper');
  t.mock.timers.tick(28 * SECOND);
  assert.equal(resultIn(made).outcome, 'youtube');
  assert.equal(made.game.state.notice, null);
});

test('the disconnect rule is for a chat that was connected in this match, not for one that never was', async (t) => {
  // Fake chatters stand in for YouTube chat while the real one is not live. Nobody on that side votes.
  const youtube = stubChat('youtube', 'error');
  const { app: made, send } = await rpsWith(t, { adapters: [youtube] });
  await send('open', { versus: 'chats' });
  await send('sim-join', { count: 1, side: 'twitch' });
  await send('sim-join', { count: 1, side: 'youtube' });
  t.mock.timers.tick(30 * SECOND);
  await send('sim-say', { name: 'Tess', side: 'twitch', text: '!rock' });
  t.mock.timers.tick(28 * SECOND);
  assert.equal(resultIn(made).outcome, 'twitch', 'the usual rule: nobody voted on one side');
});

const KEY = 'SECRET-YOUTUBE-KEY';
/**
 * The real YouTube adapter connected to the local stand-in for YouTube's API. Its waits are over at once; how long it
 * waits after the lock goes by the test's clock. `type()` comes back when the message has reached the game.
 */
const withFakeYouTube = async (t: TestContext, deps: YouTubeDeps = {}) => {
  const fake = await startFakeYouTube();
  t.after(() => fake.close());
  const sleep = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 1));
  const adapter = createYouTubeAdapter({ apiKey: KEY, videoId: 'VID' }, { apiUrl: fake.apiUrl, sleep, ...deps });
  return { fake, adapter, type: typingInto(fake, adapter) };
};
type ReadState = () => Promise<PublicState>;
const youtubeIn = async (state: ReadState): Promise<ChatState> => expected((await state()).chats.find((chat) => chat.platform === 'youtube'), 'the chat of YouTube');
const youtubeIs = (state: ReadState, status: ChatStatus['status']): Promise<void> => until(async () => (await youtubeIn(state)).status === status, `YouTube chat to be ${status}`);
const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 40));

test('a whole match of real YouTube chat against the streamer: join, votes, votes delivered after the lock, and the reveal', async (t) => {
  const { fake, adapter, type } = await withFakeYouTube(t);
  const { app: made, send, state } = await rpsWith(t, { adapters: [adapter] });
  await youtubeIs(state, 'connected');
  await pause();
  assert.equal(fake.reads.length, 0, 'an idle game holds no connection open');
  await send('open');
  assert.deepEqual(rpsOf(await state()).sides, ['streamer', 'youtube']);
  await type('Yuri', '!join');
  assert.deepEqual(rpsOf(await state()).joined, { streamer: 0, youtube: 1 });
  t.mock.timers.tick(30 * SECOND);
  await type('Yuri', '!rock');
  await type('Yana', '!rock');
  assert.deepEqual(rpsOf(await state()).voters, { streamer: 0, youtube: 2 }, 'a first vote also joins');
  // YouTube closes the connection every 10 seconds or so. What is typed in between is in the next one.
  fake.hangUp();
  await type('Yves', '!paper');
  assert.equal((await send('pick', { hand: 'rock' })).status, 200);
  t.mock.timers.tick(28 * SECOND);
  assert.equal(made.game.state.phase, 'lock', 'waiting for late votes');
  // Two viewers switch to paper just before the lock ends; YouTube hands the messages over after it. One more is too late.
  await type('Yuri', '!paper', Date.now() - 200);
  await type('Yana', '!paper', Date.now() - 100);
  await type('Yoko', '!scissors', Date.now() + 100);
  t.mock.timers.tick(LAST_WAIT_SECONDS * SECOND - 1);
  await pause();
  assert.equal(made.game.state.phase, 'lock', 'not a moment too early');
  t.mock.timers.tick(1);
  await until(() => made.game.state.phase === 'reveal', 'the reveal');
  const result = expected(rpsOf(await state()).result, 'a result');
  assert.deepEqual(result.split, { youtube: { rock: 0, paper: 3, scissors: 0 } });
  assert.deepEqual(result.hands, { streamer: 'rock', youtube: 'paper' });
  assert.equal(result.outcome, 'youtube');
  await until(() => fake.open === 0, 'the connection to be closed');
  await pause();
  assert.equal(fake.reads.length, 2, 'two connections for the whole match, and none during the reveal');
});

test('real YouTube chat drops for good in the middle of a vote: the round is replayed, then the match ends, and no more is read', async (t) => {
  const { fake, adapter, type } = await withFakeYouTube(t);
  const twitch = stubChat('twitch');
  const { app: made, send, state } = await rpsWith(t, { adapters: [twitch, adapter] });
  await youtubeIs(state, 'connected');
  await send('open');
  twitch.say('tess', '!join');
  await type('Yuri', '!join');
  t.mock.timers.tick(30 * SECOND);
  twitch.say('tess', '!rock');
  fake.mode = 'ended';
  await youtubeIs(state, 'error');
  assert.match(said((await youtubeIn(state)).detail), /stream has ended/);
  const reads = fake.reads.length;
  t.mock.timers.tick(28 * SECOND);
  assert.equal(made.game.state.phase, 'vote', 'no waiting for late votes from a chat that is down');
  assert.match(said(made.game.state.notice), /YouTube chat is disconnected/);
  t.mock.timers.tick(28 * SECOND);
  assert.equal(made.game.state.phase, 'idle');
  assert.match(said(made.game.state.notice), /YouTube chat is still disconnected/);
  assert.equal(fake.reads.length, reads, 'a stream that has ended is not asked again: every request costs quota');
});

test('the network is cut during a vote and comes back: the round is replayed once and YouTube chat plays it', async (t) => {
  const { fake, adapter, type } = await withFakeYouTube(t);
  const twitch = stubChat('twitch');
  const { app: made, send, state } = await rpsWith(t, { adapters: [twitch, adapter] });
  await youtubeIs(state, 'connected');
  await send('open');
  twitch.say('tess', '!join');
  await type('Yuri', '!join');
  t.mock.timers.tick(30 * SECOND);
  twitch.say('tess', '!rock');
  fake.mode = 'network';
  await youtubeIs(state, 'error');
  t.mock.timers.tick(28 * SECOND);
  assert.match(said(made.game.state.notice), /YouTube chat is disconnected.*played again/);
  fake.mode = 'ok';
  await youtubeIs(state, 'connected');
  twitch.say('tess', '!rock');
  await type('Yuri', '!paper');
  t.mock.timers.tick(28 * SECOND);
  t.mock.timers.tick(LAST_WAIT_SECONDS * SECOND);
  await until(() => made.game.state.phase === 'reveal', 'the reveal');
  assert.equal(resultIn(made).outcome, 'youtube');
});

/** The app with YouTube chat connected and this many units already counted today. Finding the chat costs 1 more. */
async function appWithUnitsUsed(t: TestContext, used: number) {
  const quotaFile = tempFile('quota.json');
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(Date.now());
  writeFileSync(quotaFile, JSON.stringify({ day, used }));
  const { adapter } = await withFakeYouTube(t, { quotaFile });
  const made = await appWith(t, { adapters: [adapter] });
  await until(async () => (await made.state()).chats.find((chat) => chat.platform === 'youtube')?.status === 'connected', 'YouTube chat to connect');
  return made;
}

test('Trapdoors says what its own join countdown costs of the YouTube allowance, how many rounds are left, and warns when it is low', async (t) => {
  const fresh = await appWithUnitsUsed(t, 0);
  const early = await fresh.state();
  // Default: a 60 s join countdown, one connection every 10 s, 5 units each. Chat is not read during the round itself.
  assert.equal(early.youtubeNote, 'YouTube chat: this app has used about 1 of YouTube\'s 10,000 free units today. A round uses about 30, or 150 when the countdown runs 5 times because too few players join. That is enough for about 333 more rounds today.');
  assert.equal(early.youtubeWarning, null);
  await fresh.send('settings', { joinSeconds: 120, roundSeconds: 3600 });
  assert.match(said((await fresh.state()).youtubeNote), /A round uses about 60, or 300 when .* about 166 more rounds today\.$/, 'it follows the countdown, not the round length');
  await fresh.send('settings', { game: 'rps' });
  assert.match(said((await fresh.state()).youtubeNote), /A match of one round uses about 35, or 125 /, 'and a match keeps its own figures');

  const enough = await appWithUnitsUsed(t, 9_849);
  assert.equal((await enough.state()).youtubeWarning, null, 'exactly enough for the longest wait for players');

  const late = await appWithUnitsUsed(t, 9_950);
  await late.send('settings', { auto: true, joinSeconds: 300 });
  const warned = await late.state();
  assert.equal(warned.youtubeWarning, 'YouTube\'s free daily allowance is nearly used up: about 49 units are left by this app\'s count, and a round can use 750. If it runs out during a round, YouTube chat drops out. It resets at midnight Pacific time.', 'this comes before the warning about auto rounds');
  assert.match(said(warned.youtubeNote), /about 0 more rounds today/);
  await late.send('settings', { auto: false, joinSeconds: 60 });
  assert.match(said((await late.state()).youtubeNote), /about 1 more round today/);
});

test('the quota warning: the dashboard is told what a match costs, and warned before a match could run out', async (t) => {
  const fresh = await appWithUnitsUsed(t, 0);
  await fresh.send('settings', { game: 'rps' });
  const early = await fresh.state();
  // Finding the chat cost 1 unit. Defaults: a 30 s join, then a 20 s vote, an 8 s lock and 3 s for late votes. One connection every 10 s.
  // The most: 75 for five countdowns, 20 for the vote and 15 for each of two draw replays.
  assert.equal(early.youtubeNote, 'YouTube chat: this app has used about 1 of YouTube\'s 10,000 free units today. A match of one round uses about 35, or 125 with two draw replays and when the countdown runs 5 times because too few players join. That is enough for about 285 more matches today.');
  assert.equal(early.youtubeWarning, null);
  await fresh.send('settings', { joinSeconds: 60, voteSeconds: 60, graceSeconds: 30 });
  assert.match(said((await fresh.state()).youtubeNote), /one round uses about 80, or 250 with two draw replays/);

  // Best of three, back at the default times: a 15-unit join, then 20 units a round and 15 for each draw replay.
  await fresh.send('settings', { joinSeconds: 30, voteSeconds: 20, graceSeconds: 8, pointsToWin: 2 });
  assert.match(said((await fresh.state()).youtubeNote), /A match to 2 points uses about 55 to 75, or up to 225 when every round is drawn twice first and the countdown runs 5 times because too few players join\. That is enough for about 133 more matches today\./);
  await fresh.send('settings', { pointsToWin: 3 });
  assert.match(said((await fresh.state()).youtubeNote), /A match to 3 points uses about 75 to 115, or up to 325 /);

  const longer = await appWithUnitsUsed(t, 9_874);
  await longer.send('settings', { game: 'rps' });
  assert.equal((await longer.state()).youtubeWarning, null, 'exactly enough for the longest match to one point');
  await longer.send('settings', { pointsToWin: 2 });
  assert.match(said((await longer.state()).youtubeWarning), /about 125 units are left by this app's count, and a match can use 225/);

  const late = await appWithUnitsUsed(t, 9_950);
  await late.send('settings', { game: 'rps' });
  const warned = await late.state();
  assert.equal(warned.youtubeWarning, 'YouTube\'s free daily allowance is nearly used up: about 49 units are left by this app\'s count, and a match can use 125. If it runs out during a match, YouTube chat drops out. It resets at midnight Pacific time.');
  assert.match(said(warned.youtubeNote), /about 1 more match today/);
  assert.doesNotMatch(JSON.stringify(warned) + JSON.stringify(early), new RegExp(KEY), 'the key is never in what the pages are sent');

  const none = await appWith(t);
  await none.send('settings', { game: 'rps' });
  const without = await none.state();
  assert.deepEqual([without.youtubeNote, without.youtubeWarning], [null, null], 'YouTube is not set up');
});

test('YouTube will not push: the match is played with the old reads, and the dashboard says so with the higher cost', async (t) => {
  const { fake, adapter, type } = await withFakeYouTube(t);
  fake.mode = 'refused';
  const { app: made, send, state } = await rpsWith(t, { adapters: [adapter] });
  await youtubeIs(state, 'connected');
  await send('open');
  await type('Yuri', '!join');
  t.mock.timers.tick(30 * SECOND);
  await type('Yuri', '!rock');
  assert.equal((await youtubeIn(state)).status, 'connected');
  t.mock.timers.tick(28 * SECOND);
  await type('Yana', '!rock', Date.now() - 100);
  t.mock.timers.tick(1);
  await until(() => made.game.state.phase === 'reveal', 'the reveal');
  assert.deepEqual(resultIn(made).split, { youtube: { rock: 2, paper: 0, scissors: 0 } });
  const { youtubeNote } = await state();
  // The stand-in asks for a second between old reads.
  assert.match(said(youtubeNote), /A match of one round uses about 305,.* YouTube would not push chat \(HTTP 403, forbidden\), so it is read every few seconds/);
});

test('the game and both games\' settings are kept across a restart, in the same file as before', async (t) => {
  const settingsFile = tempFile('settings.json');
  const first = await appWith(t, { settingsFile });
  await first.send('settings', { maxPlayers: 20 });
  await first.send('settings', { game: 'rps', graceSeconds: 3 });
  await until(() => at(JSON.parse(readFileSync(settingsFile, 'utf8')), 'game') === 'rps', 'the game saved');
  assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')), {
    joinSeconds: 60, roundSeconds: 300, maxPlayers: 20, auto: false,
    game: 'rps', rps: { joinSeconds: 30, voteSeconds: 20, graceSeconds: 3, pointsToWin: 1, auto: false },
  });
  const second = await appWith(t, { settingsFile });
  assert.equal((await second.state()).game, 'rps');
  assert.equal(rpsIn(second.app).state.settings.graceSeconds, 3);
  await second.send('settings', { game: 'trapdoors' });
  assert.equal(trapdoorsIn(second.app).state.settings.maxPlayers, 20);
});

test('both games start with auto off, also when it was on at the last stop', async (t) => {
  const settingsFile = tempFile('settings.json');
  writeFileSync(settingsFile, '{"joinSeconds":45,"auto":true,"game":"trapdoors","rps":{"joinSeconds":50,"auto":true}}');
  const { app: made, send } = await appWith(t, { settingsFile });
  assert.deepEqual([made.game.state.settings.joinSeconds, made.game.state.settings.auto], [45, false]);
  await send('settings', { game: 'rps' });
  assert.deepEqual([made.game.state.settings.joinSeconds, made.game.state.settings.auto], [50, false]);
});

test('in every stage of a Trapdoors round, End round stops it and what auto would open, and Open round works at once', async (t) => {
  const { app: made, send } = await appWith(t);
  const trapdoors = trapdoorsIn(made);
  for (const stage of ['idle', 'joining', 'running', 'finished']) {
    await send('settings', { auto: true });
    if (stage !== 'idle') await send('open');
    if (stage === 'running' || stage === 'finished') {
      await send('sim-join', { count: 2 });
      await send('start');
    }
    if (stage === 'finished') {
      const { startedAt, durationMs } = expected(trapdoors.state.round, 'a round');
      trapdoors.tick(startedAt + durationMs);
      assert.ok(trapdoors.state.reopenAt, 'auto is waiting to open the next round');
    }
    assert.equal(trapdoors.state.phase, stage);
    assert.equal((await send('end')).status, 200, stage);
    const { phase, joinEndsAt, reopenAt, settings } = trapdoors.state;
    assert.deepEqual([phase, joinEndsAt, reopenAt, settings.auto], ['idle', null, null, false], stage);
    trapdoors.tick(Date.now() + 60 * 60 * 1000);
    assert.equal(trapdoors.state.phase, 'idle', `nothing opens by itself after ${stage}`);
    assert.equal((await send('open')).status, 200, stage);
    assert.equal(trapdoors.state.phase, 'joining', stage);
    await send('end');
  }
});

test('in every stage of a match the split is answered, End match stops it and what auto would open, and Open match works at once', async (t) => {
  const { app: made, send } = await appWith(t);
  await send('settings', { game: 'rps' });
  const rps = rpsIn(made);
  const stages = ['idle', 'joining', 'vote', 'lock', 'reveal', 'finished'];
  for (const stage of stages) {
    await send('settings', { auto: true });
    if (stage !== 'idle') await send('open', { versus: 'chats' });
    if (stage !== 'idle' && stage !== 'joining') {
      for (const side of ['twitch', 'youtube']) await send('sim-join', { count: 1, side });
      await send('start');
      await send('sim-say', { name: 'Ann', text: '!rock', side: 'twitch' });
      await send('sim-say', { name: 'Bob', text: '!paper', side: 'youtube' });
    }
    while (rps.state.phase !== stage) rps.tick(expected(rps.state.endsAt, 'an end of the stage'));
    const split = await send('split');
    assert.equal(split.status, 200, stage);
    assert.deepEqual(Object.keys(expected(at(await split.json(), 'data'), 'a split')), ['twitch', 'youtube'], stage);
    assert.equal((await send('end')).status, 200, stage);
    assert.deepEqual([rps.state.phase, rps.state.endsAt, rps.state.settings.auto], ['idle', null, false], stage);
    rps.tick(Date.now() + 60 * 60 * 1000);
    assert.equal(rps.state.phase, 'idle', `nothing opens by itself after ${stage}`);
    assert.equal((await send('open', { versus: 'chats' })).status, 200, stage);
    assert.equal(rps.state.phase, 'joining', stage);
    await send('end');
  }
});

test('a settings file saved before there were two games still loads, and a bad game part is ignored', async (t) => {
  const old = tempFile('settings.json');
  writeFileSync(old, '{"joinSeconds":45,"roundSeconds":120,"maxPlayers":0,"auto":false}');
  const { app: made, state } = await appWith(t, { settingsFile: old });
  assert.equal((await state()).game, 'trapdoors');
  assert.equal(made.game.state.settings.joinSeconds, 45);

  for (const content of ['{"game":"chess"}', '{"game":"rps","rps":{"voteSeconds":1}}', '{"game":"rps","rps":[1]}']) {
    const settingsFile = tempFile('settings.json');
    writeFileSync(settingsFile, content);
    assert.equal((await (await appWith(t, { settingsFile })).state()).game, 'trapdoors', content);
  }
});

test('the pages: the home page at / and /dashboard, and a dashboard for each game', async () => {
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

test('only built files are served from the built pages', async () => {
  const host = { Host: `127.0.0.1:${app.port}` };
  for (const path of ['/assets/../../package.json', '/assets/%2e%2e%2f%2e%2e%2fpackage.json', '/assets/nothing.js', '/assets/', '/ui/live.ts', '/shared/home/index.html', '/constructor', '/__proto__']) {
    assert.equal(await rawGet(path, host), 404, path);
  }
});

test('pages that are not built say what to run', async (t) => {
  const { app: made } = await appWith(t, { pagesDir: mkdtempSync(join(tmpdir(), 'streamdaddy-pages-')) });
  for (const path of ['/', '/dashboard', '/trapdoors', '/rps']) {
    const res = await fetch(`http://127.0.0.1:${made.port}${path}`);
    assert.equal(res.status, 404, path);
    assert.match(await reasonOf(res), /bun run start/, path);
  }
});

// The addresses a streamer put in OBS never change: /full and /overlay show whichever game is selected.
test('the full view and overlay addresses serve the selected game\'s page', async (t) => {
  const { send, app: made } = await appWith(t, { pagesDir: builtPages() });
  const page = async (path: string): Promise<string> => {
    const res = await fetch(`http://127.0.0.1:${made.port}${path}`);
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
  const { send, app: made } = await appWith(t, { pagesDir: mkdtempSync(join(tmpdir(), 'streamdaddy-pages-')) });
  for (const game of ['trapdoors', 'rps']) {
    await send('settings', { game });
    for (const path of ['/full', '/overlay']) {
      const res = await fetch(`http://127.0.0.1:${made.port}${path}`);
      assert.equal(res.status, 404, `${path} with ${game} selected`);
      assert.match(await reasonOf(res), /bun run start/, `${path} with ${game} selected`);
    }
  }
});

// --- choosing a game ---

const errorOf = async (res: Response): Promise<readonly [status: number, error: string]> => [res.status, await reasonOf(res)];

test('choosing the other game while a round is on is refused, and only a request that says so ends the round', async (t) => {
  const { send, state } = await appWith(t);
  assert.equal((await state()).isOn, false);
  await send('settings', { auto: true });
  await send('open');
  assert.equal((await state()).isOn, true);
  const [status, error] = await errorOf(await send('settings', { game: 'rps' }));
  assert.equal(status, 409);
  assert.match(error, /End the match or round/);
  assert.equal((await send('settings', { game: 'rps', end: 'yes' })).status, 409, 'only true ends it');
  assert.equal((await send('settings', { game: 'rps', end: true, voteSeconds: 1 })).status, 409);
  assert.equal((await state()).phase, 'joining', 'a refused change ends nothing');

  assert.equal((await send('settings', { game: 'rps', end: true })).status, 200);
  const rps = await state();
  assert.deepEqual([rps.game, rps.phase, rps.isOn], ['rps', 'idle', false]);
  await send('open');
  assert.equal((await send('settings', { game: 'rps', end: true })).status, 200);
  assert.equal((await state()).phase, 'joining', 'choosing the game that is already on ends nothing');
  await send('settings', { game: 'trapdoors', end: true });
  const back = await state();
  assert.deepEqual([back.game, back.phase, back.settings.auto], ['trapdoors', 'idle', false], 'ended as End round does');
});

test('a round that is over is not "on": the other game can be chosen without asking, unless auto is about to open the next one', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const { app: made, send, state } = await appWith(t);
  const finish = async (): Promise<void> => {
    await send('open');
    await send('sim-join', { count: 2 });
    await send('start');
    t.mock.timers.tick(60_000);
    assert.equal(made.game.state.phase, 'finished');
  };
  await finish();
  assert.equal((await state()).isOn, false);
  await send('settings', { auto: true });
  assert.equal((await state()).isOn, true, 'the next round opens by itself');
  assert.equal((await send('settings', { game: 'rps' })).status, 409);
  await send('settings', { auto: false });
  assert.equal((await send('settings', { game: 'rps' })).status, 200);
  await send('settings', { game: 'trapdoors' });
  assert.equal((await state()).phase, 'idle');
});

test('the pages are told which real chats are in the round or the match', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const real = async (state: ReadState): Promise<PublicState['realChats']> => (await state()).realChats;
  const none = await appWith(t);
  await none.send('open');
  assert.deepEqual(await real(none.state), [], 'fake chatters are not a real chat');

  const twitch = stubChat('twitch');
  const youtube = stubChat('youtube', 'error');
  const { app: made, send, state } = await appWith(t, { adapters: [twitch, youtube] });
  assert.deepEqual(await real(state), [], 'no round is on');
  await send('open');
  assert.deepEqual(await real(state), ['twitch']);
  youtube.report({ status: 'connected' });
  assert.deepEqual(await real(state), ['twitch', 'youtube'], 'connected while joining is open');
  await send('end');
  youtube.report({ status: 'error' });
  await send('open');
  await send('sim-join', { count: 2 });
  await send('start');
  youtube.report({ status: 'connected' });
  assert.equal(made.game.state.phase, 'running');
  assert.deepEqual(await real(state), ['twitch'], 'too late for this round');

  await send('settings', { game: 'rps', end: true });
  await send('open');
  assert.deepEqual(await real(state), ['twitch', 'youtube']);
  twitch.report({ status: 'error' });
  assert.deepEqual(await real(state), ['twitch', 'youtube'], 'a chat that dropped is still in the match');
  await send('end');
  await send('open');
  twitch.report({ status: 'connected' });
  assert.deepEqual(rpsOf(await state()).sides, ['streamer', 'youtube']);
  assert.deepEqual(await real(state), ['youtube'], 'Twitch chat is not a side of this match');
});

// --- the YouTube link ---

const VIDEO = 'dQw4w9WgXcQ';
const NEXT_VIDEO = 'abcdefghij-';

/** The whole app with the real YouTube adapter, a key and no stream yet, as main() makes it. */
const appWithKey = async (t: TestContext, options: AppOptions = {}) => {
  const fake = await startFakeYouTube();
  t.after(() => fake.close());
  const made = await appWith(t, { adapters: [createYouTubeAdapter({ apiKey: KEY }, { apiUrl: fake.apiUrl })], ...options });
  return { fake, ...made };
};

test('a pasted YouTube link takes effect without a restart, is replaced by the next one and survives a restart', async (t) => {
  const settingsFile = tempFile('settings.json');
  const { fake, send, state } = await appWithKey(t, { settingsFile });
  assert.deepEqual((await state()).youtube, { hasKey: true, videoId: null });
  assert.equal((await youtubeIn(state)).status, 'off');
  assert.equal(fake.requests.length, 0);

  assert.equal((await send('youtube-link', { link: `https://www.youtube.com/live/${VIDEO}?feature=share` })).status, 200);
  await youtubeIs(state, 'connected');
  assert.deepEqual((await state()).youtube, { hasKey: true, videoId: VIDEO });
  assert.equal(fake.requests.at(-1)?.params.id, VIDEO);

  for (const link of ['https://www.youtube.com/@name/live', 'hello', undefined]) {
    const [status, error] = await errorOf(await send('youtube-link', { link }));
    assert.equal(status, 409);
    assert.match(error, /[Pp]aste/);
  }
  assert.equal((await state()).youtube.videoId, VIDEO, 'a refused link changes nothing');

  await send('youtube-link', { link: `youtu.be/${NEXT_VIDEO}` });
  await until(() => fake.requests.at(-1)?.params.id === NEXT_VIDEO, 'the new stream to be asked for');
  assert.equal(at(JSON.parse(readFileSync(settingsFile, 'utf8')), 'youtubeVideoId'), NEXT_VIDEO);

  // A restart during the stream keeps it, and asks for that stream at once.
  const again = await appWithKey(t, { settingsFile });
  await youtubeIs(again.state, 'connected');
  assert.equal(again.fake.requests[0]?.params.id, NEXT_VIDEO);

  // The next day: the saved stream has ended.
  const ended = { liveStreamingDetails: { actualEndTime: '2026-12-15T10:00:00Z' } };
  const nextDay = await startFakeYouTube();
  t.after(() => nextDay.close());
  nextDay.videos.set(NEXT_VIDEO, ended);
  const late = await appWith(t, { settingsFile, adapters: [createYouTubeAdapter({ apiKey: KEY }, { apiUrl: nextDay.apiUrl })] });
  await youtubeIs(late.state, 'error');
  assert.match(said((await youtubeIn(late.state)).detail), /stream has ended\. Paste the link of the new one/);
  assert.doesNotMatch(JSON.stringify(await late.state()) + readFileSync(settingsFile, 'utf8'), new RegExp(KEY));

  // Disconnect forgets the stream.
  assert.equal((await late.send('youtube-disconnect')).status, 200);
  assert.deepEqual((await late.state()).youtube, { hasKey: true, videoId: null });
  assert.equal((await youtubeIn(late.state)).status, 'off');
  assert.ok(!('youtubeVideoId' in JSON.parse(readFileSync(settingsFile, 'utf8'))));
});

test('the YouTube link is a control action, and without an API key it says how to add one', async (t) => {
  const settingsFile = tempFile('settings.json');
  writeFileSync(settingsFile, JSON.stringify({ joinSeconds: 45, youtubeVideoId: VIDEO }));
  const { app: made, send, state } = await appWith(t, { settingsFile });
  assert.equal(made.game.state.settings.joinSeconds, 45, 'the settings in the same file still load');
  assert.equal((await state()).youtube.hasKey, false);
  const [status, error] = await errorOf(await send('youtube-link', { link: VIDEO }));
  assert.equal(status, 409);
  assert.match(error, /YOUTUBE_API_KEY.*\.env/);
  for (const path of ['youtube-link', 'youtube-disconnect']) {
    const res = await fetch(`http://127.0.0.1:${made.port}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ link: VIDEO }) });
    assert.equal(res.status, 403, path);
  }
  // The stream is kept for when the key is there. A saved id that is not one is forgotten, and the settings stay.
  await send('settings', { joinSeconds: 50 });
  assert.equal(at(JSON.parse(readFileSync(settingsFile, 'utf8')), 'youtubeVideoId'), VIDEO);
  writeFileSync(settingsFile, JSON.stringify({ joinSeconds: 45, youtubeVideoId: '../../etc' }));
  const odd = await appWithKey(t, { settingsFile });
  assert.equal(odd.app.game.state.settings.joinSeconds, 45);
  assert.deepEqual((await odd.state()).youtube, { hasKey: true, videoId: null });
});

test('a link pasted during a round: that round hears the new stream', async (t) => {
  const { fake, app: made, send, state } = await appWithKey(t);
  await send('open');
  await send('youtube-link', { link: VIDEO });
  await youtubeIs(state, 'connected');
  await until(() => fake.open === 1, 'the connection');
  fake.say('Yuri', '!join', Date.now() + 1_000);
  await until(() => trapdoorsIn(made).state.players.length === 1, 'the player');
  assert.deepEqual((await state()).realChats, ['youtube']);
});

// A streamer's saved settings and older sign-in are found by these paths; moving them would lose both.
test('saved settings and the older sign-in file stay in the repo root', () => {
  assert.ok(readdirSync(REPO_ROOT).includes('README.md'), 'the repo root');
  assert.equal(SETTINGS_FILE, join(REPO_ROOT, '.streamdaddy-settings.json'));
  assert.equal(OLD_TWITCH_TOKEN_FILE, join(REPO_ROOT, '.twitch-tokens.json'));
});

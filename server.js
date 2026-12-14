import http from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createGame } from './src/game.js';
import { createSimulator } from './src/adapters/simulator.js';
import { createTwitchAdapter } from './src/adapters/twitch.js';
import { createYouTubeAdapter } from './src/adapters/youtube.js';
import { createTwitchAuth } from './src/twitch-auth.js';

const HOST = '127.0.0.1';
const DEFAULT_PORT = 4747;
const TICK_MS = 250;
const MAX_BODY_BYTES = 10_000;
const MAX_SIM_JOIN = 50;
const MAX_SIM_FIELD = 300;
const SSE_RETRY_MS = 2_000;
const TOKEN_PLACEHOLDER = '__CONTROL_TOKEN__';
const PUBLIC_DIR = new URL('./public/', import.meta.url);
const TWITCH_TOKEN_FILE = new URL('./.twitch-tokens.json', import.meta.url);
const TWITCH_NOT_SET_UP = 'Twitch sign-in is not set up yet. Add TWITCH_CLIENT_ID to the .env file and restart.';
const FILES = {
  '/': ['dashboard.html', 'text/html'],
  '/dashboard': ['dashboard.html', 'text/html'],
  '/full': ['full.html', 'text/html'],
  '/overlay': ['overlay.html', 'text/html'],
  '/client.js': ['client.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
};
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const sameToken = (given, expected) => {
  const a = Buffer.from(String(given ?? '')), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => {
      if (size > MAX_BODY_BYTES) return reject(new HttpError(413, 'Request body too large.'));
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!body || typeof body !== 'object') throw new Error('not an object');
        resolve(body);
      } catch {
        reject(new HttpError(400, 'Body must be a JSON object.'));
      }
    });
  });
}

const field = (value) => (typeof value === 'string' ? value.slice(0, MAX_SIM_FIELD) : '');

/**
 * Build the whole app: game, chat adapters, HTTP server. Nothing listens until listen().
 * @param {{token?: string, seed?: number, maxPlayers?: number, adapters?: import('./src/adapters/simulator.js').ChatAdapter[],
 *   twitch?: {auth: ReturnType<typeof createTwitchAuth>, adapter?: import('./src/adapters/simulator.js').ChatAdapter}}} [options]
 *   twitch.auth is the Connect Twitch sign-in; twitch.adapter is the chat adapter it switches on and off.
 */
export function createApp({ token = randomBytes(24).toString('hex'), seed, maxPlayers, adapters = [], twitch } = {}) {
  const game = createGame({ seed, maxPlayers });
  const simulator = createSimulator();
  const allAdapters = [simulator, ...adapters];
  const bootId = randomUUID();
  const clients = new Set();
  let chats = [
    { platform: 'sim', status: 'off' },
    { platform: 'twitch', status: 'off', detail: 'not configured' },
    { platform: 'youtube', status: 'off', detail: 'not configured' },
  ];
  let port = 0;
  let wasJoining = false;
  let ticker;
  let twitchRunning = false;

  const snapshot = () => JSON.stringify({ ...game.state, chats, twitch: twitch?.auth.state, bootId, now: Date.now() });
  const broadcast = () => {
    const frame = `data: ${snapshot()}\n\n`;
    for (const client of clients) client.write(frame);
  };

  game.onChange((state) => {
    const joining = state.phase === 'joining';
    if (joining !== wasJoining) {
      wasJoining = joining;
      for (const adapter of allAdapters) Promise.resolve(adapter.setListening?.(joining)).catch(() => {});
    }
    broadcast();
  });

  const setChatStatus = (platform, status) => {
    chats = chats.map((chat) => (chat.platform === platform ? { platform, ...status } : chat));
    broadcast();
  };

  const startAdapter = (adapter) => {
    const report = (status) => setChatStatus(adapter.platform, status);
    Promise.resolve(adapter.start((message) => game.handleChat(message), report))
      .catch((error) => report({ status: 'error', detail: error.message }));
  };

  // The sign-in decides whether the Twitch chat adapter runs, so no restart is needed.
  twitch?.auth.onChange((state) => {
    const wanted = state.status === 'connected' && Boolean(twitch.adapter);
    if (wanted && !twitchRunning) startAdapter(twitch.adapter);
    if (!wanted && twitchRunning) {
      twitch.adapter.stop();
      setChatStatus('twitch', { status: 'off', detail: 'not connected' });
    }
    twitchRunning = wanted;
    broadcast();
  });

  const actions = {
    'twitch-connect': () => twitch?.auth.connect() ?? { ok: false, error: TWITCH_NOT_SET_UP },
    'twitch-disconnect': () => twitch?.auth.disconnect() ?? { ok: false, error: TWITCH_NOT_SET_UP },
    open: () => game.openJoining(),
    start: () => game.startRound(Date.now()),
    end: () => game.endRound(),
    'sim-join': ({ count }) => {
      const wanted = Number.isInteger(count) ? Math.min(Math.max(count, 1), MAX_SIM_JOIN) : 1;
      simulator.join(wanted);
      return { ok: true };
    },
    'sim-say': ({ name, text }) => {
      if (!field(name).trim()) return { ok: false, error: 'Give the fake chatter a name.' };
      simulator.say(field(name).trim(), field(text));
      return { ok: true };
    },
  };

  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
    res.end(body);
  };
  const sendJson = (res, status, body) => send(res, status, JSON.stringify(body), { 'Content-Type': 'application/json' });

  const ownHosts = () => [`${HOST}:${port}`, `localhost:${port}`];

  async function handleControl(req, res, name) {
    // Another website can make the browser send a request here, so a control
    // action needs the token (only our dashboard page has it) and, when the
    // browser names an Origin, that Origin must be this server.
    if (!sameToken(req.headers['x-control-token'], token)) throw new HttpError(403, 'Missing or wrong control token. Reload the dashboard.');
    const origin = req.headers.origin;
    if (origin !== undefined && !ownHosts().some((host) => origin === `http://${host}`)) throw new HttpError(403, 'Cross-site request refused.');
    if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'Send JSON.');
    const action = Object.hasOwn(actions, name) ? actions[name] : null;
    if (!action) throw new HttpError(404, 'Unknown action.');
    const result = await action(await readJson(req));
    if (!result.ok) throw new HttpError(409, result.error);
    sendJson(res, 200, { success: true, data: result.data ?? null, error: null });
  }

  function handleEvents(req, res) {
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
    res.write(`retry: ${SSE_RETRY_MS}\ndata: ${snapshot()}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
  }

  async function handleFile(res, path) {
    if (!Object.hasOwn(FILES, path)) throw new HttpError(404, 'Not found.');
    const [name, type] = FILES[path];
    const content = await readFile(new URL(name, PUBLIC_DIR), 'utf8');
    const body = name === 'dashboard.html' ? content.replaceAll(TOKEN_PLACEHOLDER, token) : content;
    send(res, 200, body, { 'Content-Type': `${type}; charset=utf-8` });
  }

  async function route(req, res) {
    // Refusing unknown Host names stops DNS-rebinding pages from talking to us.
    if (!ownHosts().includes(req.headers.host)) throw new HttpError(403, 'Unknown host.');
    const { pathname } = new URL(req.url, `http://${HOST}`);
    if (req.method === 'POST' && pathname.startsWith('/api/')) return handleControl(req, res, pathname.slice('/api/'.length));
    if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed.');
    if (pathname === '/events') return handleEvents(req, res);
    return handleFile(res, pathname);
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch((error) => {
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 500) process.stderr.write(`request failed: ${error.stack ?? error}\n`);
      if (res.headersSent) return res.end();
      sendJson(res, status, { success: false, error: status === 500 ? 'Server error.' : error.message });
    });
  });

  return {
    game,
    server,
    token,
    get port() { return port; },
    /** @param {number} wantedPort 0 picks a free port */
    async listen(wantedPort) {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(wantedPort, HOST, resolve);
      });
      port = server.address().port;
      for (const adapter of allAdapters) startAdapter(adapter);
      await twitch?.auth.load();
      ticker = setInterval(() => game.tick(Date.now()), TICK_MS);
      ticker.unref();
    },
    close() {
      clearInterval(ticker);
      for (const adapter of allAdapters) adapter.stop();
      twitch?.adapter?.stop();
      for (const client of clients) client.end();
      server.close();
      server.closeAllConnections();
    },
  };
}

// TWITCH_ACCESS_TOKEN, when set, wins over the Connect Twitch button.
function twitchFromEnv(env) {
  const auth = createTwitchAuth({ clientId: env.TWITCH_CLIENT_ID?.trim(), manualToken: env.TWITCH_ACCESS_TOKEN, tokenFile: TWITCH_TOKEN_FILE });
  const tokens = env.TWITCH_ACCESS_TOKEN ? undefined : auth.tokens;
  return { auth, adapter: createTwitchAdapter({ accessToken: env.TWITCH_ACCESS_TOKEN, tokens, channel: env.TWITCH_CHANNEL }) };
}

function adaptersFromEnv(env) {
  const adapters = [];
  if (env.YOUTUBE_API_KEY && env.YOUTUBE_VIDEO_ID) adapters.push(createYouTubeAdapter({ apiKey: env.YOUTUBE_API_KEY, videoId: env.YOUTUBE_VIDEO_ID }));
  return adapters;
}

const optionalInt = (value, name) => {
  if (value === undefined || value === '') return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) throw new Error(`${name} must be a whole number, got "${value}".`);
  return number;
};

async function main() {
  try { process.loadEnvFile(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const { env } = process;
  const twitch = twitchFromEnv(env);
  const app = createApp({
    adapters: env.TWITCH_ACCESS_TOKEN ? [twitch.adapter, ...adaptersFromEnv(env)] : adaptersFromEnv(env),
    twitch: { auth: twitch.auth, adapter: env.TWITCH_ACCESS_TOKEN ? undefined : twitch.adapter },
    seed: optionalInt(env.SEED, 'SEED'),
    maxPlayers: optionalInt(env.MAX_PLAYERS, 'MAX_PLAYERS') || undefined,
  });
  await app.listen(optionalInt(env.PORT, 'PORT') ?? DEFAULT_PORT);
  const base = `http://${HOST}:${app.port}`;
  process.stdout.write(`streamDaddy is running.\n  Dashboard: ${base}/dashboard\n  Full view: ${base}/full\n  Overlay:   ${base}/overlay\n`);
}

if (import.meta.main) {
  main().catch((error) => {
    process.stderr.write(`Could not start: ${error.message}\n`);
    process.exit(1);
  });
}

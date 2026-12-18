// "Connect Twitch": Twitch's Device Code Grant Flow for an app registered as
// client type Public, so there is no client secret and no server of ours.
// https://dev.twitch.tv/docs/authentication/getting-tokens-oauth/#device-code-grant-flow
// https://dev.twitch.tv/docs/authentication/refresh-tokens/
//
// Tokens live in this module and in one private file. They never go into the
// state, an error message or a log: every message below is fixed text.
import { readFile, writeFile, rename, rm, chmod, mkdir, copyFile, access, constants } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FatalError } from './adapters/twitch.ts';

const AUTH_URL = 'https://id.twitch.tv/oauth2';
const SCOPE = 'user:read:chat';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const REFRESH_TOKEN_LIFE_MS = 30 * 24 * 60 * 60 * 1000; // Public apps: 30 days
const DEFAULT_CODE_LIFE_S = 1800;
const DEFAULT_POLL_S = 5;
const SLOW_DOWN_S = 5;
const PRIVATE_MODE = 0o600;
const PRIVATE_DIR_MODE = 0o700;
const APP_FOLDER = 'streamDaddy';

/**
 * The user's own settings folder for this app. Other accounts on the computer cannot read it.
 * @param {{platform?: string, env?: Record<string, string | undefined>, home?: string}} [where] replaceable for tests
 * @returns {string}
 */
export function userSettingsDir({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), APP_FOLDER);
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', APP_FOLDER);
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), APP_FOLDER);
}

const exists = (file) => access(file).then(() => true, () => false);

/**
 * Carry a sign-in saved by an older version over to its new place. The old
 * file is removed only once the new one is in place, and a sign-in already in
 * the new place is never overwritten.
 * @param {string} oldFile
 * @param {string} newFile
 * @returns {Promise<string>} the file to use: newFile, or oldFile if the new place cannot be written
 */
export async function moveSavedSignIn(oldFile, newFile) {
  try {
    await mkdir(dirname(newFile), { recursive: true, mode: PRIVATE_DIR_MODE });
    if (await exists(newFile) || !await exists(oldFile)) return newFile;
    const temporary = `${newFile}.tmp`;
    await rm(temporary, { force: true });
    await copyFile(oldFile, temporary, constants.COPYFILE_EXCL); // copy, not rename: the folders may be on different disks
    await chmod(temporary, PRIVATE_MODE);
    await rename(temporary, newFile);
  } catch {
    return oldFile;
  }
  await rm(oldFile, { force: true }).catch(() => {});
  return newFile;
}

const AGAIN = 'Press Connect Twitch to sign in again.';
const MESSAGES = {
  unconfigured: 'Twitch sign-in is not set up. This copy has no client ID. Add TWITCH_CLIENT_ID to the .env file and restart.',
  manual: 'Using the token from TWITCH_ACCESS_TOKEN in the .env file. To use this button instead, remove that line and restart.',
  alreadyConnected: 'Twitch is already connected.',
  offline: 'Could not reach Twitch. Check your internet connection and try again.',
  badClient: 'Twitch did not accept the client ID. If TWITCH_CLIENT_ID is set in the .env file, check it or remove it.',
  unexpected: 'Twitch gave an answer this app did not understand. Press Connect Twitch to try again.',
  retrying: 'Having trouble reaching Twitch. Still trying.',
  codeExpired: 'The code ran out before it was used. Press Connect Twitch to get a new one.',
  refused: 'The sign-in was refused on Twitch. Press Connect Twitch to try again.',
  revoked: `Twitch no longer accepts this sign-in. It may have been disconnected in your Twitch settings, or your password changed. ${AGAIN}`,
  expired: `Your Twitch sign-in ran out. It lasts 30 days from the last time this app used it. ${AGAIN}`,
  unreadable: `The saved Twitch sign-in could not be read. ${AGAIN}`,
  notSaved: 'Connected, but the sign-in could not be saved on this computer. You will need to connect again after a restart.',
  notConnected: 'Twitch is not connected.',
};

const isText = (value) => typeof value === 'string' && value.length > 0;
const isHttps = (value) => { try { return new URL(value).protocol === 'https:'; } catch { return false; } };
const defaultSleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref(); });

/**
 * @typedef {{status: 'unconfigured' | 'manual' | 'idle' | 'pending' | 'connected', login: string | null, message: string}} TwitchAuthState
 * @typedef {{ok: true, data?: {userCode: string, verificationUri: string, expiresAt: number}} | {ok: false, error: string}} AuthResult
 *
 * @param {{clientId?: string, manualToken?: string, tokenFile: string | URL}} config manualToken set means TWITCH_ACCESS_TOKEN is in charge
 * @param {{fetch?: typeof fetch, sleep?: (ms: number) => Promise<void>, now?: () => number}} [deps] replaceable for tests
 */
export function createTwitchAuth({ clientId, manualToken, tokenFile: tokenLocation }, deps = {}) {
  const tokenFile = tokenLocation instanceof URL ? fileURLToPath(tokenLocation) : tokenLocation;
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;
  const fixed = manualToken ? 'manual' : clientId ? null : 'unconfigured';
  const listeners = [];
  /** @type {TwitchAuthState} */
  let state = { status: fixed ?? 'idle', login: null, message: fixed ? MESSAGES[fixed] : '' };
  let tokens = null; // { accessToken, refreshToken, savedAt }: what get() hands out
  let newest = null; // what the file should hold; set before `tokens` during a refresh
  let pending = null; // { userCode, verificationUri, expiresAt }
  let attempt = 0; // bumping this stops a running poll loop
  let starting = null;
  let refreshing = null;
  let writes = Promise.resolve();

  const setState = (change) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener(state);
  };

  // Answers { network: true } when Twitch could not be reached or is unwell; never throws.
  async function post(path, params) {
    try {
      const response = await fetchFn(`${AUTH_URL}/${path}`, { method: 'POST', body: new URLSearchParams(params) });
      const body = await response.json().catch(() => ({}));
      return { ok: response.ok, status: response.status, body: body ?? {}, network: response.status >= 500 };
    } catch {
      return { network: true };
    }
  }

  // Atomic: write a private temporary file, then rename it over the real one.
  async function write(data) {
    const temporary = `${tokenFile}.tmp`;
    await rm(temporary, { force: true });
    await writeFile(temporary, JSON.stringify(data), { mode: PRIVATE_MODE, flag: 'wx' });
    await rename(temporary, tokenFile);
  }

  // One write at a time, always of the newest tokens. Resolves false if the disk refused.
  function persist(next = newest) {
    newest = next;
    writes = writes
      .then(() => (newest ? write({ clientId, ...newest, login: state.login }) : rm(tokenFile, { force: true })))
      .then(() => true, () => false);
    return writes;
  }

  async function keep(reply) {
    const next = { accessToken: reply.access_token, refreshToken: reply.refresh_token, savedAt: now() };
    const wasSaved = await persist(next); // on disk first, then in use
    tokens = next;
    return wasSaved;
  }

  async function forget(message) {
    attempt++;
    tokens = null;
    pending = null;
    await persist(null);
    setState({ status: 'idle', login: null, message });
  }

  const validPair = (body) => isText(body.access_token) && isText(body.refresh_token);

  async function begin() {
    const reply = await post('device', { client_id: clientId, scopes: SCOPE });
    if (reply.network) return { ok: false, error: MESSAGES.offline };
    if (!reply.ok) return { ok: false, error: MESSAGES.badClient };
    const { device_code: deviceCode, user_code: userCode, verification_uri: verificationUri } = reply.body;
    if (!isText(deviceCode) || !isText(userCode) || !isHttps(verificationUri)) return { ok: false, error: MESSAGES.unexpected };
    pending = { userCode, verificationUri, expiresAt: now() + (Number(reply.body.expires_in) || DEFAULT_CODE_LIFE_S) * 1000 };
    setState({ status: 'pending', login: null, message: '' });
    poll(++attempt, deviceCode, Number(reply.body.interval) || DEFAULT_POLL_S)
      .catch(() => forget(MESSAGES.unexpected));
    return { ok: true, data: pending };
  }

  async function poll(mine, deviceCode, seconds) {
    for (;;) {
      await sleep(seconds * 1000);
      if (mine !== attempt) return;
      if (now() >= pending.expiresAt) return forget(MESSAGES.codeExpired);
      const reply = await post('token', { client_id: clientId, scopes: SCOPE, device_code: deviceCode, grant_type: DEVICE_GRANT });
      if (mine !== attempt) return;
      if (reply.network) { setState({ message: MESSAGES.retrying }); continue; }
      if (reply.ok) {
        if (!validPair(reply.body)) return forget(MESSAGES.unexpected);
        const wasSaved = await keep(reply.body);
        pending = null;
        return setState({ status: 'connected', login: null, message: wasSaved ? '' : MESSAGES.notSaved });
      }
      // Twitch documents "authorization_pending" and "invalid device code". The rest are the
      // OAuth standard's names, accepted in case Twitch uses them.
      const why = String(reply.body.message ?? '').toLowerCase();
      if (why === 'authorization_pending') { if (state.message) setState({ message: '' }); continue; }
      if (why === 'slow_down') { seconds += SLOW_DOWN_S; continue; }
      if (why.includes('denied')) return forget(MESSAGES.refused);
      return forget(why.includes('expired') || why.includes('invalid device code') ? MESSAGES.codeExpired : MESSAGES.unexpected);
    }
  }

  async function refresh() {
    const used = tokens;
    if (!used) throw new FatalError(MESSAGES.notConnected);
    const reply = await post('token', { client_id: clientId, grant_type: 'refresh_token', refresh_token: used.refreshToken });
    if (tokens !== used) throw new FatalError(MESSAGES.notConnected); // disconnected while we waited
    if (reply.network) throw new Error(MESSAGES.offline);
    if (reply.status === 400 || reply.status === 401) {
      const message = now() - used.savedAt >= REFRESH_TOKEN_LIFE_MS ? MESSAGES.expired : MESSAGES.revoked;
      await forget(message);
      throw new FatalError(message);
    }
    if (!reply.ok || !validPair(reply.body)) throw new Error(MESSAGES.unexpected);
    const wasSaved = await keep(reply.body);
    if (!wasSaved) setState({ message: MESSAGES.notSaved });
  }

  return {
    get state() { return state; },
    /** @param {(state: TwitchAuthState) => void} listener */
    onChange(listener) { listeners.push(listener); },

    /** Pick up a sign-in saved by an earlier run. */
    async load() {
      if (fixed) return;
      let file;
      try {
        file = JSON.parse(await readFile(tokenFile, 'utf8'));
      } catch (error) {
        if (error.code !== 'ENOENT') setState({ message: MESSAGES.unreadable });
        return;
      }
      if (file?.clientId !== clientId || !isText(file.accessToken) || !isText(file.refreshToken)) return;
      await chmod(tokenFile, PRIVATE_MODE).catch(() => {}); // tighten a file someone loosened; not possible on Windows
      tokens = newest = { accessToken: file.accessToken, refreshToken: file.refreshToken, savedAt: Number(file.savedAt) || 0 };
      setState({ status: 'connected', login: isText(file.login) ? file.login : null, message: '' });
    },

    /**
     * Start the sign-in, or hand back the code already waiting.
     * @returns {Promise<AuthResult>}
     */
    connect() {
      if (fixed) return Promise.resolve({ ok: false, error: MESSAGES[fixed] });
      if (state.status === 'connected') return Promise.resolve({ ok: false, error: MESSAGES.alreadyConnected });
      if (pending && now() < pending.expiresAt) return Promise.resolve({ ok: true, data: pending });
      starting ??= begin().finally(() => { starting = null; });
      return starting;
    },

    /**
     * Sign out, or cancel a sign-in that is waiting.
     * @returns {Promise<AuthResult>}
     */
    async disconnect() {
      if (fixed) return { ok: false, error: MESSAGES[fixed] };
      const old = tokens;
      await forget('');
      // Best effort: the sign-in is already gone from this computer whatever Twitch answers.
      if (old) await post('revoke', { client_id: clientId, token: old.accessToken });
      return { ok: true };
    },

    /** What the chat adapter needs: the current token, a way to renew it, and a place to report who it belongs to. */
    tokens: {
      get: () => tokens?.accessToken ?? null,
      // The refresh token works once, so everyone asking at the same moment shares one request.
      refresh: () => (refreshing ??= refresh().finally(() => { refreshing = null; })),
      identified({ login }) {
        if (!tokens || state.login === login) return;
        setState({ login });
        persist().then((wasSaved) => { if (!wasSaved && tokens) setState({ message: MESSAGES.notSaved }); });
      },
    },
  };
}

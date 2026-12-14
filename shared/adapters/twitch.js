/** @import { ChatAdapter, ChatMessage } from './simulator.js' */

// Twitch's preferred way to read chat: EventSub over WebSocket with a user
// access token that has the user:read:chat scope.
// https://dev.twitch.tv/docs/chat/ and /docs/eventsub/handling-websocket-events/
const EVENTSUB_URL = 'wss://eventsub.wss.twitch.tv/ws';
const VALIDATE_URL = 'https://id.twitch.tv/oauth2/validate';
const HELIX_URL = 'https://api.twitch.tv/helix';
const CHAT_SCOPE = 'user:read:chat';
const CHAT_EVENT = 'channel.chat.message';
const VALIDATE_EVERY_MS = 60 * 60 * 1000; // Twitch requires hourly validation
const KEEPALIVE_GRACE_MS = 5_000;
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 30_000;
// A token that would run out before the next hourly check is renewed now.
const REFRESH_AHEAD_S = (VALIDATE_EVERY_MS + 10 * 60 * 1000) / 1000;
const REAUTH_GAP_MS = 10 * 60 * 1000;
const UNREACHABLE = 'Could not reach Twitch. Trying again.';

/** An error that retrying cannot fix: the streamer has to do something. */
export const fatal = (message) => Object.assign(new Error(message), { fatal: true });

/**
 * Turn one EventSub WebSocket frame into a chat message, or null if it is not one.
 * @param {any} frame parsed JSON frame
 * @returns {ChatMessage | null}
 */
export function parseTwitchFrame(frame) {
  if (frame?.metadata?.message_type !== 'notification' || frame.metadata.subscription_type !== CHAT_EVENT) return null;
  const event = frame.payload?.event;
  if (!event?.chatter_user_id || typeof event.message?.text !== 'string') return null;
  return {
    platform: 'twitch',
    userId: String(event.chatter_user_id),
    displayName: String(event.chatter_user_name || event.chatter_user_login || ''),
    text: event.message.text,
  };
}

/**
 * @typedef {{get: () => string | null, refresh?: () => Promise<void>, identified?: (who: {login: string}) => void}} TokenSource
 *   refresh is missing for a pasted token, which cannot be renewed.
 * @param {{accessToken?: string, tokens?: TokenSource, channel?: string}} config channel is a login name; defaults to the token's own channel
 * @param {{fetch?: typeof fetch, WebSocket?: typeof WebSocket, now?: () => number}} [deps] replaceable for tests
 * @returns {ChatAdapter}
 */
export function createTwitchAdapter({ accessToken, channel, tokens = { get: () => accessToken } }, deps = {}) {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const Socket = deps.WebSocket ?? globalThis.WebSocket;
  const now = deps.now ?? Date.now;
  const retired = new WeakSet();
  let onMessage = () => {};
  let onStatus = () => {};
  let identity = null;
  let current = null;
  let stopped = true;
  let attempts = 0;
  let run = 0; // each start() gets a number, so work left over from an earlier start gives up
  let lastReauth = -Infinity;
  let keepaliveMs = 0;
  let keepaliveTimer, retryTimer, validateTimer;

  const fail = (detail) => {
    if (stopped) return;
    stopped = true;
    clearTimers();
    retire(current);
    onStatus({ status: 'error', detail });
  };

  function clearTimers() {
    clearTimeout(keepaliveTimer);
    clearTimeout(retryTimer);
    clearInterval(validateTimer);
  }

  function retire(socket) {
    if (!socket) return;
    retired.add(socket);
    socket.close();
  }

  // Twitch says to react to 401: renew the token once and send the request again.
  async function call(request) {
    const response = await request(tokens.get());
    if (response.status !== 401 || !tokens.refresh) return response;
    await tokens.refresh();
    return request(tokens.get());
  }

  const helix = (clientId, path, init = {}) => call((token) => fetchFn(`${HELIX_URL}/${path}`, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${token}`, 'Client-Id': clientId },
  }));

  // Twitch requires this check at start and every hour. Throws fatal() when the
  // streamer must act, and a plain error when trying again later may work.
  async function identify() {
    const response = await call((token) => fetchFn(VALIDATE_URL, { headers: { Authorization: `OAuth ${token}` } }));
    if (response.status === 401) throw fatal('Twitch rejected the access token (expired or invalid).');
    if (!response.ok) throw new Error(`validate answered HTTP ${response.status}`);
    const token = await response.json();
    if (!token.scopes?.includes(CHAT_SCOPE)) throw fatal(`The access token is missing the ${CHAT_SCOPE} scope.`);
    if (tokens.refresh && token.expires_in < REFRESH_AHEAD_S) await tokens.refresh();
    tokens.identified?.({ login: token.login });
    const clientId = token.client_id;
    const wanted = channel?.trim().toLowerCase().replace(/^#/, '');
    if (!wanted || wanted === token.login) return { clientId, userId: token.user_id, broadcasterId: token.user_id, login: token.login };

    const lookup = await helix(clientId, `users?login=${encodeURIComponent(wanted)}`);
    if (lookup.status >= 500) throw new Error(`users answered HTTP ${lookup.status}`);
    const found = lookup.ok ? (await lookup.json()).data?.[0] : null;
    if (!found) throw fatal(`Twitch channel "${wanted}" was not found.`);
    return { clientId, userId: token.user_id, broadcasterId: found.id, login: wanted };
  }

  async function subscribe(sessionId) {
    const response = await helix(identity.clientId, 'eventsub/subscriptions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: CHAT_EVENT,
        version: '1',
        condition: { broadcaster_user_id: identity.broadcasterId, user_id: identity.userId },
        transport: { method: 'websocket', session_id: sessionId },
      }),
    });
    if (response.status >= 500) throw new Error(`subscribe answered HTTP ${response.status}`);
    if (!response.ok) throw fatal(`Twitch refused the chat subscription (HTTP ${response.status}).`);
  }

  // Check the sign-in, then open the chat connection. Also the retry step.
  async function begin(mine) {
    try {
      identity = await identify();
    } catch (error) {
      if (mine === run) recover(error);
      return;
    }
    if (mine === run && !stopped) connect(EVENTSUB_URL, false);
  }

  function recover(error) {
    if (error.fatal) return fail(error.message);
    retire(current);
    current = null;
    scheduleRetry(UNREACHABLE);
  }

  function armKeepalive() {
    clearTimeout(keepaliveTimer);
    if (!keepaliveMs || stopped) return;
    keepaliveTimer = setTimeout(() => {
      retire(current);
      current = null;
      scheduleRetry();
    }, keepaliveMs);
    keepaliveTimer.unref?.();
  }

  function scheduleRetry(detail = 'connection lost, retrying') {
    if (stopped) return;
    onStatus({ status: 'connecting', detail });
    const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempts++);
    const mine = run;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => begin(mine), delay);
    retryTimer.unref?.();
  }

  /** @param {boolean} carriesSubscriptions true when Twitch told us to move to this URL */
  function connect(url, carriesSubscriptions) {
    const socket = new Socket(url);
    socket.onmessage = (message) => {
      let frame;
      try { frame = JSON.parse(message.data); } catch { return; }
      handle(socket, frame, carriesSubscriptions).catch(recover);
    };
    socket.onclose = () => {
      if (stopped || retired.has(socket)) return;
      if (socket === current) current = null;
      scheduleRetry();
    };
    socket.onerror = () => {}; // a close event follows; that is where we retry
  }

  async function handle(socket, frame, carriesSubscriptions) {
    if (stopped || retired.has(socket)) return;
    const type = frame?.metadata?.message_type;
    if (type === 'session_welcome') {
      const previous = current;
      current = socket;
      if (previous && previous !== socket) retire(previous);
      keepaliveMs = (frame.payload.session.keepalive_timeout_seconds ?? 10) * 1000 + KEEPALIVE_GRACE_MS;
      if (!carriesSubscriptions) await subscribe(frame.payload.session.id);
      attempts = 0;
      onStatus({ status: 'connected', detail: `#${identity.login}` });
    } else if (type === 'session_reconnect') {
      connect(frame.payload.session.reconnect_url, true);
    } else if (type === 'revocation') {
      const reason = frame.payload?.subscription?.status ?? 'unknown reason';
      const canRecheck = reason === 'authorization_revoked' && tokens.refresh && now() - lastReauth > REAUTH_GAP_MS;
      if (!canRecheck) return fail(`Twitch revoked the chat subscription (${reason}).`);
      // The token behind the subscription is gone. If the sign-in can still be renewed,
      // subscribe again; if not, identify() fails with the reason.
      lastReauth = now();
      retire(current);
      current = null;
      return begin(run);
    } else {
      const message = parseTwitchFrame(frame);
      if (message) onMessage(message);
    }
    armKeepalive();
  }

  return {
    platform: 'twitch',
    async start(messageHandler, statusHandler) {
      onMessage = messageHandler;
      onStatus = statusHandler;
      clearTimers();
      stopped = false;
      attempts = 0;
      const mine = ++run;
      onStatus({ status: 'connecting' });
      // Hourly, as Twitch requires. A check that cannot reach Twitch is left for the next
      // hour: the chat connection has its own retry and reports its own trouble.
      validateTimer = setInterval(() => identify().then((checked) => { identity = checked; }, (error) => { if (error.fatal) fail(error.message); }), VALIDATE_EVERY_MS);
      validateTimer.unref?.();
      await begin(mine);
    },
    stop() {
      stopped = true;
      clearTimers();
      retire(current);
      current = null;
    },
  };
}

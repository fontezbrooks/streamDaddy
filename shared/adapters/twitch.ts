import { at, expected, listAt, textAt } from '../read.ts';
import { REQUEST_MS } from '../request-limit.ts';
import type { Answer, ChatAdapter, ChatMessage, ChatStatus, Fetch, RequestOptions, Socket, SocketClass } from '../types.ts';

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
/** How long Twitch has for its greeting, from the start of opening the chat connection. Without it only Node gives up, after minutes. */
const WELCOME_MS = 10_000;
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 30_000;
// A token that would run out before the next hourly check is renewed now.
const REFRESH_AHEAD_S = (VALIDATE_EVERY_MS + 10 * 60 * 1000) / 1000;
const REAUTH_GAP_MS = 10 * 60 * 1000;
const UNREACHABLE = 'Could not reach Twitch. Trying again.';

/** An error that retrying cannot fix: the streamer has to do something. */
export class FatalError extends Error {
  readonly fatal = true;
}

/**
 * Turn one EventSub WebSocket frame into a chat message, or null if it is not one.
 * @param frame parsed JSON frame
 */
export function parseTwitchFrame(frame: unknown): ChatMessage | null {
  if (at(frame, 'metadata', 'message_type') !== 'notification' || at(frame, 'metadata', 'subscription_type') !== CHAT_EVENT) return null;
  const event = at(frame, 'payload', 'event');
  const userId = at(event, 'chatter_user_id');
  const text = at(event, 'message', 'text');
  if (!userId || typeof text !== 'string') return null;
  return {
    platform: 'twitch',
    userId: String(userId),
    displayName: String(at(event, 'chatter_user_name') || at(event, 'chatter_user_login') || ''),
    text,
  };
}

export interface TokenSource {
  get(): string | null;
  /** Missing for a pasted token, which cannot be renewed. */
  refresh?(): Promise<void>;
  identified?(who: { login: string }): void;
}
export interface TwitchConfig {
  accessToken?: string;
  tokens?: TokenSource;
  /** A login name; defaults to the token's own channel. */
  channel?: string;
}
/** Replaceable for tests. */
export interface TwitchDeps { fetch?: Fetch; WebSocket?: SocketClass; now?: () => number; /** For every request. */ limitMs?: number; /** For Twitch's greeting. */ welcomeMs?: number }
/** Whose token it is, and the channel whose chat is read. */
interface Identity { clientId: string; userId: string; broadcasterId: string; login: string }

export function createTwitchAdapter({ accessToken, channel, tokens = { get: () => accessToken ?? null } }: TwitchConfig, deps: TwitchDeps = {}): ChatAdapter {
  const fetchFn: Fetch = deps.fetch ?? globalThis.fetch;
  const Socket: SocketClass = deps.WebSocket ?? globalThis.WebSocket;
  const now = deps.now ?? Date.now;
  const limitMs = deps.limitMs ?? REQUEST_MS;
  const welcomeMs = deps.welcomeMs ?? WELCOME_MS;
  const retired = new WeakSet<Socket>();
  let onMessage: (message: ChatMessage) => void = () => {};
  let onStatus: (status: ChatStatus) => void = () => {};
  let identity: Identity | null = null;
  let current: Socket | null = null;
  let opening: Socket | null = null; // waits for Twitch's greeting; `current` has had it
  let stopped = true;
  let attempts = 0;
  let run = 0; // each start() gets a number, so work left over from an earlier start gives up
  let lastReauth = -Infinity;
  let keepaliveMs = 0;
  let keepaliveTimer: NodeJS.Timeout | undefined, retryTimer: NodeJS.Timeout | undefined, validateTimer: NodeJS.Timeout | undefined, welcomeTimer: NodeJS.Timeout | undefined;

  /** Set before a connection is opened, so everything that comes over one can rely on it. */
  const signedInAs = (): Identity => expected(identity, 'a checked sign-in');
  const fail = (detail: string): void => {
    if (stopped) return;
    stopped = true;
    clearTimers();
    retire(current);
    onStatus({ status: 'error', detail });
  };

  function clearTimers(): void {
    clearTimeout(keepaliveTimer);
    clearTimeout(retryTimer);
    clearInterval(validateTimer);
    retire(opening); // and its timer
  }

  /** The wait for this connection's greeting is over: it came, or the connection is gone. */
  function endOpening(socket: Socket): void {
    if (socket !== opening) return;
    clearTimeout(welcomeTimer);
    opening = null;
  }

  function retire(socket: Socket | null): void {
    if (!socket) return;
    endOpening(socket);
    retired.add(socket);
    socket.close();
  }

  // Twitch says to react to 401: renew the token once and send the request again.
  async function call(request: (token: string | null) => Promise<Answer>): Promise<Answer> {
    const response = await request(tokens.get());
    if (response.status !== 401 || !tokens.refresh) return response;
    await tokens.refresh();
    return request(tokens.get());
  }

  // Each try has its own limit, and it covers reading the answer.
  const ask = (url: string, init: RequestOptions): Promise<Answer> => fetchFn(url, { ...init, signal: AbortSignal.timeout(limitMs) });

  const helix = (clientId: string, path: string, init: RequestOptions = {}): Promise<Answer> => call((token) => ask(`${HELIX_URL}/${path}`, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${token}`, 'Client-Id': clientId },
  }));

  // Twitch requires this check at start and every hour. Throws a FatalError when the
  // streamer must act, and a plain error when trying again later may work.
  async function identify(): Promise<Identity> {
    const response = await call((token) => ask(VALIDATE_URL, { headers: { Authorization: `OAuth ${token}` } }));
    if (response.status === 401) throw new FatalError('Twitch rejected the access token (expired or invalid).');
    if (!response.ok) throw new Error(`validate answered HTTP ${response.status}`);
    const token = await response.json();
    if (!listAt(token, 'scopes').includes(CHAT_SCOPE)) throw new FatalError(`The access token is missing the ${CHAT_SCOPE} scope.`);
    if (tokens.refresh && Number(at(token, 'expires_in')) < REFRESH_AHEAD_S) await tokens.refresh();
    const told = (field: string): string => expected(textAt(token, field), `${field} in the answer`);
    const [clientId, userId, login] = [told('client_id'), told('user_id'), told('login')];
    tokens.identified?.({ login });
    const wanted = channel?.trim().toLowerCase().replace(/^#/, '');
    if (!wanted || wanted === login) return { clientId, userId, broadcasterId: userId, login };

    const lookup = await helix(clientId, `users?login=${encodeURIComponent(wanted)}`);
    if (lookup.status >= 500) throw new Error(`users answered HTTP ${lookup.status}`);
    const broadcasterId = lookup.ok ? textAt(await lookup.json(), 'data', 0, 'id') : undefined;
    if (!broadcasterId) throw new FatalError(`Twitch channel "${wanted}" was not found.`);
    return { clientId, userId, broadcasterId, login: wanted };
  }

  async function subscribe({ clientId, broadcasterId, userId }: Identity, sessionId: string): Promise<void> {
    const response = await helix(clientId, 'eventsub/subscriptions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: CHAT_EVENT,
        version: '1',
        condition: { broadcaster_user_id: broadcasterId, user_id: userId },
        transport: { method: 'websocket', session_id: sessionId },
      }),
    });
    if (response.status >= 500) throw new Error(`subscribe answered HTTP ${response.status}`);
    if (!response.ok) throw new FatalError(`Twitch refused the chat subscription (HTTP ${response.status}).`);
  }

  // Check the sign-in, then open the chat connection. Also the retry step.
  async function begin(mine: number): Promise<void> {
    try {
      identity = await identify();
    } catch (error) {
      if (mine === run) recover(error);
      return;
    }
    if (mine === run && !stopped) connect(EVENTSUB_URL, false);
  }

  function recover(error: unknown): void {
    if (error instanceof FatalError) return fail(error.message);
    retire(current);
    current = null;
    scheduleRetry(UNREACHABLE);
  }

  function armKeepalive(): void {
    clearTimeout(keepaliveTimer);
    if (!keepaliveMs || stopped) return;
    keepaliveTimer = setTimeout(() => {
      retire(current);
      current = null;
      scheduleRetry();
    }, keepaliveMs);
    keepaliveTimer.unref?.();
  }

  function scheduleRetry(detail = 'connection lost, retrying'): void {
    if (stopped) return;
    onStatus({ status: 'connecting', detail });
    const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempts++);
    const mine = run;
    clearTimeout(keepaliveTimer); // the connection it listened to is lost; firing now would put this try off
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => begin(mine), delay);
    retryTimer.unref?.();
  }

  /** @param carriesSubscriptions true when Twitch told us to move to this URL */
  function connect(url: string, carriesSubscriptions: boolean): void {
    retire(opening); // a newer try takes its place
    const socket = new Socket(url);
    opening = socket;
    // The old connection of a move stays: chat is read from it until a new one is greeted.
    welcomeTimer = setTimeout(() => {
      retire(socket);
      scheduleRetry();
    }, welcomeMs);
    welcomeTimer.unref?.();
    socket.onmessage = (message) => {
      let frame: unknown;
      try { frame = JSON.parse(String(message.data)); } catch { return; }
      // A request can run out after its connection is gone. Then the next try is planned already, or has got through.
      handle(socket, frame, carriesSubscriptions).catch((error: unknown) => { if (socket === current) recover(error); });
    };
    socket.onclose = () => {
      if (stopped || retired.has(socket)) return;
      endOpening(socket);
      if (socket === current) current = null;
      scheduleRetry();
    };
    socket.onerror = () => {}; // a close event follows; that is where we retry
  }

  async function handle(socket: Socket, frame: unknown, carriesSubscriptions: boolean): Promise<void> {
    if (stopped || retired.has(socket)) return;
    const type = at(frame, 'metadata', 'message_type');
    if (type === 'session_welcome') {
      endOpening(socket);
      const previous = current;
      current = socket;
      if (previous && previous !== socket) retire(previous);
      const sessionId = expected(textAt(frame, 'payload', 'session', 'id'), 'a session in the welcome');
      keepaliveMs = Number(at(frame, 'payload', 'session', 'keepalive_timeout_seconds') ?? 10) * 1000 + KEEPALIVE_GRACE_MS;
      if (!carriesSubscriptions) await subscribe(signedInAs(), sessionId);
      attempts = 0;
      onStatus({ status: 'connected', detail: `#${signedInAs().login}` });
    } else if (type === 'session_reconnect') {
      connect(expected(textAt(frame, 'payload', 'session', 'reconnect_url'), 'an address to move to'), true);
    } else if (type === 'revocation') {
      const reason = textAt(frame, 'payload', 'subscription', 'status') ?? 'unknown reason';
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
      validateTimer = setInterval(() => identify().then((checked) => { identity = checked; }, (error: unknown) => { if (error instanceof FatalError) fail(error.message); }), VALIDATE_EVERY_MS);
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

// What the server's modules hand to each other. Types only: load it with `import type`.

export type GameName = 'trapdoors' | 'rps';
export type RealChat = 'twitch' | 'youtube';
export type Platform = RealChat | 'sim';

/**
 * What isChatMessage() has checked. The rest is still unknown: names go through sanitizeName().
 * `side` is only on the simulator's messages, when a side was given: the platform a fake chatter stands in for.
 * `sentAt` is when the message was sent, where the platform says it.
 */
export interface ChatMessage {
  platform: string;
  userId: string;
  text: string;
  displayName?: unknown;
  side?: unknown;
  sentAt?: unknown;
}
export interface ChatStatus { status: 'off' | 'connecting' | 'connected' | 'error'; detail?: string }
export type ChatState = ChatStatus & { platform: Platform };

/** What an adapter has used of YouTube's daily allowance, how long one read lasts, and why chat is read the old way, if it is. */
export interface Quota { used: number; readMs: number; oldReads: string | null }

/**
 * Every chat adapter has this shape. Adapters only turn platform messages into
 * ChatMessage objects; the game decides what a message means.
 */
export interface ChatAdapter {
  readonly platform: Platform;
  start(onMessage: (message: ChatMessage) => void, onStatus: (status: ChatStatus) => void): void | Promise<void>;
  stop(): void;
  /** Optional hint: joining opened/closed. */
  setListening?(listening: boolean): void | Promise<void>;
  /** Comes back when messages typed up to now and delivered late have had the time to arrive. */
  flush?(): Promise<void>;
  quota?(): Quota;
}

/** The Connect Twitch sign-in, as the pages see it. */
export interface TwitchSignIn {
  readonly status: 'unconfigured' | 'manual' | 'idle' | 'pending' | 'connected';
  readonly login: string | null;
  readonly message: string;
}
/** What the streamer types on Twitch's page to sign in. */
export interface SignInCode { readonly userCode: string; readonly verificationUri: string; readonly expiresAt: number }

export interface Refusal { ok: false; error: string }
export type Outcome<Data = never> = { ok: true; data?: Data } | Refusal;

// What the tests put in place of fetch and WebSocket. Only what the code uses, so a stand-in can be small.

export interface RequestOptions {
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | URLSearchParams;
  readonly signal?: AbortSignal;
}
export interface Answer { readonly ok: boolean; readonly status: number; json(): Promise<unknown> }
/** An answer that is read while it arrives. */
export interface StreamedAnswer extends Answer { readonly body: AsyncIterable<Uint8Array> | null }
export type Fetch<Given extends Answer = Answer> = (url: string, options: RequestOptions) => Promise<Given>;

/** The handlers are only ever set here, never read. */
export interface Socket {
  get onmessage(): unknown;
  set onmessage(handler: (message: { readonly data: unknown }) => void);
  get onclose(): unknown;
  set onclose(handler: () => void);
  get onerror(): unknown;
  set onerror(handler: () => void);
  close(): void;
}
export type SocketClass = new (url: string) => Socket;

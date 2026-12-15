// What the pages say, worked out from the public state. No React here, so `npm test` can run it with nothing installed.

/** @type {Record<string, string>} */
export const PLATFORM_NAMES = { twitch: 'Twitch', youtube: 'YouTube', sim: 'Fake chatter' };
/** @type {Record<string, string>} */
export const CHAT_NAMES = { twitch: 'Twitch chat', youtube: 'YouTube chat' };
const REAL_CHATS = Object.keys(CHAT_NAMES);

/**
 * @typedef {{platform: string, status: 'off' | 'connecting' | 'connected' | 'error', detail?: string}} ChatState
 * @typedef {{status: 'unconfigured' | 'manual' | 'idle' | 'pending' | 'connected', login: string | null, message: string}} TwitchSignIn
 * @typedef {{tone: 'ok' | 'bad' | 'plain', text: string}} Line
 */

/**
 * @param {number} count
 * @param {string} word
 */
export const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * @param {number} ms time left
 * @returns {string} minutes and seconds, rounded up, never below zero
 */
export function clock(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** @param {string[]} platforms */
const chatList = (platforms) => platforms.map((platform) => CHAT_NAMES[platform]).join(' and ');

/** @param {string | undefined} detail ends with a full stop, whoever wrote it */
const sentence = (detail) => (detail ? ` ${detail[0].toUpperCase()}${detail.slice(1)}${/[.!?…]$/.test(detail) ? '' : '.'}` : '');

/**
 * How Twitch is doing: the sign-in and the chat together. "Connected" is only said when the chat is being read.
 * @param {TwitchSignIn | undefined} signIn
 * @param {ChatState | undefined} chat
 * @returns {Line}
 */
export function twitchLine(signIn, chat) {
  const status = signIn?.status ?? 'unconfigured';
  if (status === 'unconfigured') return { tone: 'plain', text: 'Not set up.' };
  if (status === 'pending') return { tone: 'plain', text: 'Waiting for you to approve on Twitch…' };
  if (status === 'idle') return { tone: 'plain', text: 'Not connected.' };
  const who = signIn?.login ? `Signed in as ${signIn.login}` : 'Signed in';
  if (chat?.status === 'connected') return { tone: 'ok', text: `Connected. Reading the chat of ${chat.detail ?? 'your channel'}.` };
  if (chat?.status === 'error') return { tone: 'bad', text: `${who}, but the chat is not connected.${sentence(chat.detail)}` };
  return { tone: 'plain', text: `${who}. Connecting to the chat…${sentence(chat?.detail)}` };
}

/**
 * How YouTube is doing.
 * @param {{hasKey: boolean, videoId: string | null}} youtube
 * @param {ChatState | undefined} chat
 * @returns {Line}
 */
export function youtubeLine(youtube, chat) {
  if (!youtube.hasKey) return { tone: 'plain', text: 'Needs an API key. You add it once.' };
  if (!youtube.videoId || chat?.status === 'off') return { tone: 'plain', text: 'No stream yet. Go live, then paste the link of the stream.' };
  if (chat?.status === 'connected') return { tone: 'ok', text: `Connected.${sentence(chat.detail)}` };
  if (chat?.status === 'error') return { tone: 'bad', text: `Not connected.${sentence(chat.detail)}` };
  return { tone: 'plain', text: 'Looking for the chat of the stream…' };
}

/**
 * Which real chats play: while a round or match is on, the ones it has; otherwise the ones the next one would have.
 * @param {{phase: string, realChats: string[], chats: ChatState[]}} state
 * @param {'round' | 'match'} word
 * @returns {{hasReal: boolean, text: string}}
 */
export function realChatsLine({ phase, realChats, chats }, word) {
  /** @param {string} platform */
  const isConnected = (platform) => chats.some((chat) => chat.platform === platform && chat.status === 'connected');
  if (phase === 'idle' || phase === 'finished') {
    const ready = REAL_CHATS.filter(isConnected);
    if (ready.length) return { hasReal: true, text: `Real chats connected: ${chatList(ready)}.` };
    return { hasReal: false, text: `No real chat is connected. A ${word} opened now has only fake chatters. Connect a chat under Your chats.` };
  }
  if (!realChats.length) return { hasReal: false, text: `No real chat is in this ${word}. Only fake chatters can play.` };
  const gone = realChats.filter((platform) => !isConnected(platform));
  const dropped = gone.length ? ` ${chatList(gone)} ${gone.length > 1 ? 'are' : 'is'} not connected now: see Your chats.` : '';
  return { hasReal: true, text: `Real chats in this ${word}: ${chatList(realChats)}.${dropped}` };
}

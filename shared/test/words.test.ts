import { test } from 'node:test';
import assert from 'node:assert/strict';
import { twitchLine, youtubeLine, realChatsLine } from '../ui/words.ts';
import type { ChatState, TwitchSignIn } from '../types.ts';

const chat = (platform: ChatState['platform'], status: ChatState['status'], detail?: string): ChatState => ({ platform, status, ...(detail && { detail }) });
const signIn = (status: TwitchSignIn['status'], login: string | null = null): TwitchSignIn => ({ status, login, message: '' });

test('Twitch is called connected only when its chat is being read, not when the sign-in alone is there', () => {
  assert.deepEqual(twitchLine(signIn('connected', 'sam'), chat('twitch', 'connected', '#sam')), { tone: 'ok', text: 'Connected. Reading the chat of #sam.' });
  assert.deepEqual(twitchLine(signIn('connected', 'sam'), chat('twitch', 'error', 'Twitch refused the chat subscription (HTTP 403).')),
    { tone: 'bad', text: 'Signed in as sam, but the chat is not connected. Twitch refused the chat subscription (HTTP 403).' });
  assert.deepEqual(twitchLine(signIn('connected'), chat('twitch', 'connecting', 'connection lost, retrying')),
    { tone: 'plain', text: 'Signed in. Connecting to the chat… Connection lost, retrying.' });
  assert.equal(twitchLine(signIn('manual'), chat('twitch', 'connected', '#sam')).tone, 'ok', 'a pasted token');
  assert.equal(twitchLine(signIn('idle'), chat('twitch', 'off', 'not connected')).text, 'Not connected.');
  assert.match(twitchLine(signIn('pending'), chat('twitch', 'off')).text, /approve on Twitch/);
  assert.equal(twitchLine(undefined, chat('twitch', 'off')).text, 'Not set up.');
});

test('YouTube: no key, no link yet, looking, connected, and why not', () => {
  const on = { hasKey: true, videoId: 'dQw4w9WgXcQ' };
  assert.match(youtubeLine({ hasKey: false, videoId: null }, chat('youtube', 'off')).text, /API key/);
  assert.match(youtubeLine({ hasKey: true, videoId: null }, chat('youtube', 'off', 'no stream link yet')).text, /paste the link/);
  assert.match(youtubeLine(on, chat('youtube', 'connecting')).text, /Looking/);
  assert.deepEqual(youtubeLine(on, chat('youtube', 'connected', 'reads chat while joining or a vote is open')),
    { tone: 'ok', text: 'Connected. Reads chat while joining or a vote is open.' });
  assert.deepEqual(youtubeLine(on, chat('youtube', 'error', 'That YouTube stream has ended. Paste the link of the new one.')),
    { tone: 'bad', text: 'Not connected. That YouTube stream has ended. Paste the link of the new one.' });
});

test('the real chats: which would play, which do play, which dropped, and plainly when there are none', () => {
  const both = [chat('sim', 'connected'), chat('twitch', 'connected'), chat('youtube', 'connected')];
  const none = [chat('sim', 'connected'), chat('twitch', 'off'), chat('youtube', 'error')];
  assert.deepEqual(realChatsLine({ phase: 'idle', realChats: [], chats: both }, 'match'), { hasReal: true, text: 'Real chats connected: Twitch chat and YouTube chat.' });
  const idle = realChatsLine({ phase: 'idle', realChats: [], chats: none }, 'round');
  assert.equal(idle.hasReal, false, 'fake chatters are not a real chat');
  assert.match(idle.text, /^No real chat is connected\. A round opened now has only fake chatters\./);
  assert.deepEqual(realChatsLine({ phase: 'joining', realChats: ['twitch'], chats: both }, 'round'), { hasReal: true, text: 'Real chats in this round: Twitch chat.' });
  assert.deepEqual(realChatsLine({ phase: 'vote', realChats: ['twitch', 'youtube'], chats: none }, 'match'),
    { hasReal: true, text: 'Real chats in this match: Twitch chat and YouTube chat. Twitch chat and YouTube chat are not connected now: see Your chats.' });
  // Over: what counts now is who would be in the next one.
  assert.match(realChatsLine({ phase: 'finished', realChats: ['twitch'], chats: none }, 'match').text, /^No real chat is connected\. A match opened now/);
  assert.deepEqual(realChatsLine({ phase: 'running', realChats: [], chats: both }, 'round'), { hasReal: false, text: 'No real chat is in this round. Only fake chatters can play.' });
});

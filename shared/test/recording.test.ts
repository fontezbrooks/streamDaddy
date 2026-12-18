// Everything the server sends in three seeded games, compared with what it sent before the port to TypeScript: every
// message of /events and every answer of /api. The time is the test's own, so nothing waits and every run is the same.
// sim-vote is not used: its votes are random.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.ts';
import { sameAsRecorded } from './recorded.ts';

const TOKEN = 'test-token';
const START = 1_000_000;
/** The server's clock moves in steps of this. */
const BEAT_MS = 250;
/** A vote, its lock and its reveal, with the default settings. */
const RPS_ROUND_MS = 36_000;
/** The setting that ends every game here. When its message has arrived, all the others have too. */
const LAST = { joinSeconds: 77 };
const LAST_MESSAGE = `"joinSeconds":${LAST.joinSeconds}`;

interface Player {
  /** Sends one action and keeps the answer. */
  send(action: string, body?: object): Promise<void>;
  /** Lets the time go on. */
  pass(ms: number): void;
}

/** Every run of the server has its own random number. The rest of a message is the same each time. */
const withoutBootId = (message: string): string => message.replace(/"bootId":"[^"]+"/, '"bootId":"BOOT"');

/** The messages in the text of an event stream. */
const messagesIn = (text: string): string[] => [...text.matchAll(/^data: (.*)$/gm)].map(([, message = '']) => message);

async function readToTheEnd(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  while (!(text.includes(LAST_MESSAGE) && text.endsWith('\n\n'))) {
    const { value, done } = await reader.read();
    assert.ok(!done, 'the stream ended before the last message');
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  return text;
}

/** Plays one game on a server of its own, and compares what the server sent with the recorded file of that name. */
async function play(t: TestContext, name: string, game: (player: Player) => Promise<void>): Promise<void> {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: START });
  const app = createApp({ token: TOKEN, seed: 7 });
  await app.listen(0);
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  // The reader is taken at once: Node closes a stream that nobody reads when it clears the memory.
  const reader = (await fetch(`${base}/events`)).body?.getReader();
  assert.ok(reader);

  const answers: unknown[] = [];
  const send = async (action: string, sent: object = {}): Promise<void> => {
    const headers = { 'Content-Type': 'application/json', 'X-Control-Token': TOKEN };
    const res = await fetch(`${base}/api/${action}`, { method: 'POST', headers, body: JSON.stringify(sent) });
    const answer: unknown = await res.json();
    answers.push([action, res.status, answer]);
  };
  const pass = (ms: number): void => {
    for (let passed = 0; passed < ms; passed += BEAT_MS) t.mock.timers.tick(BEAT_MS);
  };
  await game({ send, pass });
  await send('settings', LAST);

  const messages = messagesIn(await readToTheEnd(reader)).map((message): unknown => JSON.parse(withoutBootId(message)));
  sameAsRecorded(name, { answers, messages });
}

test('a Trapdoors round sends what it sent before: joining, the drops on their beats, the winner, auto, the end', { timeout: 60_000 }, (t) => (
  play(t, 'trapdoors', async ({ send, pass }) => {
    await send('open');
    await send('sim-join', { count: 6 });
    await send('sim-say', { name: 'Zed', text: '!join' });
    pass(120_000);
    await send('settings', { auto: true });
    await send('end');
    await send('no-such-action');
  })
));

test('a match of two chats sends what it sent before: a draw, its replay, the score and the winner', { timeout: 60_000 }, (t) => (
  play(t, 'two-chats', async ({ send, pass }) => {
    await send('settings', { game: 'rps', pointsToWin: 2 });
    await send('open');
    await send('sim-join', { count: 2, side: 'twitch' });
    await send('sim-join', { count: 2, side: 'youtube' });
    await send('start');
    for (const youtube of ['!rock', '!scissors', '!scissors', '!scissors']) {
      await send('sim-say', { name: 'Ann', side: 'twitch', text: '!rock' });
      await send('sim-say', { name: 'Bob', side: 'youtube', text: youtube });
      await send('split');
      pass(RPS_ROUND_MS);
    }
  })
));

test('a match against the streamer sends what it sent before: a round with a pick and one where the house picks', { timeout: 60_000 }, (t) => (
  play(t, 'against-the-streamer', async ({ send, pass }) => {
    await send('settings', { game: 'rps', pointsToWin: 2 });
    await send('open', { versus: 'streamer' });
    await send('sim-join', { count: 2, side: 'twitch' });
    await send('start');
    for (const hand of ['paper', null]) {
      await send('sim-say', { name: 'Ann', side: 'twitch', text: '!rock' });
      if (hand) await send('pick', { hand });
      await send('picked');
      await send('split');
      pass(RPS_ROUND_MS);
    }
  })
));

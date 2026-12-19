// The hidden votes test script against dev/fake-twitch.ts. Nothing talks to the real Twitch.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { startFakeTwitch, type FakeTerm, type FakeTwitch } from '../dev/fake-twitch.ts';
import { userSettingsDir } from '../twitch-auth.ts';
import { runTest, type TestConfig } from '../dev/hidden-votes.ts';
import { at, expected, textAt } from '../read.ts';
import { until, within } from './helpers.ts';

const FAST = { settleMs: 15, takeEffectMs: 5, arriveMs: 150, retryMs: 5, reconnectMs: 5 };
const VIEWER = { id: '777', name: 'SecondAccount' };
const SECRETS = /fakestreamer|secondaccount|4242|777|fake-(access|refresh|device|term|message)/i;

let fake: FakeTwitch, dir: string, noteFile: string;
beforeEach(async () => {
  fake = await startFakeTwitch({ interval: 0 });
  dir = mkdtempSync(join(tmpdir(), 'hidden-votes-'));
  noteFile = join(dir, 'note.json');
});
afterEach(() => { fake.close(); rmSync(dir, { recursive: true, force: true }); });

type Type = (who: string, text: string) => void;
type Answer = string | ((question: string, run: { stop(): void }) => string | Promise<string>);
type Answers = readonly (readonly [question: RegExp, answer: Answer])[];
interface Streamer {
  readonly answers?: Answers;
  /** True: it did the typing. */
  readonly onType?: (line: string, who: string, type: Type) => boolean;
  readonly config?: Partial<TestConfig>;
}
interface Run { readonly done: ReturnType<typeof runTest>; readonly output: readonly string[]; stop(): void }

/**
 * A streamer who does what the script says: approves the sign-in, types the lines it shows
 * from the account it names, and answers its questions.
 * `answers` are tried first: [pattern, answer or function]. `onType` can step in for the typing.
 */
function start({ answers = [], onType, config = {} }: Streamer = {}): Run {
  const stopping = new AbortController();
  const output: string[] = [];
  let badges: readonly string[] = [];
  let patience = 100;
  const type: Type = (who, text) => fake.type(text, who === 'SECOND' ? { ...VIEWER, badges } : { id: fake.user.user_id, name: 'FakeStreamer', badges: ['broadcaster'] });
  const say = (text: string): void => {
    output.push(text);
    if (text.includes('twitch.tv/activate')) fake.approve();
    const who = text.match(/with your (SECOND|STREAMING) account/)?.[1];
    if (!who) return;
    const lines = [...text.matchAll(/^ {6}(\S.*)$/gm)].map((match) => expected(match[1], 'a line to type'));
    setImmediate(() => { for (const line of lines) if (!onType?.(line, who, type)) type(who, line); });
  };
  const usual: Answers = [
    [/Is that your streaming channel/, 'y'],
    [/\/(un)?(vip|mod) /, (question) => { const [, un, role] = expected(question.match(/\/(un)?(vip|mod) /), 'a command'); badges = un ? [] : [role === 'mod' ? 'moderator' : 'vip']; return ''; }],
    [/Can you see/, 'n'],
    [/What did Twitch show/, 'SecondAccount: your message is being held'],
    [/all right for your viewers/, 'y'],
    [/Still waiting/, () => (patience-- > 0 ? '' : 's')], // a busy computer is no reason to skip
  ];
  const ask = async (question: string): Promise<string> => {
    output.push(question);
    stopping.signal.throwIfAborted();
    const answer = [...answers, ...usual].find(([pattern]) => pattern.test(question))?.[1] ?? '';
    return typeof answer === 'function' ? answer(question, { stop: () => stopping.abort(new Error('Stopped.')) }) : answer;
  };
  const done = runTest({ say, ask, signal: stopping.signal }, { clientId: fake.clientId, noteFile, fetch: fake.fetch, WebSocket: fake.WebSocket, timing: FAST, ...config });
  return { done, output, stop: () => stopping.abort(new Error('Stopped.')) };
}
const texts = (): string[] => fake.terms.map((term) => term.text);
const line = (result: string, number: string): string => expected(result.split('\n').find((row) => row.startsWith(`${number}. `)), `an answer to question ${number}`);
const assertNothingLeft = (): void => {
  assert.equal(existsSync(noteFile), false, 'no note is left behind');
  assert.equal(fake.accessTokens.size, 0, 'the sign-in was cancelled');
  assert.ok([...fake.held.values()].every((state) => state === 'DENY'), 'every held test message was cleared');
};

test('a whole run where everything works passes every question and leaves the channel as it was', async () => {
  for (let i = 0; i < 130; i++) fake.addTerm(`own word ${i}`); // more than one page
  const before = texts();
  const { done, output } = start();
  const { ok, result } = await done;
  assert.equal(ok, true, output.join('\n'));
  for (const number of ['1', '2', '3a', '3b', '3c', '4', '5', '6']) assert.match(line(result, number), /PASS/, result);
  assert.deepEqual(texts(), before);
  assertNothingLeft();
  assert.equal(fake.held.size, 1 + 3 + 1 + 1 + 1, 'first vote, three in a row, streamer, VIP, moderator');

  const asked = expected(textAt(fake.requests.find((r) => r.path === '/oauth2/device'), 'params', 'scopes'), 'the scopes').split(' ').sort();
  assert.deepEqual(asked, ['moderator:manage:automod', 'moderator:manage:blocked_terms', 'user:read:chat']);
  const allowed = /^\/oauth2\/(device|token|validate|revoke)$|^\/helix\/(eventsub\/subscriptions|moderation\/blocked_terms|moderation\/automod\/message)$/;
  assert.ok(fake.requests.every((r) => allowed.test(r.path)), 'no chat is posted and no AutoMod setting is touched');
  assert.ok(fake.requests.filter((r) => r.path.endsWith('automod/message')).every((r) => r.params.action === 'DENY'));
  assert.doesNotMatch(result, SECRETS);
  assert.doesNotMatch(output.join('\n'), /fake-(access|refresh|device)/);
  assert.match(output.join('\n'), /!rock: held, not in chat\. The app got it from SecondAccount after \d+\.\d s/);
  assert.match(output.join('\n'), /this band will rock tonight: shown in chat/);
});

test('nothing is sent before the streamer says go, and no word is added on the wrong channel', async () => {
  let sentEarly: number | undefined;
  const { done } = start({ answers: [[/Press Enter to start/, () => { sentEarly = fake.requests.length; return ''; }], [/Is that your streaming channel/, 'n']] });
  const { ok } = await done;
  assert.equal(ok, false);
  assert.equal(sentEarly, 0);
  assert.ok(!fake.requests.some((r) => r.path.includes('blocked_terms')));
  assert.equal(fake.accessTokens.size, 0);
});

test('a plain "rock" that is caught: the other spellings are tried, and one that works is named', async () => {
  fake.ignoresPunctuation = (term) => !term.startsWith('*');
  const { result } = await start().done;
  assert.match(line(result, '4'), /PASS.*"\*!rock"/);
  assert.deepEqual(texts(), []);
  assertNothingLeft();
});

test('a plain "rock" that is caught whatever the spelling fails question 4', async () => {
  fake.ignoresPunctuation = () => true;
  const { result } = await start().done;
  assert.match(line(result, '4'), /FAIL/);
  assert.match(line(result, '1'), /PASS/);
  assertNothingLeft();
});

test('roles that Twitch does not hold are named, and a skipped role is not tried', async () => {
  fake.exempt = ['broadcaster', 'moderator'];
  const { result } = await start({ answers: [[/\/vip /, 's']] }).done;
  assert.match(line(result, '3a'), /FAIL/);
  assert.match(line(result, '3b'), /FAIL/);
  assert.match(line(result, '3c'), /NOT TRIED/);
  assert.match(line(result, '1'), /PASS/);
});

test('a role the account never got is not counted as tried', async () => {
  const { result } = await start({ answers: [[/\/(un)?mod /, '']] }).done;
  assert.match(line(result, '3b'), /NOT TRIED/);
  assert.match(line(result, '3c'), /PASS/);
});

test('a word already on the list is used but never removed, in whatever case it is written', async () => {
  const own = fake.addTerm('!Rock', { created_at: '2024-01-01T00:00:00Z' });
  const { result } = await start().done;
  assert.deepEqual(fake.terms, [own]);
  assert.match(line(result, '1'), /PASS/);
});

test('a word far down a long list is found, and one that Twitch calls the same as your own is not removed', async () => {
  const far = fake.addTerm('!rock');
  for (let i = 0; i < 130; i++) fake.addTerm(`own word ${i}`);
  const before = fake.terms;
  assert.match((await start().done).result, /list of blocked terms is as it was/);
  assert.deepEqual(fake.terms, before);
  assert.ok(!fake.requests.some((r) => r.params.text === '!rock'), 'no need to add it');

  fake.terms = [{ ...far, text: 'rock' }];
  fake.ignoresPunctuation = () => true;
  const { done, output } = start();
  await done;
  assert.deepEqual(texts(), ['rock']);
  assert.match(output.join('\n'), /"!rock" is already in your blocked terms/);
});

test('a held message the app never gets fails question 2', async () => {
  fake.addTerm('!rock', { isPrivate: true }); // private words send the app nothing
  const { result, ok } = await start({ answers: [[/Still waiting/, 'x']] }).done;
  assert.match(line(result, '2'), /FAIL/);
  assert.equal(ok, true, 'a failed answer is still a finished test');
});

test('votes that show in chat fail question 1, also when only the streamer saw them', async () => {
  const seen = await start({ answers: [[/Can you see/, 'y']] }).done;
  assert.match(line(seen.result, '1'), /FAIL/);
  fake.exempt = ['plain'];
  const leaky: Streamer['onType'] = (text, who, type) => { if (who !== 'SECOND' || !text.startsWith('!')) return false; fake.type(text, { ...VIEWER, badges: ['plain'] }); return true; };
  const { result } = await start({ onType: leaky }).done;
  assert.match(line(result, '1'), /FAIL/);
  assert.match(line(result, '2'), /FAIL/);
  assert.match(line(result, '4'), /NOT TRIED/);
});

test('a connection that drops during a step repeats the step instead of calling the vote lost', async () => {
  let dropped = false;
  const { done, output } = start({ onType: (text) => {
    if (dropped || text !== '!rock') return false;
    dropped = true;
    expected(fake.sockets.at(-1), 'a connection').drop();
    return true;
  } });
  const { result } = await done;
  assert.ok(dropped);
  assert.match(output.join('\n'), /connection to Twitch dropped/i);
  assert.match(line(result, '1'), /PASS/);
  assert.match(line(result, '2'), /PASS/);
});

test('the second account must be a plain viewer, not the streamer', async () => {
  let tries = 0;
  const { done, output } = start({ onType: (text, who, type) => { if (!text.startsWith('hello') || tries++) return false; type('STREAMING', text); return true; } });
  await done;
  assert.match(output.join('\n'), /came from your streaming account/i);
  assert.ok(tries > 1);
});

test('stopping in the middle removes the words, clears held messages and says what was not tried', async () => {
  const own = fake.addTerm('my own word');
  const run = start({ answers: [[/Can you see/, (_, { stop }) => { stop(); throw new Error('Stopped.'); }]] });
  const { ok, result } = await run.done;
  assert.equal(ok, false);
  assert.deepEqual(fake.terms, [own]);
  assertNothingLeft();
  assert.match(line(result, '5'), /NOT TRIED/);
});

test('a role still given when the test stops is named, so the streamer can take it back', async () => {
  const run: Run = start({ onType: (text) => { if (text.startsWith('hello as')) { run.stop(); return true; } return false; } });
  await run.done;
  assert.match(run.output.at(-1) + run.output.join('\n'), /Still to do[^]*\/unvip secondaccount/);
});

test('after a crash the next start removes what the last one added, and nothing else', async () => {
  const own = fake.addTerm('my own word');
  let reached = (): void => {};
  const crashed = new Promise<void>((resolve) => { reached = resolve; });
  start({ answers: [[/Can you see/, () => { reached(); return new Promise(() => {}); }]] }); // never answers: as if killed here
  await crashed;
  assert.deepEqual(texts(), ['!scissors', '!paper', '!rock', 'my own word']);
  const note = readFileSync(noteFile, 'utf8');
  assert.doesNotMatch(note, /fake-(access|refresh|device)/, 'the note holds no token');
  for (const socket of fake.sockets) socket.close(); // a killed program hears nothing more
  const leftHeld = [...fake.held.keys()];
  assert.equal(leftHeld.length, 1);

  let termsAtFirstStep: string[] | undefined;
  const second = start({ onType: (text) => { termsAtFirstStep ??= texts(); return false; } });
  assert.equal((await second.done).ok, true);
  assert.deepEqual(termsAtFirstStep, ['my own word']);
  assert.deepEqual(fake.terms, [own]);
  assert.equal(fake.held.get(expected(leftHeld[0], 'a held message')), 'DENY');
  assert.equal(existsSync(noteFile), false);
});

test('a crash between asking and the answer: only a word made at that moment is removed', async () => {
  const askedAt = Date.now();
  fake.addTerm('!rock'); // the request arrived, the answer did not
  const old = fake.addTerm('!paper', { created_at: '2024-01-01T00:00:00Z' });
  writeFileSync(noteFile, JSON.stringify({ channel: '4242', terms: [{ text: '!rock', askedAt, id: null }, { text: '!paper', askedAt, id: null }], held: [] }));
  const { done, output } = start();
  await done;
  assert.deepEqual(fake.terms, [old]);
  assert.match(output.join('\n'), /"!paper".*left it alone/);
});

test('a word someone else adds while the test is waiting is not taken for its own', async () => {
  let own: FakeTerm | undefined;
  const { done } = start({ onType: (text) => { if (text.startsWith('hello ')) own ??= fake.addTerm('!rock'); return false; } });
  await done;
  assert.deepEqual(fake.terms, [own]);
});

test('a word whose answer got lost, or that was being added when the test was stopped, is removed too', async () => {
  const losing: TestConfig['fetch'] = async (url, init) => {
    const response = await fake.fetch(url, init);
    if (init.method === 'POST' && String(url).includes('blocked_terms')) throw new Error('the answer got lost');
    return response;
  };
  const lost = await start({ config: { fetch: losing } }).done;
  assert.equal(lost.ok, false);
  assert.deepEqual(texts(), []);
  assertNothingLeft();

  const run: Run = start({ config: { fetch: (url, init) => { if (init.method === 'POST' && String(url).includes('blocked_terms')) run.stop(); return fake.fetch(url, init); } } });
  assert.equal((await run.done).ok, false);
  assert.ok(fake.requests.filter((r) => r.params.text === '!rock').length >= 2, 'the word did reach Twitch');
  assert.deepEqual(texts(), []);
  assertNothingLeft();
});

test('the time of asking is fresh, so a lost answer is recognised after a long wait', async () => {
  let passed = 0;
  const slow: TestConfig['fetch'] = async (url, init) => {
    const isTerms = String(url).includes('blocked_terms');
    const response = await fake.fetch(url, init);
    if (isTerms && init.method === 'POST') { fake.terms = fake.terms.map((term) => ({ ...term, created_at: new Date(Date.now() + passed).toISOString() })); throw new Error('lost'); }
    return new Response(response.body, { status: response.status, headers: { date: new Date(Date.now() + passed).toUTCString() } });
  };
  await start({ config: { fetch: slow }, onType: (text) => { if (text.startsWith('hello ')) passed += 5 * 60_000; return false; } }).done;
  assert.deepEqual(texts(), []);
});

test("the streamer's own message held before the words are on does not end the test", async () => {
  const own = fake.addTerm('spoiler');
  const { done } = start({ onType: (text, who, type) => { if (text.startsWith('hello ')) type('STREAMING', 'spoiler'); return false; } });
  assert.equal((await done).ok, true);
  assert.deepEqual(fake.terms, [own]);
});

test('when Twitch moves the connection the test carries on there', async () => {
  let moved = false;
  const { done } = start({ onType: (text) => {
    if (moved || text !== '!rock') return false;
    moved = true;
    expected(fake.sockets.at(-1), 'a connection').move();
    return false;
  } });
  const { result } = await done;
  assert.ok(moved);
  assert.equal(fake.sockets.filter((socket) => !socket.closed).length, 0);
  for (const number of ['1', '2', '5']) assert.match(line(result, number), /PASS/);
});

test("the result keeps the streamer's words but not the names", async () => {
  const { result } = await start({ answers: [[/What did Twitch show/, 'Hey SecondAccount, FakeStreamer will review it']] }).done;
  assert.match(line(result, '6'), /"Hey \(name\), \(name\) will review it"/);
});

test('a sentence that never arrived anywhere proves nothing about a plain "rock"', async () => {
  fake.addTerm('tonight', { isPrivate: true });
  const first = await start({ answers: [[/Still waiting/, 'x']] }).done;
  assert.match(line(first.result, '4'), /NOT TRIED/);

  fake.terms = [];
  fake.addTerm('they', { isPrivate: true }); // swallows the sentence of the other spellings
  fake.ignoresPunctuation = (term) => !term.startsWith('*');
  const second = await start({ answers: [[/Still waiting/, 'x']] }).done;
  assert.match(line(second.result, '4'), /FAIL/);
});

test('with all three words already on the list the held test messages are still cleared', async () => {
  for (const word of ['!rock', '!paper', '!scissors']) fake.addTerm(word);
  const before = fake.terms;
  assert.equal((await start().done).ok, true);
  assert.deepEqual(fake.terms, before);
  assert.equal(fake.held.size, 7);
  assertNothingLeft();
});

for (const word of ['!scissors', '!paper', '!rock']) {
  test(`votes typed during the clean-up, while ${word} is being removed, are cleared too`, async () => {
    let typed = 0;
    const typing: TestConfig['fetch'] = (url, init) => {
      const id = new URL(String(url)).searchParams.get('id');
      const isNow = init.method === 'DELETE' && fake.terms.some((term) => term.id === id && term.text === word);
      for (const { text } of isNow ? fake.terms : []) { typed += 1; fake.type(text, VIEWER); }
      return fake.fetch(url, init);
    };

    const { ok, result } = await start({ config: { fetch: typing } }).done;

    assert.equal(ok, true);
    assert.ok(typed > 0, 'votes were typed');
    assert.match(result, /the test's words are gone/);
    assert.deepEqual(texts(), []);
    assertNothingLeft();
  });
}

/**
 * A vote typed just before the last word is removed, and a Twitch that is late to tell the app that it holds it: not
 * until `tell` is called. `onTyped` is called when it was typed, `onClear` before each held message is cleared after that.
 */
const lateVote = ({ onTyped = () => {}, onClear = () => undefined }: { onTyped?(): void; onClear?(): Response | undefined } = {}) => {
  let isTyped = false;
  let tell = (): void => {};
  class WebSocket extends fake.WebSocket {
    override receive(frame: unknown): void {
      if (isTyped && at(frame, 'metadata', 'subscription_type') === 'automod.message.hold') tell = () => super.receive(frame);
      else super.receive(frame);
    }
  }
  const fetch: TestConfig['fetch'] = async (url, init) => {
    const last = fake.terms.length === 1 ? fake.terms[0] : undefined;
    if (!isTyped && init.method === 'DELETE' && last && String(url).includes(last.id)) {
      isTyped = true;
      fake.type(last.text, VIEWER);
      onTyped();
    }
    return (isTyped && String(url).includes('automod/message') && onClear()) || fake.fetch(url, init);
  };
  const tellOnce = (): void => { const now = tell; tell = () => {}; now(); };
  return { config: { fetch, WebSocket }, tell: tellOnce };
};
const stillHeld = (): number => [...fake.held.values()].filter((state) => state === 'held').length;
const cleanUpIn = (result: string): string => expected(result.match(/^Clean-up: .*$/m)?.[0], 'what the result says about the clean-up');
/** The place Twitch's help gives for held messages. */
const WHERE_TO_LOOK = /AutoMod Queue in Mod View/;

test('a vote typed during the clean-up whose notice comes late is cleared too', async () => {
  const vote = lateVote({ onTyped: () => { setTimeout(() => vote.tell(), 50); } });
  const { ok, result } = await start({ config: { ...vote.config, timing: { ...FAST, takeEffectMs: 400 } } }).done;
  assert.equal(ok, true);
  assert.equal(fake.held.size, 8, 'the seven of the test, and the late one');
  assert.match(result, /the test's words are gone/);
  assertNothingLeft();
});

test('a notice that comes while another held message is being cleared is not missed', async () => {
  const vote = lateVote({ onClear: () => { vote.tell(); return undefined; } });
  const { ok } = await start({ config: vote.config }).done;
  assert.equal(ok, true);
  assert.equal(fake.held.size, 8);
  assertNothingLeft();
});

test('a notice that comes after the wait: the result does not say all is clean, and says where to look', async () => {
  const vote = lateVote();
  const { result } = await start({ config: vote.config }).done;
  vote.tell();
  assert.equal(stillHeld(), 1);
  assert.match(cleanUpIn(result), WHERE_TO_LOOK);
});

test('with no vote typed the clean-up listens once for late notices, and then ends', async () => {
  let goneAt = NaN, endedAt = NaN;
  const watching: TestConfig['fetch'] = (url, init) => {
    if (init.method === 'DELETE') goneAt = performance.now();
    if (String(url).includes('/revoke')) endedAt = performance.now();
    return fake.fetch(url, init);
  };
  const { done, output } = start({ config: { fetch: watching, timing: { ...FAST, takeEffectMs: 100, arriveMs: 60_000 } } });
  const { ok, result } = await within(done, 'the clean-up to end');
  assert.equal(ok, true);
  assert.ok(endedAt - goneAt >= 100, `it listened for ${endedAt - goneAt} ms`);
  assert.equal(output.filter((text) => /I listen .* more/.test(text)).length, 1);
  assert.match(cleanUpIn(result), WHERE_TO_LOOK, 'Twitch has no list of held messages, so it cannot know');
  assertNothingLeft();
});

test('a held message that cannot be cleared is named, with where to look, and the next start clears it', async () => {
  let isBroken = true;
  const vote = lateVote({ onTyped: () => { setImmediate(() => vote.tell()); }, onClear: () => (isBroken ? new Response('{}', { status: 500 }) : undefined) });
  const { done, output } = start({ config: vote.config });
  const { ok, result } = await done;
  assert.equal(ok, false);
  assert.deepEqual(texts(), []);
  assert.match(cleanUpIn(result), /NOT DONE/);
  assert.match(cleanUpIn(result), WHERE_TO_LOOK);
  assert.doesNotMatch(result + output.join('\n'), /still blocked|still be in your blocked terms/i, 'the words are gone');
  assert.equal(output.filter((text) => /I listen .* more/.test(text)).length, 1, 'another try does not listen again');
  assert.equal(stillHeld(), 1);

  isBroken = false;
  assert.equal((await start().done).ok, true);
  assertNothingLeft();
});

test('a connection lost during the clean-up: the result says that a held message may be left, and where to look', async () => {
  const { config } = lateVote({ onTyped: () => expected(fake.sockets.at(-1), 'a connection').drop() });
  const { result } = await start({ config }).done;
  assert.equal(stillHeld(), 1);
  assert.match(cleanUpIn(result), /not listening to Twitch all the time/);
  assert.match(cleanUpIn(result), WHERE_TO_LOOK);
});

test('after a crash nobody knows which messages were held since: the next start says where to look', async () => {
  const left = fake.addTerm('!rock');
  fake.type('!rock', VIEWER); // nobody is listening
  writeFileSync(noteFile, JSON.stringify({ channel: '4242', terms: [{ text: '!rock', askedAt: Date.now(), id: left.id }], held: [] }));
  const { done, output } = start();
  await done;
  assert.equal(stillHeld(), 1);
  const about = expected(output.find((text) => /the last run are gone/.test(text)), 'what it says about the last run');
  assert.match(about, WHERE_TO_LOOK);
});

test('a held message the test did not ask for is not cleared, also when a test account sent it', async () => {
  fake.addTerm('spoiler');
  const run = start({ answers: [[/Can you see/, () => { fake.type('a spoiler', VIEWER); fake.type('I say !paper', VIEWER); return 'n'; }]] });
  await run.done;
  assert.equal([...fake.held.values()].filter((state) => state === 'held').length, 2);
  assert.match(run.output.join('\n'), /1 other message/);
});

test('leftovers on another channel are never touched from this one', async () => {
  writeFileSync(noteFile, JSON.stringify({ channel: '9', terms: [{ text: '!rock', askedAt: 1, id: 'x' }], held: [] }));
  const { ok } = await start().done;
  assert.equal(ok, false);
  assert.ok(!fake.requests.some((r) => r.path.includes('blocked_terms')));
  assert.equal(existsSync(noteFile), true);
});

test('if Twitch cannot be reached for the clean-up, the words are named and the next start removes them', async () => {
  const run = start({ answers: [[/Can you see/, (_, { stop }) => { fake.down = true; stop(); throw new Error('Stopped.'); }]] });
  assert.equal((await run.done).ok, false);
  assert.match(run.output.join('\n'), /!rock[^]*blocked terms/i);
  assert.match(run.output.join('\n'), WHERE_TO_LOOK, 'the held vote was not cleared either');
  assert.equal(existsSync(noteFile), true);
  fake.down = false;
  assert.equal((await start().done).ok, true);
  assert.deepEqual(texts(), []);
  assert.equal(existsSync(noteFile), false);
});

test("another viewer's message caught by the test's words is left for the streamer to decide", async () => {
  const run = start({ answers: [[/Can you see/, () => { fake.type('!paper', { id: '31337', name: 'Bystander' }); return 'n'; }]] });
  const { ok } = await run.done;
  assert.equal(ok, true);
  assert.equal([...fake.held.values()].filter((state) => state === 'held').length, 1);
  assert.match(run.output.join('\n'), /1 other message/);
});

test('Ctrl+C in a real process cleans up, and the saved sign-in of the app is not touched', async () => {
  const env = { ...process.env, HOME: dir, APPDATA: dir, XDG_CONFIG_HOME: join(dir, 'config') };
  const settings = userSettingsDir({ env, home: dir });
  mkdirSync(settings, { recursive: true });
  const saved = join(settings, 'twitch-tokens.json');
  writeFileSync(saved, 'the app put this here');
  const script = `
    import { startFakeTwitch } from './dev/fake-twitch.ts';
    import { main } from './dev/hidden-votes.ts';
    const fake = await startFakeTwitch({ interval: 0 });
    fake.addTerm('my own word');
    process.on('message', (text) => (text === 'approve' ? fake.approve() : fake.type(text, { id: '777', name: 'SecondAccount' })));
    await main({ clientId: fake.clientId, fetch: fake.fetch, WebSocket: fake.WebSocket, timing: ${JSON.stringify(FAST)} });
    process.send({ terms: fake.terms.map((term) => term.text), tokens: fake.accessTokens.size, code: process.exitCode });
    process.disconnect();
    fake.close();`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: dirname(import.meta.dirname), env, stdio: ['pipe', 'pipe', 'inherit', 'ipc'] });
  let output = '';
  let end: unknown;
  const [typed, printed] = [expected(child.stdin, 'its input'), expected(child.stdout, 'its output')];
  printed.on('data', (chunk) => { output += chunk; });
  child.on('message', (message) => { end = message; });
  const exited = new Promise((resolve) => child.on('exit', resolve));
  try {
    await until(() => output.includes('Press Enter to start'), 'the first question');
    typed.write('\n');
    await until(() => output.includes('activate'), 'the address to sign in at');
    child.send('approve');
    await until(() => output.includes('Is that your streaming channel'), 'the question about the channel');
    typed.write('y\n');
    await until(() => /hello \d+/.test(output), 'the line that says hello');
    child.send(expected(output.match(/hello \d+/)?.[0], 'a line to type'));
    await until(() => output.includes('      !rock'), 'the first vote to type');
    assert.equal(existsSync(join(settings, 'hidden-votes-test.json')), true);
    child.kill('SIGINT');
    await exited;
  } finally { child.kill('SIGKILL'); }
  assert.deepEqual(end, { terms: ['my own word'], tokens: 0, code: 1 });
  assert.equal(readFileSync(saved, 'utf8'), 'the app put this here');
  assert.equal(existsSync(join(settings, 'hidden-votes-test.json')), false);
});

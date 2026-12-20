// Everything here runs against dev/fake-twitch.ts, a local stand-in. Nothing talks to the real Twitch.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, statSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeTwitch } from '../dev/fake-twitch.ts';
import { createTwitchAuth, moveSavedSignIn, userSettingsDir, type TwitchAuth, type TwitchAuthConfig, type TwitchAuthDeps } from '../twitch-auth.ts';
import { createTwitchAdapter } from '../adapters/twitch.ts';
import { at, expected, isObject, messageOf, textAt } from '../read.ts';
import { post } from '../ui/requests.ts';
import { appWith, serviceThatHangs, SHORT_MS, tick, TOKEN, until, WAYS_TO_HANG, within } from './helpers.ts';
import type { ChatStatus, Fetch, SignInCode } from '../types.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/** A stand-in for Twitch, an empty folder and a clock, for one test. `make` makes the sign-in; made again, it is the one after a restart. */
const twitchFor = async (t: TestContext) => {
  const fake = await startFakeTwitch({ interval: 0 });
  const dir = mkdtempSync(join(tmpdir(), 'streamdaddy-'));
  const tokenFile = join(dir, 'tokens.json');
  let clock = Date.now();
  let made: readonly TwitchAuth[] = [];
  // A sign-in that waits for the streamer asks again and again. One that is left waiting would keep a failed test from ending.
  t.after(async () => {
    for (const auth of made) await auth.disconnect();
    fake.close();
  });
  let asked = 0, sleeps = 0, slept = Promise.resolve();
  const fetch: Fetch = (url, options) => { asked += 1; return fake.fetch(url, options); };
  const sleep = (): Promise<void> => { sleeps += 1; slept = tick(); return slept; };
  const make = (config: Partial<TwitchAuthConfig> = {}, deps: TwitchAuthDeps = {}): TwitchAuth => {
    const auth = createTwitchAuth({ clientId: fake.clientId, tokenFile, ...config }, { fetch, sleep, now: () => clock, ...deps });
    made = [...made, auth];
    return auth;
  };
  /** Everything in the saved file. The two tokens have to be there. */
  const saved = () => {
    const file: unknown = JSON.parse(readFileSync(tokenFile, 'utf8'));
    if (!isObject(file)) throw new Error('Expected an object in the saved file.');
    const [accessToken, refreshToken] = [expected(textAt(file, 'accessToken'), 'an access token'), expected(textAt(file, 'refreshToken'), 'a refresh token')];
    return { ...file, accessToken, refreshToken, clientId: file.clientId, login: file.login };
  };
  const connectAndApprove = async (auth: TwitchAuth): Promise<SignInCode | undefined> => {
    const started = await auth.connect();
    assert.equal(started.ok, true);
    fake.approve();
    await until(() => auth.state.status === 'connected', 'connected');
    return started.data;
  };
  /** The sign-in no longer waits: its last sleep is over, and it neither asked Twitch nor went to sleep again. */
  const hasStopped = async (): Promise<void> => {
    const before = [asked, sleeps];
    await slept;
    await tick();
    assert.deepEqual([asked, sleeps], before, 'Twitch is not asked again');
  };
  return { fake, dir, tokenFile, make, saved, connectAndApprove, hasStopped, pass: (ms: number): void => { clock += ms; } };
};

test('with no client ID the button says what is missing and nothing is sent', async (t) => {
  const { fake, make } = await twitchFor(t);
  const auth = make({ clientId: '' });
  assert.equal(auth.state.status, 'unconfigured');
  assert.match(auth.state.message, /TWITCH_CLIENT_ID/);
  const result = await auth.connect();
  assert.equal(result.ok, false);
  assert.match(result.error, /TWITCH_CLIENT_ID/);
  assert.equal(fake.requests.length, 0);
});

test('TWITCH_ACCESS_TOKEN wins: the button is off and explains why', async (t) => {
  const { fake, make } = await twitchFor(t);
  const auth = make({ manualToken: 'MANUAL' });
  assert.equal(auth.state.status, 'manual');
  assert.match(auth.state.message, /TWITCH_ACCESS_TOKEN/);
  assert.equal((await auth.connect()).ok, false);
  assert.equal(fake.requests.length, 0);
});

test('connect asks Twitch for a code with only the chat scope, then waits', async (t) => {
  const { fake, make } = await twitchFor(t);
  const auth = make();
  const result = await auth.connect();
  assert.equal(result.ok, true);
  const code = expected(result.data, 'a code');
  assert.match(code.userCode, /^FAKE/);
  assert.match(code.verificationUri, /^https:\/\/www\.twitch\.tv\/activate/);
  assert.equal(auth.state.status, 'pending');
  assert.deepEqual(fake.requests[0], { path: '/oauth2/device', params: { client_id: fake.clientId, scopes: 'user:read:chat' }, token: '' });
  // The code is for the dashboard only: it is not in the state every view receives.
  assert.ok(!JSON.stringify(auth.state).includes(code.userCode));
  // Pressing the button again shows the same code instead of starting over.
  assert.deepEqual(at(await auth.connect(), 'data'), code);
  assert.equal(fake.requests.filter((r) => r.path === '/oauth2/device').length, 1);
  await auth.disconnect();
});

test('after approval the tokens are saved in one private file and never appear in the state', async (t) => {
  const { fake, dir, tokenFile, make, saved, connectAndApprove } = await twitchFor(t);
  const auth = make();
  await connectAndApprove(auth);
  const file = saved();
  assert.match(file.accessToken, /^fake-access-/);
  assert.match(file.refreshToken, /^fake-refresh-/);
  assert.equal(file.clientId, fake.clientId);
  if (process.platform !== 'win32') assert.equal(statSync(tokenFile).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(dir), ['tokens.json'], 'no temporary file is left behind');
  assert.equal(auth.tokens.get(), file.accessToken);
  const state = JSON.stringify(auth.state);
  assert.ok(!state.includes(file.accessToken) && !state.includes(file.refreshToken) && !state.includes('fake-device'));
  const poll = expected(fake.requests.find((r) => r.path === '/oauth2/token'), 'a question for the tokens');
  assert.equal(poll.params.grant_type, 'urn:ietf:params:oauth:grant-type:device_code');
  assert.equal(poll.params.scopes, 'user:read:chat');
  assert.equal(poll.params.client_secret, undefined);
});

test('a refused sign-in says so in plain words', async (t) => {
  const { fake, tokenFile, make } = await twitchFor(t);
  const auth = make();
  await auth.connect();
  fake.deny();
  await until(() => auth.state.status === 'idle', 'idle');
  assert.match(auth.state.message, /refused/i);
  assert.equal(existsSync(tokenFile), false);
});

test('a code that Twitch no longer accepts says it ran out', async (t) => {
  const { fake, make } = await twitchFor(t);
  const auth = make();
  await auth.connect();
  fake.expireCode();
  await until(() => auth.state.status === 'idle', 'idle');
  assert.match(auth.state.message, /code ran out/i);
});

test('a code that passes its time limit stops being polled', async (t) => {
  const { make, hasStopped, pass } = await twitchFor(t);
  const auth = make();
  await auth.connect();
  pass(31 * 60 * 1000);
  await until(() => auth.state.status === 'idle', 'idle');
  assert.match(auth.state.message, /code ran out/i);
  await hasStopped();
});

test('cancel stops the waiting', async (t) => {
  const { fake, tokenFile, make, hasStopped } = await twitchFor(t);
  const auth = make();
  await auth.connect();
  await auth.disconnect();
  assert.equal(auth.state.status, 'idle');
  fake.approve();
  await hasStopped();
  assert.equal(auth.state.status, 'idle');
  assert.equal(existsSync(tokenFile), false);
});

test('no network when connecting gives a plain message', async (t) => {
  const { make } = await twitchFor(t);
  const auth = make({}, { fetch: async () => { throw new TypeError('fetch failed'); } });
  const result = await auth.connect();
  assert.equal(result.ok, false);
  assert.match(result.error, /could not reach twitch/i);
  assert.equal(auth.state.status, 'idle');
});

test('a wrong client ID gives a plain message', async (t) => {
  const { make } = await twitchFor(t);
  const result = await make({ clientId: 'someone-else' }).connect();
  assert.equal(result.ok, false);
  assert.match(result.error, /TWITCH_CLIENT_ID/);
});

test('a network failure while waiting is ridden out', async (t) => {
  const { fake, make } = await twitchFor(t);
  const auth = make();
  await auth.connect();
  fake.down = true;
  await until(() => /trouble reaching twitch/i.test(auth.state.message), 'trouble message');
  assert.equal(auth.state.status, 'pending');
  fake.down = false;
  fake.approve();
  await until(() => auth.state.status === 'connected', 'connected');
  assert.equal(auth.state.message, '');
});

test('refresh saves the new refresh token before the new access token is used', async (t) => {
  const { fake, make, saved, connectAndApprove } = await twitchFor(t);
  const usedBeforeSaved: string[] = [];
  const watchingFetch: Fetch = (url, init) => {
    const token = (init?.headers?.Authorization ?? '').replace(/^(OAuth|Bearer) /, '');
    if (token && saved().accessToken !== token) usedBeforeSaved.push(token);
    return fake.fetch(url, init);
  };
  const auth = make({}, { fetch: watchingFetch });
  await connectAndApprove(auth);
  const first = saved();
  fake.expireAccess();

  // The adapter finds the token dead (401), refreshes, and carries on.
  const adapter = createTwitchAdapter({ tokens: auth.tokens }, { fetch: watchingFetch, WebSocket: fake.WebSocket });
  const statuses: ChatStatus[] = [];
  await adapter.start(() => {}, (s) => statuses.push(s));
  await until(() => statuses.at(-1)?.status === 'connected', 'adapter connected');
  adapter.stop();

  const second = saved();
  assert.notEqual(second.refreshToken, first.refreshToken);
  assert.notEqual(second.accessToken, first.accessToken);
  assert.equal(auth.tokens.get(), second.accessToken);
  assert.deepEqual(usedBeforeSaved, []);
  const refresh = expected(fake.requests.find((r) => r.params.grant_type === 'refresh_token'), 'a refresh');
  assert.deepEqual(refresh.params, { client_id: fake.clientId, grant_type: 'refresh_token', refresh_token: first.refreshToken });
  assert.equal(auth.state.login, 'fakestreamer');
  // The login is written to the file in the background, after the chat is already connected.
  await until(() => saved().login === 'fakestreamer', 'the login in the saved file');
});

test('two refreshes at once spend the one-time refresh token only once', async (t) => {
  const { fake, make, connectAndApprove } = await twitchFor(t);
  const auth = make();
  await connectAndApprove(auth);
  await Promise.all([auth.tokens.refresh(), auth.tokens.refresh(), auth.tokens.refresh()]);
  assert.equal(fake.requests.filter((r) => r.params.grant_type === 'refresh_token').length, 1);
  assert.equal(auth.state.status, 'connected');
});

test('the saved sign-in is picked up after a restart', async (t) => {
  const { make, saved, connectAndApprove } = await twitchFor(t);
  await connectAndApprove(make());
  const again = make();
  assert.equal(again.state.status, 'idle');
  await again.load();
  assert.equal(again.state.status, 'connected');
  assert.equal(again.tokens.get(), saved().accessToken);
});

test('a saved sign-in from another client ID is ignored', async (t) => {
  const { make, connectAndApprove } = await twitchFor(t);
  await connectAndApprove(make());
  const other = make({ clientId: 'another-app' });
  await other.load();
  assert.equal(other.state.status, 'idle');
  assert.equal(other.tokens.get(), null);
});

test('a damaged token file is reported, not crashed on', async (t) => {
  const { tokenFile, make } = await twitchFor(t);
  writeFileSync(tokenFile, '{not json');
  const auth = make();
  await auth.load();
  assert.equal(auth.state.status, 'idle');
  assert.match(auth.state.message, /could not be read/i);
});

test('a revoked sign-in asks to connect again and deletes the file', async (t) => {
  const { fake, tokenFile, make, saved, connectAndApprove } = await twitchFor(t);
  const auth = make();
  await connectAndApprove(auth);
  const old = saved();
  fake.revokeAll();
  await assert.rejects(auth.tokens.refresh(), (error) => at(error, 'fatal') === true && !messageOf(error).includes(old.refreshToken));
  assert.equal(auth.state.status, 'idle');
  assert.match(auth.state.message, /no longer accepts/i);
  assert.match(auth.state.message, /Connect Twitch/);
  assert.equal(existsSync(tokenFile), false);
  assert.equal(auth.tokens.get(), null);
});

test('a sign-in unused for 30 days says it ran out and asks to connect again', async (t) => {
  const { fake, tokenFile, make, connectAndApprove, pass } = await twitchFor(t);
  const auth = make();
  await connectAndApprove(auth);
  fake.revokeAll(); // what Twitch does to a Public app's refresh token after 30 days
  pass(31 * DAY_MS);
  await assert.rejects(auth.tokens.refresh(), { fatal: true });
  assert.match(auth.state.message, /30 days/);
  assert.match(auth.state.message, /Connect Twitch/);
  assert.equal(existsSync(tokenFile), false);
});

test('a network failure during refresh keeps the sign-in', async (t) => {
  const { fake, make, saved, connectAndApprove } = await twitchFor(t);
  const auth = make();
  await connectAndApprove(auth);
  const before = saved();
  fake.down = true;
  await assert.rejects(auth.tokens.refresh(), (error) => !at(error, 'fatal'));
  assert.equal(auth.state.status, 'connected');
  assert.deepEqual(saved(), before);
  fake.down = false;
  await auth.tokens.refresh();
  assert.notEqual(saved().refreshToken, before.refreshToken);
});

// --- Twitch takes a request and then hangs ---

/** A sign-in with a short limit, and a Twitch that can hang. */
const twitchThatHangs = async (t: TestContext, status?: number) => {
  const { network, asked, fetchOr } = await serviceThatHangs(t, status);
  const made = await twitchFor(t);
  return { ...made, network, asked, auth: made.make({}, { fetch: fetchOr(made.fake.fetch), limitMs: SHORT_MS }) };
};

for (const [what, status] of WAYS_TO_HANG) {
  test(`Twitch ${what} when connecting: the streamer is told, and pressing again asks again`, async (t) => {
    const { network, asked, auth } = await twitchThatHangs(t, status);
    network.hangs = true;
    for (const presses of [1, 2]) {
      const result = await within(auth.connect(), 'an end to the press');
      assert.equal(result.ok, false);
      assert.match(result.error, /could not reach twitch/i);
      assert.equal(auth.state.status, 'idle');
      assert.equal(asked.length, presses);
    }
    network.hangs = false;
    assert.equal((await auth.connect()).ok, true);
  });

  test(`Twitch ${what} while the sign-in waits: it is ridden out`, async (t) => {
    const { fake, network, asked, auth } = await twitchThatHangs(t, status);
    await auth.connect();
    network.hangs = true;
    await until(() => asked.length >= 2, 'another try');
    assert.equal(auth.state.status, 'pending');
    assert.match(auth.state.message, /trouble reaching twitch/i);
    network.hangs = false;
    fake.approve();
    await until(() => auth.state.status === 'connected', 'connected');
    assert.equal(auth.state.message, '');
  });

  test(`Twitch ${what} when disconnecting: the sign-in is gone from this computer all the same`, async (t) => {
    const { network, asked, auth, tokenFile, connectAndApprove } = await twitchThatHangs(t, status);
    await connectAndApprove(auth);
    network.hangs = true;
    assert.deepEqual(await within(auth.disconnect(), 'an end to the press'), { ok: true });
    assert.deepEqual(asked, ['/oauth2/revoke']);
    assert.equal(existsSync(tokenFile), false);
  });
}

// 400 is how Twitch says that a sign-in is over. Cut off in the middle it says nothing yet.
for (const [what, status] of [...WAYS_TO_HANG, ['stops in the middle of a refusal', 400]] as const) {
  test(`Twitch ${what} when the sign-in is renewed: the saved one is kept, and the next try renews it`, async (t) => {
    const { network, asked, auth, saved, connectAndApprove } = await twitchThatHangs(t, status);
    await connectAndApprove(auth);
    const before = saved();
    network.hangs = true;
    await assert.rejects(within(auth.tokens.refresh(), 'an end to the renewal'), (error) => !at(error, 'fatal') && /could not reach twitch/i.test(messageOf(error)));
    assert.equal(asked.length, 1, 'the one-time token is not sent again by itself');
    assert.equal(auth.state.status, 'connected');
    assert.equal(auth.tokens.get(), before.accessToken);
    assert.deepEqual(saved(), before);
    network.hangs = false;
    await auth.tokens.refresh();
    assert.notEqual(saved().refreshToken, before.refreshToken);
  });
}

test('a press on the page waits longer for the server than the server waits for Twitch, so the page shows what is wrong', async (t) => {
  const { make } = await twitchFor(t);
  const limits: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (ms: number) => { limits.push(ms); return timeout(ms); });
  const auth = make({}, { fetch: async () => { throw new TypeError('fetch failed'); } });
  const { base } = await appWith(t, { twitch: { auth } });
  const { error } = await post('twitch-connect', {}, { base, token: TOKEN });
  assert.match(String(error), /could not reach twitch/i);
  const [page, server] = limits;
  assert.ok(expected(server, 'a limit of the server') + 500 <= expected(page, 'a limit of the page'), `${limits}`);
});

test('disconnect revokes the token at Twitch, deletes the file and stops', async (t) => {
  const { fake, tokenFile, make, saved, connectAndApprove } = await twitchFor(t);
  const auth = make();
  await connectAndApprove(auth);
  const { accessToken } = saved();
  assert.deepEqual(await auth.disconnect(), { ok: true });
  assert.equal(auth.state.status, 'idle');
  assert.equal(auth.tokens.get(), null);
  assert.equal(existsSync(tokenFile), false);
  assert.deepEqual(fake.requests.at(-1), { path: '/oauth2/revoke', params: { client_id: fake.clientId, token: accessToken }, token: '' });
  assert.equal(fake.accessTokens.has(accessToken), false);
});

test('when the file cannot be written the sign-in still works and the streamer is told', async (t) => {
  const { dir, make, connectAndApprove } = await twitchFor(t);
  rmSync(dir, { recursive: true });
  const auth = make();
  await connectAndApprove(auth);
  assert.match(auth.state.message, /could not be saved/i);
  assert.ok(auth.tokens.get());
});

// --- the saved sign-in lives in the user's own settings folder ---

test('the settings folder is the right one for each operating system', () => {
  assert.equal(userSettingsDir({ platform: 'darwin', env: {}, home: '/Users/sam' }), '/Users/sam/Library/Application Support/streamDaddy');
  assert.equal(userSettingsDir({ platform: 'win32', env: { APPDATA: 'C:\\Users\\sam\\AppData\\Roaming' }, home: 'C:\\Users\\sam' }), join('C:\\Users\\sam\\AppData\\Roaming', 'streamDaddy'));
  assert.equal(userSettingsDir({ platform: 'win32', env: {}, home: '/home/sam' }), join('/home/sam', 'AppData', 'Roaming', 'streamDaddy'));
  assert.equal(userSettingsDir({ platform: 'linux', env: { XDG_CONFIG_HOME: '/cfg' }, home: '/home/sam' }), '/cfg/streamDaddy');
  assert.equal(userSettingsDir({ platform: 'linux', env: {}, home: '/home/sam' }), '/home/sam/.config/streamDaddy');
});

test('an existing sign-in is carried over to the new place, private, and still signs in', async (t) => {
  const { dir, tokenFile, make, connectAndApprove } = await twitchFor(t);
  const auth = make();
  await connectAndApprove(auth);
  const before = readFileSync(tokenFile, 'utf8');
  const newFile = join(dir, 'user settings', 'streamDaddy', 'twitch-tokens.json');

  assert.equal(await moveSavedSignIn(tokenFile, newFile), newFile);
  assert.equal(readFileSync(newFile, 'utf8'), before);
  assert.equal(existsSync(tokenFile), false, 'no copy is left in the game folder');
  if (process.platform !== 'win32') {
    assert.equal(statSync(newFile).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, 'user settings', 'streamDaddy')).mode & 0o777, 0o700);
  }
  assert.deepEqual(readdirSync(join(dir, 'user settings', 'streamDaddy')), ['twitch-tokens.json']);

  const again = make({ tokenFile: newFile });
  await again.load();
  assert.equal(again.state.status, 'connected');
});

test('moving the sign-in never overwrites one already in the new place', async (t) => {
  const { dir, tokenFile } = await twitchFor(t);
  const newFile = join(dir, 'new', 'twitch-tokens.json');
  await moveSavedSignIn(tokenFile, newFile); // nothing to move: the folder is made, no file appears
  assert.equal(existsSync(newFile), false);
  writeFileSync(newFile, 'NEWER');
  writeFileSync(tokenFile, 'OLDER');
  assert.equal(await moveSavedSignIn(tokenFile, newFile), newFile);
  assert.equal(readFileSync(newFile, 'utf8'), 'NEWER');
  assert.equal(readFileSync(tokenFile, 'utf8'), 'OLDER');
});

test('if the new place cannot be written the sign-in stays where it was and keeps working', async (t) => {
  const { dir, tokenFile } = await twitchFor(t);
  writeFileSync(tokenFile, 'KEEP');
  writeFileSync(join(dir, 'blocker'), ''); // a file where the folder should go
  assert.equal(await moveSavedSignIn(tokenFile, join(dir, 'blocker', 'twitch-tokens.json')), tokenFile);
  assert.equal(readFileSync(tokenFile, 'utf8'), 'KEEP');
});

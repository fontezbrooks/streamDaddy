// Starts the game for real, as a streamer does after a fresh clone: `npm start` in a copy of this repository. It
// installs and builds, so it needs the internet. The home folder is an empty one, so it never finds a real sign-in.
import { after, before, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DEFAULT_PORT = 4747;
/** An install and a build on a slow connection. */
const START_LIMIT_MS = 180_000;
const INSTALLING = 'Installing what the pages need. This is done once, and again after an update that needs it…';
const BUILDING = 'Building the pages…';
/** What a start prints when the game is there. */
const running = (port: number): string[] => [
  'streamDaddy is running. Open this in your browser:', `  http://127.0.0.1:${port}/`,
  'For OBS:', `  Full view: http://127.0.0.1:${port}/full`, `  Overlay:   http://127.0.0.1:${port}/overlay`,
];

/** Left out of the copy: what a fresh clone does not have, and what is nobody else's business. */
const isLeftOut = (path: string): boolean => /^(node_modules|dist|\.git|\.env|\.streamdaddy.*|\.twitch.*)$/.test(basename(path));
const copy = mkdtempSync(join(tmpdir(), 'streamdaddy-clone-'));
const home = mkdtempSync(join(tmpdir(), 'streamdaddy-home-'));
before(() => cpSync(ROOT, copy, { recursive: true, filter: (path) => path === ROOT || !isLeftOut(path) }));
after(() => { for (const folder of [copy, home]) rmSync(folder, { recursive: true, force: true }); });

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(typeof address === 'object' && address !== null);
  server.close();
  await once(server, 'close');
  return address.port;
}

/** `npm start` in the copy, with only these settings and nothing else of the environment. */
function npmStart(t: TestContext, settings: Readonly<Record<string, string>> = {}) {
  const env = { PATH: process.env.PATH, HOME: home, ...settings };
  // npm starts the game as another process. With a process group of its own, both can be stopped by one id.
  const npm = spawn('npm', ['start'], { cwd: copy, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const ended = once(npm, 'close');
  let printed = '';
  let complained = '';
  npm.stdout.setEncoding('utf8').on('data', (text: string) => { printed += text; });
  npm.stderr.setEncoding('utf8').on('data', (text: string) => { complained += text; });
  const stop = async (): Promise<void> => {
    if (npm.pid !== undefined && npm.exitCode === null && npm.signalCode === null) process.kill(-npm.pid, 'SIGTERM');
    await ended;
  };
  t.after(stop);
  return {
    stop,
    /** The lines of the game. The lines npm puts before them start with ">". */
    lines: (): string[] => printed.split('\n').filter((line) => line !== '' && !line.startsWith('>')),
    complaints: (): string => complained,
    /** Waits until the start has stopped by itself, and answers its exit code. A game that does start ends the wait too. */
    async hasRefused(): Promise<number | null> {
      for (const end = performance.now() + START_LIMIT_MS; npm.exitCode === null;) {
        assert.ok(!printed.includes('/overlay\n'), 'the game started');
        assert.ok(performance.now() < end, 'the start neither stopped nor got to the game');
        await new Promise((resolve) => { setTimeout(resolve, 50); });
      }
      await ended; // only then is everything it printed here
      return npm.exitCode;
    },
    /** Waits until the game says that it is there. */
    async isRunning(): Promise<void> {
      for (const end = performance.now() + START_LIMIT_MS; performance.now() < end;) {
        if (printed.includes('/overlay\n')) return;
        assert.equal(npm.exitCode, null, `the start ended: ${complained}`);
        await new Promise((resolve) => { setTimeout(resolve, 50); });
      }
      assert.fail(`the game did not start. It printed: ${printed}${complained}`);
    },
  };
}

/** The first message of the public stream. */
async function stateOf(base: string): Promise<string> {
  const reader = (await fetch(`${base}/events`)).body?.getReader();
  const { value } = await reader?.read() ?? {};
  await reader?.cancel();
  return new TextDecoder().decode(value);
}

test('a fresh clone starts with one command, and the next start keeps the settings and installs and builds nothing', { timeout: 2 * START_LIMIT_MS }, async (t) => {
  // Fresh, also when another test has started the game here before.
  for (const made of ['node_modules', 'dist', '.streamdaddy-settings.json']) rmSync(join(copy, made), { recursive: true, force: true });
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  writeFileSync(join(copy, '.env'), `PORT=${port}\nMAX_PLAYERS=9\n`);
  t.after(() => writeFileSync(join(copy, '.env'), ''));

  const first = npmStart(t);
  await first.isRunning();

  assert.deepEqual(first.lines(), [INSTALLING, BUILDING, ...running(port)]);
  for (const path of ['/', '/dashboard', '/trapdoors', '/rps', '/full', '/overlay']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    assert.match(await res.text(), /<title>streamDaddy/, path);
  }
  assert.match(await stateOf(base), /"maxPlayers":9,/, 'the setting in .env');

  const token = /name="control-token" content="(\w+)"/.exec(await (await fetch(base)).text())?.[1] ?? '';
  const headers = { 'Content-Type': 'application/json', 'X-Control-Token': token };
  const changed = await fetch(`${base}/api/settings`, { method: 'POST', headers, body: JSON.stringify({ joinSeconds: 45 }) });
  assert.equal(changed.status, 200, await changed.text());
  const saved: unknown = JSON.parse(readFileSync(join(copy, '.streamdaddy-settings.json'), 'utf8'));
  await first.stop();

  const second = npmStart(t);
  await second.isRunning();

  assert.deepEqual(second.lines(), running(port), 'nothing is installed or built again');
  assert.match(await stateOf(base), /"joinSeconds":45,/, 'the setting from before');
  assert.deepEqual(saved, {
    joinSeconds: 45, roundSeconds: 300, maxPlayers: 9, auto: false, game: 'trapdoors',
    rps: { joinSeconds: 30, voteSeconds: 20, graceSeconds: 8, pointsToWin: 1, auto: false },
  });
});

const notWhole = (setting: string, value: string) => [setting, value, `${setting} must be a whole number, got "${value}".`] as const;
const badPlayerLimit = (value: string) => ['MAX_PLAYERS', value, 'MAX_PLAYERS: The player limit must be 0 (no limit) or a whole number from 2 to 1000.'] as const;
for (const [setting, value, message] of [
  notWhole('PORT', 'abc'), notWhole('PORT', '47.5'), notWhole('PORT', '-1'),
  notWhole('MAX_PLAYERS', 'abc'), notWhole('MAX_PLAYERS', '2.5'), notWhole('MAX_PLAYERS', '-1'), badPlayerLimit('1'), badPlayerLimit('1001'),
  notWhole('SEED', 'abc'), notWhole('SEED', '1.5'), notWhole('SEED', '-2'),
]) {
  test(`with ${setting}=${value} in .env the start stops and says what is wrong`, { timeout: START_LIMIT_MS }, async (t) => {
    const settings = { PORT: String(await freePort()), [setting]: value };
    writeFileSync(join(copy, '.env'), Object.entries(settings).map(([name, text]) => `${name}=${text}\n`).join(''));
    t.after(() => writeFileSync(join(copy, '.env'), ''));
    const start = npmStart(t);

    const code = await start.hasRefused();

    assert.equal(code, 1);
    assert.ok(start.complaints().includes(`Could not start: ${message}\n`), start.complaints());
    assert.ok(!start.lines().includes('For OBS:'));
  });
}

// On a streamer's own computer the game itself, or OBS, may be using this port. So only where nobody plays.
test('with no port set the game is at the address that is in OBS', { timeout: START_LIMIT_MS, skip: process.env.CI ? false : 'only on GitHub, where nobody plays' }, async (t) => {
  const start = npmStart(t);
  await start.isRunning();

  assert.deepEqual(start.lines().slice(-5), running(DEFAULT_PORT));
  assert.equal((await fetch(`http://127.0.0.1:${DEFAULT_PORT}/full`)).status, 200);
});

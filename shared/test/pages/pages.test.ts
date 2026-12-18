// The built pages in a real browser: the installed Chrome. `bun run build` makes them first.
// What viewers see is compared with what they saw before the port to TypeScript, in every stage of both games. Then: every
// page loads itself again when the server was restarted, and the buttons and forms of both dashboards do what they say.
import { after, before, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page, type Route } from 'playwright-core';
import { createApp } from '../../server.ts';
import { sameAsRecorded } from '../recorded.ts';
import { look } from './look.ts';

const TOKEN = 'test-token';
const LIMIT_MS = 15_000;
/** Two looks at a page this far apart that are the same: it has drawn everything. */
const SETTLE_MS = 60;
const START = 1_000_000;
/** The server's clock moves in steps of this. */
const BEAT_MS = 250;
/** A round of Trapdoors with seven players. */
const ROUND_MS = 60_000;
/** The stages of a round of rock paper scissors, with the default settings. A replay after a draw has a shorter vote. */
const [VOTE_MS, REPLAY_MS, LOCK_MS, REVEAL_MS] = [20_000, 10_000, 8_000, 8_000];
/** A name that would be bold if a page took it for HTML. */
const MALLORY = '<b>Mallory</b>';
const VIEWS = [{ path: '/full', width: 1920, height: 1080 }, { path: '/overlay', width: 400, height: 300 }];
/** The pages OBS shows have a title for each game, so a page that is still the other game's is noticed. */
const TITLES: Readonly<Record<string, RegExp>> = { trapdoors: /full view|overlay/, rps: /rock paper scissors/ };

let browser: Browser;
before(async () => { browser = await chromium.launch({ channel: 'chrome' }); });
after(() => browser.close());

const wait = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (const end = performance.now() + LIMIT_MS; performance.now() < end; await wait(20)) if (await check()) return;
  assert.fail(`timed out waiting for ${what}`);
}

/** Reads one value out of a message of the server. */
const at = (value: unknown, ...path: string[]): unknown => (
  path.reduce<unknown>((inside, name) => (typeof inside === 'object' && inside !== null ? Object.getOwnPropertyDescriptor(inside, name)?.value : undefined), value)
);

/** A server of its own for one test, with the built pages unless `pagesDir` names another folder. */
async function serve(t: TestContext, { port = 0, settingsFile, pagesDir }: { port?: number; settingsFile?: string; pagesDir?: string } = {}) {
  const app = createApp({ token: TOKEN, seed: 3, ...(settingsFile && { settingsFile }), ...(pagesDir && { pagesDir }) });
  await app.listen(port);
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  /** The newest message of the public stream. Without its time it is the same for everyone who asks. */
  const newest = async (): Promise<string> => {
    const reader = (await fetch(`${base}/events`)).body?.getReader();
    const { value } = await reader?.read() ?? {};
    await reader?.cancel();
    return /^data: (.*)$/m.exec(new TextDecoder().decode(value))?.[1]?.replace(/"now":\d+/, '"now":0') ?? '';
  };
  return {
    app,
    base,
    newest,
    /** A value of the state, such as `phase`, or `settings` and `auto`. */
    state: async (...path: string[]): Promise<unknown> => at(JSON.parse(await newest()), ...path),
    async send(action: string, body: object = {}): Promise<void> {
      const headers = { 'Content-Type': 'application/json', 'X-Control-Token': TOKEN };
      const res = await fetch(`${base}/api/${action}`, { method: 'POST', headers, body: JSON.stringify(body) });
      assert.equal(res.status, 200, `${action}: ${await res.text()}`);
    },
  };
}
type Server = Awaited<ReturnType<typeof serve>>;

/** Holds back the next connection a page makes to the public stream, until the test lets it go on. */
const holdConnection = (page: Page): Promise<Route> => new Promise((resolve) => { void page.route('**/events', resolve, { times: 1 }); });

interface OpenOptions {
  width?: number;
  height?: number;
  /** Done when the page is loaded and has no message of the server yet. */
  beforeConnected?: () => Promise<void>;
}

/** Opens a page, and keeps what goes wrong in it. */
async function open(t: TestContext, base: string, path: string, { width = 1200, height = 1000, beforeConnected }: OpenOptions = {}) {
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(LIMIT_MS);
  t.after(() => page.close());
  const problems: string[] = [];
  page.on('pageerror', (error) => { problems.push(`${path}: ${error.message}`); });
  page.on('console', (message) => {
    // The site has no icon. Chrome asks for one by itself.
    if (message.type() === 'error' && !message.location().url.endsWith('/favicon.ico')) problems.push(`${path}: ${message.text()}`);
  });
  // Leaves the newest message on the page, where no style and no test looks, so a test knows when it has arrived.
  await page.addInitScript(() => {
    const Original = globalThis.EventSource;
    globalThis.EventSource = class extends Original {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options);
        this.addEventListener('message', ({ data }) => { document.documentElement.dataset.newest = String(data).replace(/"now":\d+/, '"now":0'); });
      }
    };
  });
  const held = beforeConnected && holdConnection(page);
  await page.goto(base + path);
  if (held) {
    const connection = await held;
    await beforeConnected();
    await connection.continue();
  }
  // A test goes on when the page is connected.
  await page.waitForFunction(() => document.documentElement.dataset.newest !== undefined);
  return { page, problems };
}

/** How the page looks once it has the server's newest message and has stopped changing. */
async function settled(page: Page, server: Server): Promise<string[]> {
  const title = TITLES[String(await server.state('game'))]?.source ?? '';
  await page.waitForFunction(({ newest, title: wanted }) => document.documentElement.dataset.newest === newest && new RegExp(wanted).test(document.title), { newest: await server.newest(), title });
  let last = await look(page);
  for (;;) {
    await wait(SETTLE_MS);
    const now = await look(page);
    if (now.join('\n') === last.join('\n')) return now;
    last = now;
  }
}

interface Show extends Server {
  /** Keeps how both views look now, under the name of the stage. */
  stage(name: string): Promise<void>;
  /** Lets the server's time go on. */
  pass(ms: number): void;
}

/** Plays a game with both views open. The server's time is the test's own, so nothing waits and no stage ends early. */
async function watch(t: TestContext, name: string, play: (show: Show) => Promise<void>): Promise<void> {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: START });
  const server = await serve(t);
  const views = await Promise.all(VIEWS.map(async ({ path, ...size }) => ({ path, ...await open(t, server.base, path, size) })));
  const looks: Record<string, string[]> = {};
  await play({
    ...server,
    async stage(stage) {
      for (const { path, page } of views) looks[`${stage}, ${path}`] = await settled(page, server);
    },
    pass(ms) {
      for (let passed = 0; passed < ms; passed += BEAT_MS) t.mock.timers.tick(BEAT_MS);
    },
  });
  sameAsRecorded(name, looks);
  assert.deepEqual(views.flatMap(({ problems }) => problems), []);
}

// --- what viewers see ---

test('Trapdoors on stream looks as it did, in every stage', { timeout: 120_000 }, (t) => (
  watch(t, 'pages-trapdoors', async ({ send, stage, pass }) => {
    await stage('idle');
    await send('open');
    await send('sim-join', { count: 1 });
    await stage('one player');
    await send('sim-join', { count: 5 });
    await send('sim-say', { name: MALLORY, text: '!join' });
    await stage('seven players');
    await send('start');
    await stage('started');
    pass(ROUND_MS / 8);
    await stage('running');
    pass(ROUND_MS / 2);
    await stage('running, later');
    pass(ROUND_MS * 3 / 8);
    await stage('finished');
    await send('end');
    await stage('idle again');
    await send('settings', { game: 'rps' });
    await stage('the other game');
    await send('settings', { game: 'trapdoors' });
    await stage('back');
  })
));

test('rock paper scissors on stream looks as it did, in every stage of a match of two chats', { timeout: 120_000 }, (t) => (
  watch(t, 'pages-two-chats', async ({ send, stage, pass }) => {
    await send('settings', { game: 'rps' });
    await stage('idle');
    await send('open');
    await send('sim-join', { count: 1, side: 'twitch' });
    await stage('one player');
    await send('sim-join', { count: 2, side: 'twitch' });
    await send('sim-join', { count: 3, side: 'youtube' });
    await send('sim-say', { name: MALLORY, side: 'twitch', text: '!join' });
    await stage('seven players');
    await send('start');
    await send('sim-say', { name: MALLORY, side: 'twitch', text: '!rock' });
    await send('sim-say', { name: 'Bob', side: 'youtube', text: '!rock' });
    await stage('vote');
    pass(VOTE_MS);
    await stage('lock');
    pass(LOCK_MS);
    await stage('reveal of a draw');
    pass(REVEAL_MS);
    await send('sim-say', { name: MALLORY, side: 'twitch', text: '!rock' });
    await send('sim-say', { name: 'Bob', side: 'youtube', text: '!scissors' });
    await stage('replay');
    pass(REPLAY_MS + LOCK_MS);
    await stage('reveal of a point');
    pass(REVEAL_MS);
    await stage('finished');
    await send('end');
    await stage('idle again');
    await send('settings', { game: 'trapdoors' });
    await stage('the other game');
    await send('settings', { game: 'rps' });
    await stage('back');
  })
));

test('rock paper scissors on stream looks as it did in a match to two points against the streamer', { timeout: 120_000 }, (t) => (
  watch(t, 'pages-against-the-streamer', async ({ send, stage, pass }) => {
    await send('settings', { game: 'rps', pointsToWin: 2 });
    await send('open', { versus: 'streamer' });
    await send('sim-join', { count: 2, side: 'twitch' });
    await stage('joining');
    await send('start');
    for (const hand of ['scissors', 'paper']) {
      await send('sim-say', { name: 'Ann', side: 'twitch', text: '!rock' });
      await send('pick', { hand });
      await stage(`vote, picked ${hand}`);
      pass(VOTE_MS);
      await stage(`lock, picked ${hand}`);
      pass(LOCK_MS);
      await stage(`reveal, picked ${hand}`);
      pass(REVEAL_MS);
    }
    // Nobody picks in the last round, so the house does.
    await send('sim-say', { name: 'Ann', side: 'twitch', text: '!rock' });
    pass(VOTE_MS + LOCK_MS);
    await stage('reveal, the house picked');
    pass(REVEAL_MS);
    await stage('after the house picked');
  })
));

// --- the game is changed before a page has its first message ---

for (const { path, ...size } of VIEWS) {
  const showsRps = (page: Page, when: string): Promise<unknown> => (
    page.waitForFunction((title) => new RegExp(title).test(document.title), TITLES.rps?.source ?? '').catch(() => assert.fail(`${path} stays blank when the game is changed ${when}`))
  );

  test(`${path} shows the same whether the game is changed before its first message or after it`, { timeout: 60_000 }, async (t) => {
    const server = await serve(t);
    const after = await open(t, server.base, path, size);
    const before = await open(t, server.base, path, { ...size, beforeConnected: () => server.send('settings', { game: 'rps' }) });
    // The overlay shows nothing between matches.
    await server.send('open');
    await server.send('sim-join', { count: 1, side: 'twitch' });
    await showsRps(before.page, 'before its first message');
    assert.deepEqual(await settled(before.page, server), await settled(after.page, server));
    assert.deepEqual([...before.problems, ...after.problems], []);
  });

  test(`${path} follows when Trapdoors is chosen and the game is changed back at once`, { timeout: 60_000 }, async (t) => {
    const server = await serve(t);
    await server.send('settings', { game: 'rps' });
    const { page, problems } = await open(t, server.base, path, size);
    // Twice: what a page remembers of the first time must not stop the second.
    for (const when of ['back', 'back a second time']) {
      const held = holdConnection(page);
      await server.send('settings', { game: 'trapdoors' });
      const connection = await held;
      await server.send('settings', { game: 'rps' });
      await connection.continue();
      await showsRps(page, when);
      await settled(page, server);
    }
    assert.deepEqual(problems, []);
  });

  test(`${path} stays as it is when the page of the other game is not built: it does not load itself over and over`, { timeout: 60_000 }, async (t) => {
    const pagesDir = mkdtempSync(join(tmpdir(), 'streamdaddy-pages-'));
    cpSync(fileURLToPath(new URL('../../../dist', import.meta.url)), pagesDir, { recursive: true });
    rmSync(join(pagesDir, 'games/rock-paper-scissors/web/stage.html'));
    const server = await serve(t, { pagesDir });
    const { page, problems } = await open(t, server.base, path, { ...size, beforeConnected: () => server.send('settings', { game: 'rps' }) });
    await page.evaluate(() => { document.documentElement.dataset.old = 'yes'; });
    for (const action of ['open', 'end', 'open', 'end']) {
      await server.send(action);
      await page.waitForFunction((newest) => document.documentElement.dataset.newest === newest, await server.newest());
    }
    assert.deepEqual(await page.evaluate(() => [document.documentElement.dataset.old, document.body.hidden]), ['yes', true]);
    // It asks for that page once, and Chrome writes each answer that is not there into the console.
    assert.match(problems.join('\n'), new RegExp(`^${path}: .*404.*$`), 'one problem, and no other');
  });
}

// --- a restart ---

for (const { game, paths } of [
  { game: 'trapdoors', paths: ['/full', '/overlay', '/', '/trapdoors', '/rps'] },
  { game: 'rps', paths: ['/full', '/overlay', '/rps'] },
]) {
  test(`with ${game} selected, every page loads itself again when the server was restarted`, { timeout: 60_000 }, async (t) => {
    const settingsFile = join(mkdtempSync(join(tmpdir(), 'streamdaddy-pages-')), 'settings.json');
    writeFileSync(settingsFile, JSON.stringify({ game }));
    const first = await serve(t, { settingsFile });
    const pages = await Promise.all(paths.map(async (path) => ({ path, page: (await open(t, first.base, path)).page })));
    for (const { page } of pages) await page.evaluate(() => { document.documentElement.dataset.old = 'yes'; });

    const { port } = first.app;
    const closed = new Promise((resolve) => { first.app.server.once('close', resolve); });
    first.app.close();
    await closed;
    const second = await serve(t, { port, settingsFile });

    const newest = await second.newest();
    for (const { path, page } of pages) {
      const isNew = page.waitForFunction((wanted) => document.documentElement.dataset.old === undefined && document.documentElement.dataset.newest === wanted, newest);
      await isNew.catch(() => assert.fail(`${path} still shows the page of the server before`));
    }
  });
}

// --- the dashboards ---

test('the Trapdoors dashboard: open, fake chatters, start, end, settings and auto', { timeout: 60_000 }, async (t) => {
  const { base, state } = await serve(t);
  const { page, problems } = await open(t, base, '/trapdoors');
  const press = (name: string): Promise<void> => page.getByRole('button', { name, exact: true }).click();
  const phase = (wanted: string): Promise<void> => until(async () => await state('phase') === wanted, `the phase ${wanted}`);

  await press('Open round');
  await phase('joining');
  await page.getByLabel('How many').fill('4');
  await press('Add fake chatters');
  await page.getByRole('heading', { name: 'Players (4 in' }).waitFor();
  await page.getByLabel('Name', { exact: true }).fill(MALLORY);
  await press('Send as chatter');
  await page.getByText(MALLORY, { exact: true }).waitFor();
  assert.equal(await page.locator('b').count(), 0, 'a name is never HTML');
  await press('Start now');
  await phase('running');
  await press('End round');
  await phase('idle');

  await page.getByLabel('Join countdown (seconds)').fill('45');
  await page.getByLabel('Longest round (seconds)').fill('90');
  await page.getByLabel('Player limit (0 = no limit)').fill('12');
  await press('Save settings');
  await page.getByText('Saved.', { exact: true }).waitFor();
  assert.deepEqual(await state('settings'), { joinSeconds: 45, roundSeconds: 90, maxPlayers: 12, auto: false });

  const auto = page.getByLabel('Auto rounds');
  await auto.click();
  await until(async () => await state('settings', 'auto') === true, 'auto on');
  await until(() => auto.isChecked(), 'the switch on');
  await auto.click();
  await until(async () => await state('settings', 'auto') === false, 'auto off');
  assert.deepEqual(problems, []);
});

test('the rock paper scissors dashboard: open, fake chatters, start, the split, end, settings and auto', { timeout: 60_000 }, async (t) => {
  const { base, state, send } = await serve(t);
  await send('settings', { game: 'rps' });
  const { page, problems } = await open(t, base, '/rps');
  const press = (name: string): Promise<void> => page.getByRole('button', { name, exact: true }).click();
  const phase = (wanted: string): Promise<void> => until(async () => await state('phase') === wanted, `the phase ${wanted}`);

  await press('Open match');
  await phase('joining');
  await press('Add 5 to Twitch chat');
  await press('Add 5 to YouTube chat');
  await until(async () => JSON.stringify(await state('joined')) === '{"twitch":5,"youtube":5}', 'five on each side');
  await press('Start now');
  await phase('vote');
  await press('Show the split');
  await page.getByText('Twitch chat: rock 0, paper 0, scissors 0.').waitFor();
  await page.getByLabel('Name', { exact: true }).fill(MALLORY);
  await page.locator('select[name=side]').selectOption('youtube');
  await page.getByLabel('Message', { exact: true }).fill('!paper');
  await press('Send as chatter');
  await page.getByText('YouTube chat: rock 0, paper 1, scissors 0.').waitFor();
  await press('Fake votes');
  await until(async () => JSON.stringify(await state('voters')) === '{"twitch":5,"youtube":6}', 'a vote of every fake chatter');
  await press('End match');
  await phase('idle');

  await page.getByLabel('Join countdown (seconds)').fill('40');
  await page.getByLabel('Vote time (seconds)').fill('15');
  await page.getByLabel('Grace for stream delay (seconds)').fill('5');
  await page.getByLabel('Points to win').selectOption('2');
  await press('Save settings');
  await page.getByText('Saved.', { exact: true }).waitFor();
  assert.deepEqual(await state('settings'), { joinSeconds: 40, voteSeconds: 15, graceSeconds: 5, pointsToWin: 2, auto: false });

  const auto = page.getByLabel('Auto rematch');
  await auto.click();
  await until(async () => await state('settings', 'auto') === true, 'auto on');
  await until(() => auto.isChecked(), 'the switch on');
  await auto.click();
  await until(async () => await state('settings', 'auto') === false, 'auto off');
  assert.deepEqual(problems, []);
});

test('the rock paper scissors dashboard: the streamer\'s pick reaches the server, and the page never says which hand it was', { timeout: 60_000 }, async (t) => {
  const { app, base, state, send } = await serve(t);
  await send('settings', { game: 'rps' });
  const { page, problems } = await open(t, base, '/rps');
  const press = (name: string): Promise<void> => page.getByRole('button', { name, exact: true }).click();
  const phase = (wanted: string): Promise<void> => until(async () => await state('phase') === wanted, `the phase ${wanted}`);

  await page.getByLabel('Kind of match').selectOption('streamer');
  await press('Open match');
  await phase('joining');
  assert.deepEqual(await state('sides'), ['twitch', 'streamer']);
  await press('Add 5 to Twitch chat');
  await press('Start now');
  await phase('vote');
  await page.getByText('No pick yet.').waitFor();
  const hands = page.getByRole('button', { name: /^(rock|paper|scissors)$/ });
  await until(() => hands.first().isEnabled(), 'the buttons of the pick');
  await press('paper');
  await page.getByText('Picked. You can change it').waitFor();
  assert.deepEqual(await hands.evaluateAll((buttons) => buttons.map(({ className }) => className)), Array(3).fill('ui-button is-plain rps-pick'));

  await send('sim-say', { name: 'Ann', side: 'twitch', text: '!rock' });
  for (const wanted of ['lock', 'reveal']) {
    app.game.tick(Number(await state('endsAt')));
    await phase(wanted);
  }
  assert.equal(await state('result', 'hands', 'streamer'), 'paper');
  assert.deepEqual(problems, []);
});

for (const { from, to, title, on, keep } of [
  { from: 'trapdoors', to: 'rps', title: 'Rock paper scissors', on: 'End the round and open Rock paper scissors', keep: 'Keep the round' },
  { from: 'rps', to: 'trapdoors', title: 'Trapdoors', on: 'End the match and open Trapdoors', keep: 'Keep the match' },
]) {
  test(`Switch to ${title} selects it, and asks first while something is on in the other game`, { timeout: 60_000 }, async (t) => {
    const { base, state, send } = await serve(t);
    await send('settings', { game: from });
    const { page, problems } = await open(t, base, `/${to}`);
    const press = (name: string): Promise<void> => page.getByRole('button', { name, exact: true }).click();
    const selected = (wanted: string): Promise<void> => until(async () => await state('game') === wanted, `${wanted} selected`);

    await press(`Switch to ${title}`);
    await selected(to);
    await page.getByRole('button', { name: /^Open (round|match)$/ }).waitFor();

    await send('settings', { game: from });
    await send('open');
    await press(`Switch to ${title}`);
    await press(keep);
    assert.deepEqual([await state('game'), await state('phase')], [from, 'joining'], 'nothing is ended until the streamer says so');
    await press(`Switch to ${title}`);
    await press(on);
    await selected(to);
    assert.equal(await state('phase'), 'idle');
    assert.deepEqual(problems, []);
  });
}

test('the home page opens the dashboard of the game that is chosen', { timeout: 60_000 }, async (t) => {
  const { base, state } = await serve(t);
  const { page, problems } = await open(t, base, '/');
  await page.getByRole('button', { name: 'Play Rock paper scissors' }).click();
  await page.waitForURL(`${base}/rps`);
  assert.equal(await state('game'), 'rps');
  assert.deepEqual(problems, []);
});

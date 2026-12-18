// How the pages talk to the server. A browser opens at most six connections to one address, for all its tabs together,
// and a page's live stream holds one for as long as it is open. With six held, every other request waits for ever:
// the page's buttons did nothing and Show the split asked again and again (15 December 2026).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { at, expected } from '../read.ts';
import { openStream, type StreamOptions } from '../ui/stream.ts';
import { post, repeat } from '../ui/requests.ts';

/** Stands in for the browser's EventSource. */
class FakeSource {
  static readonly CLOSED = 2;
  static all: FakeSource[] = [];
  static get open(): FakeSource[] { return FakeSource.all.filter((source) => source.readyState !== FakeSource.CLOSED); }
  readyState = 1;
  onmessage: ((message: { readonly data: string }) => void) | undefined;
  onerror: (() => void) | undefined;
  readonly url: string;
  constructor(url: string) { this.url = url; FakeSource.all.push(this); }
  close(): void { this.readyState = FakeSource.CLOSED; }
}
/** Stands in for `document`: a tab that can be put behind another one. */
class FakeTab extends EventTarget {
  hidden = false;
  show(isShown: boolean): void { this.hidden = !isShown; this.dispatchEvent(new Event('visibilitychange')); }
}
const streamIn = (t: TestContext, tab: FakeTab, options: Partial<StreamOptions> = {}): { got: unknown[]; close: () => void } => {
  FakeSource.all = [];
  const got: unknown[] = [];
  const close = openStream({ onState: (state) => got.push(state), onLost: () => got.push('lost'), tab, Source: FakeSource, ...options });
  t.after(close);
  return { got, close };
};

test('a tab that is not looked at holds no connection, and gets the state again when it is', (t) => {
  const tab = new FakeTab();
  const { got } = streamIn(t, tab);
  assert.equal(FakeSource.open.length, 1);
  tab.show(false);
  assert.equal(FakeSource.open.length, 0, 'a hidden tab lets go of its connection');
  tab.show(true);
  tab.show(true);
  assert.equal(FakeSource.open.length, 1, 'one connection, not two');
  expected(FakeSource.open[0]?.onmessage, 'a page that listens')({ data: '{"phase":"vote"}' });
  assert.deepEqual(got, [{ phase: 'vote' }]);
});

test('a tab opened in the background connects when it is first looked at', (t) => {
  const tab = new FakeTab();
  tab.hidden = true;
  streamIn(t, tab);
  assert.equal(FakeSource.all.length, 0);
  tab.show(true);
  assert.equal(FakeSource.open.length, 1);
});

test('in OBS the stream stays open while the source is not shown', (t) => {
  const tab = new FakeTab();
  streamIn(t, tab, { isInObs: true });
  tab.show(false);
  assert.equal(FakeSource.open.length, 1);
});

test('a stream the browser gave up on is opened again, but not in a hidden tab and not after it was closed', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tab = new FakeTab();
  const { got, close } = streamIn(t, tab);
  const fail = (): void => { const source = expected(FakeSource.open[0], 'an open connection'); source.close(); expected(source.onerror, 'a page that listens')(); };
  expected(FakeSource.open[0]?.onerror, 'a page that listens')();
  assert.deepEqual([got.length, FakeSource.all.length], [1, 1], 'the browser tries again by itself');
  fail();
  t.mock.timers.tick(2_000);
  assert.equal(FakeSource.open.length, 1);
  fail();
  tab.show(false);
  t.mock.timers.tick(10_000);
  assert.equal(FakeSource.open.length, 0);
  tab.show(true);
  fail();
  close();
  tab.show(true);
  t.mock.timers.tick(10_000);
  assert.equal(FakeSource.open.length, 0);
});

/** A server that answers with `answer`, or never when there is none. */
const serverThat = async (t: TestContext, answer?: { readonly status: number; readonly body: string }): Promise<string> => {
  const server = http.createServer((req, res) => { if (answer) res.writeHead(answer.status).end(answer.body); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  return `http://127.0.0.1:${at(server.address(), 'port')}`;
};

test('a request that gets no answer is given up on, and the page is told why', { timeout: 5_000 }, async (t) => {
  const { data, error } = await post('open', {}, { base: await serverThat(t), limitMs: 50 });
  assert.equal(data, null);
  assert.match(expected(error, 'what went wrong'), /^No answer from the server .*Close other streamDaddy windows/);
});

test('what the server refuses is said in its own words, and so is a server that is gone or makes no sense', async (t) => {
  const refused = await serverThat(t, { status: 409, body: '{"success":false,"error":"Open the match first."}' });
  assert.deepEqual(await post('start', {}, { base: refused }), { data: null, error: 'Open the match first.' });
  const good = await serverThat(t, { status: 200, body: '{"success":true,"data":{"picked":true},"error":null}' });
  assert.deepEqual(await post('picked', {}, { base: good }), { data: { picked: true }, error: null });
  const broken = await serverThat(t, { status: 200, body: '<html>' });
  assert.match(expected((await post('start', {}, { base: broken })).error, 'what went wrong'), /Could not reach the server/);
});

test('a request that repeats waits for its answer before it asks again, and stops when told', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let asked = 0;
  let answer = (): void => {};
  const settle = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });
  const stop = repeat(() => { asked += 1; return new Promise<void>((resolve) => { answer = resolve; }); }, 1_000);
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(asked, 1, 'no second request while the first has no answer');
  answer();
  await settle();
  t.mock.timers.tick(1_000);
  assert.equal(asked, 2);
  stop();
  answer();
  await settle();
  t.mock.timers.tick(60_000);
  assert.equal(asked, 2);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { prepare } from '../prepare.ts';

/** A small copy of the repo, and stand-ins for installing and building. `fails` names the steps that do not work. */
function checkout() {
  const root = mkdtempSync(join(tmpdir(), 'streamdaddy-start-'));
  const put = (file: string, text: string): void => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  for (const file of ['package.json', 'bun.lock', 'shared/package.json', 'games/trapdoors/package.json', 'games/rock-paper-scissors/package.json', 'tsconfig.json', 'vite.config.ts',
    'shared/ui/tokens.css', 'shared/home/main.tsx', 'games/trapdoors/web/src/main.tsx', 'games/rock-paper-scissors/web/src/main.tsx', 'shared/server.ts']) put(file, file);
  const ran: string[] = [], said: string[] = [], fails = new Set<string>();
  const steps = {
    install() { ran.push('install'); if (fails.has('install')) return false; put('node_modules/vite/package.json', '{}'); return true; },
    build() { ran.push('build'); if (fails.has('build')) return false; put('dist/shared/home/index.html', 'built'); return true; },
  };
  const start = (): string[] => { ran.length = 0; said.length = 0; prepare({ root, steps, say: (text) => said.push(text) }); return [...ran]; };
  return { root, put, start, said, fails };
}

test('a fresh clone is installed and built, and the next start does neither', () => {
  const { start, said } = checkout();
  assert.deepEqual(start(), ['install', 'build']);
  assert.ok(said.length > 0, 'it says what takes the time');
  assert.deepEqual(start(), [], 'so it needs no internet');
  assert.deepEqual(said, []);
});

const BOTH = ['install', 'build'];
/** Every file a start looks at, and what is done again when it is another one after a pull. */
for (const [file, again] of [
  ['package.json', BOTH], ['bun.lock', BOTH],
  ['shared/package.json', ['install']], ['games/trapdoors/package.json', ['install']], ['games/rock-paper-scissors/package.json', ['install']],
  ['tsconfig.json', ['build']], ['vite.config.ts', ['build']],
  ['shared/ui/tokens.css', ['build']], ['shared/home/main.tsx', ['build']],
  ['games/trapdoors/web/src/main.tsx', ['build']], ['games/rock-paper-scissors/web/src/main.tsx', ['build']],
] as const) {
  test(`after a pull that changed ${file} the start does this again, once: ${again.join(' and ')}`, () => {
    const { put, start } = checkout();
    start();

    put(file, 'changed');

    assert.deepEqual(start(), again);
    assert.deepEqual(start(), []);
  });
}

test('after a pull that changed only the server nothing is done again', () => {
  const { put, start } = checkout();
  start();
  put('shared/server.ts', 'the server changed');
  assert.deepEqual(start(), []);
});

test('a page file that is new is built, and so is one that is gone', () => {
  const { root, put, start } = checkout();
  start();
  put('games/rock-paper-scissors/web/src/New.tsx', 'new');
  assert.deepEqual(start(), ['build']);
  rmSync(join(root, 'games/rock-paper-scissors/web/src/New.tsx'));
  assert.deepEqual(start(), ['build']);
});

test('when the built pages or the packages are deleted, only those are made again', () => {
  const { root, start } = checkout();
  start();
  rmSync(join(root, 'dist'), { recursive: true });
  assert.deepEqual(start(), ['build']);
  rmSync(join(root, 'node_modules'), { recursive: true });
  assert.deepEqual(start(), ['install']);
  assert.deepEqual(start(), []);
});

test('no internet on a fresh clone: it stops and says what is needed, and the next start tries again', () => {
  const { start, fails } = checkout();
  fails.add('install');
  assert.throws(start, /internet/);
  fails.clear();
  assert.deepEqual(start(), ['install', 'build']);
});

test('no internet after a pull: it goes on with the packages that are there, and installs at the next start', () => {
  const { start, put, said, fails } = checkout();
  start();
  put('bun.lock', 'changed');
  fails.add('install');
  assert.deepEqual(start(), ['install', 'build']);
  assert.match(said.join('\n'), /Could not install/);
  fails.clear();
  assert.deepEqual(start(), ['install']);
});

test('pages that cannot be built stop the start, and are built again at the next one', () => {
  const { root, start, fails } = checkout();
  fails.add('build');
  assert.throws(start, /could not be built/);
  assert.equal(existsSync(join(root, 'dist')), false);
  fails.clear();
  assert.deepEqual(start(), ['build']);
});

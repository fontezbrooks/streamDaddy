// The rules for the files of this repository: new code is TypeScript, no file is too long, and the game needs no more
// packages than it says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { files, read } from './repo-files.ts';

const MAX_LINES = 800;

/** The JavaScript that is still here. A file leaves this list when it becomes TypeScript. Nothing is ever added. */
const STILL_JAVASCRIPT = [
  'games/rock-paper-scissors/rps.js',
  'games/rock-paper-scissors/test/privacy.test.js',
  'games/rock-paper-scissors/test/rps.test.js',
  'games/rock-paper-scissors/test/view.test.js',
  'games/rock-paper-scissors/web/src/view.js',
  'games/trapdoors/game.js',
  'games/trapdoors/public/client.js',
  'games/trapdoors/test/game.test.js',
  'games/trapdoors/test/view.test.js',
  'games/trapdoors/web/src/view.js',
  'shared/adapters/simulator.js',
  'shared/adapters/twitch.js',
  'shared/adapters/youtube.js',
  'shared/dev/fake-twitch.js',
  'shared/dev/fake-youtube.js',
  'shared/dev/hidden-votes.js',
  'shared/pages.js',
  'shared/prepare.js',
  'shared/rng.js',
  'shared/rules.js',
  'shared/server.js',
  'shared/start.js',
  'shared/test/adapters.test.js',
  'shared/test/hidden-votes.test.js',
  'shared/test/prepare.test.js',
  'shared/test/server.test.js',
  'shared/test/traffic.test.js',
  'shared/test/twitch-auth.test.js',
  'shared/test/words.test.js',
  'shared/test/youtube-link.test.js',
  'shared/twitch-auth.js',
  'shared/ui/requests.js',
  'shared/ui/stream.js',
  'shared/ui/words.js',
  'shared/youtube-link.js',
];

/** Longer than the limit before there was one. They are split when they become TypeScript. */
const STILL_TOO_LONG = ['games/rock-paper-scissors/test/rps.test.js', 'shared/test/adapters.test.js', 'shared/test/server.test.js'];

test('new code is TypeScript: no JavaScript file but those that were here before', () => {
  const javaScript = files.filter((file) => /\.[cm]?jsx?$/.test(file));

  assert.deepEqual(javaScript.filter((file) => !STILL_JAVASCRIPT.includes(file)), [], 'write these in TypeScript');
});

test('the list of the JavaScript that is still here names no file that is gone', () => {
  assert.deepEqual(STILL_JAVASCRIPT.filter((file) => !files.includes(file)), [], 'take these off the list');
});

test(`no source or test file has more than ${MAX_LINES} lines`, () => {
  const isTooLong = (file: string): boolean => /\.[cm]?[jt]sx?$/.test(file) && read(file).split('\n').length - 1 > MAX_LINES;

  assert.deepEqual(files.filter((file) => isTooLong(file) && !STILL_TOO_LONG.includes(file)), [], 'split these');
  assert.deepEqual(STILL_TOO_LONG.filter((file) => !files.includes(file) || !isTooLong(file)), [], 'take these off the list');
});

/** The packages a package.json names under this heading, with their versions. */
function packagesOf(file: string, heading: 'dependencies' | 'devDependencies'): Map<string, unknown> {
  const content: unknown = JSON.parse(read(file));
  assert.ok(typeof content === 'object' && content !== null, file);
  const packages: unknown = new Map(Object.entries(content)).get(heading) ?? {};
  assert.ok(typeof packages === 'object' && packages !== null, `${heading} in ${file}`);
  return new Map(Object.entries(packages));
}

test('the game needs react and react-dom, and nothing but the named packages to build and check it', () => {
  const forChecks = packagesOf('package.json', 'devDependencies');

  assert.deepEqual([...packagesOf('package.json', 'dependencies').keys()].sort(), ['react', 'react-dom']);
  assert.deepEqual([...forChecks.keys()].sort(), ['@types/node', '@types/react', '@types/react-dom', 'playwright-core', 'typescript', 'vite']);
  for (const [name, version] of [['typescript', '6.0.3'], ['@types/node', '26.6.12'], ['playwright-core', '1.66.1']] as const) {
    assert.equal(forChecks.get(name), version, `${name} at this exact version`);
  }
  for (const folder of ['shared', 'games/trapdoors', 'games/rock-paper-scissors']) {
    const file = `${folder}/package.json`;
    assert.deepEqual([...packagesOf(file, 'dependencies').keys(), ...packagesOf(file, 'devDependencies').keys()], [], file);
  }
});

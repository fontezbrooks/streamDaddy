// The folders a test makes in the temp folder are gone when its test file ends. Each test file runs in a process of its
// own, so a child process here stands in for one: it makes folders the way the tests do, and ends.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname } from 'node:path';

const HELPERS = new URL('./helpers.ts', import.meta.url).href;

/** A test file in short: a folder with a folder and a file in it, a file of its own, and a folder it removes itself. */
const TEST_FILE = `
  import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
  import { dirname, join } from 'node:path';
  const { tempDir, tempFile } = await import(${JSON.stringify(HELPERS)});
  const folder = tempDir('streamdaddy-check-');
  mkdirSync(join(folder, 'inside'));
  writeFileSync(join(folder, 'inside', 'tokens.json'), '{}');
  const file = tempFile('settings.json');
  writeFileSync(file, '{}');
  const removed = tempDir('streamdaddy-check-');
  rmSync(removed, { recursive: true });
  for (const path of [folder, dirname(file), removed]) process.stdout.write(path + '\\t' + existsSync(path) + '\\n');
`;

test('the folders a test file makes are gone when it ends, also one with files in it and one it removed itself', () => {
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', TEST_FILE], { encoding: 'utf8' });

  assert.equal(run.status, 0, run.stderr);
  const lines = run.stdout.trim().split('\n').map((line) => line.split('\t'));
  assert.deepEqual(lines.map(([, there]) => there), ['true', 'true', 'false'], 'the test file had its folders while it ran');
  const made = lines.map(([path = '']) => path);
  for (const path of made) {
    assert.equal(dirname(path), tmpdir());
    assert.match(basename(path), /^streamdaddy-/);
  }
  assert.deepEqual(made.filter((path) => existsSync(path)), []);
});

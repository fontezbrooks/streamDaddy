// Recordings: what the server sent and what the pages looked like before the port to TypeScript. They are in fixtures/.
// A change that is meant to show somewhere else makes them anew, and the pull request says why:
//   RECORD=1 node --test shared/test/recording.test.ts
//   bun run build && RECORD=1 node --test shared/test/pages/pages.test.ts
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const FIXTURES = new URL('./fixtures/', import.meta.url);
const isRecording = process.env.RECORD === '1';

/** Named lists, such as the messages and the answers of one game. */
export type Recording = Readonly<Record<string, readonly unknown[]>>;

/** One item per line, so a difference between two versions of a file can be read. */
const written = (recording: Recording): string => {
  const lists = Object.entries(recording).map(([name, items]) => `${JSON.stringify(name)}: [\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`);
  return `{\n${lists.join(',\n')}\n}\n`;
};

/** Compares with the recorded file of that name. With RECORD=1 it writes the file. */
export function sameAsRecorded(name: string, recording: Recording): void {
  const file = new URL(`${name}.json`, FIXTURES);
  if (isRecording) {
    mkdirSync(FIXTURES, { recursive: true });
    writeFileSync(file, written(recording));
    return;
  }
  const recorded: unknown = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(JSON.parse(written(recording)), recorded, `not as it was recorded in fixtures/${name}.json`);
}

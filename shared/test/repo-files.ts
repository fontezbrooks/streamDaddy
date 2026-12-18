// The files of this repository, for the tests that look at all of them. It walks the folders and does not ask git,
// because a copy without git must work too, and a new file counts before it is committed.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const NOT_OURS = ['node_modules', 'dist'];

/** Every file from this folder down, with its path from the top folder. Folders that start with a dot belong to tools. */
const filesIn = (folder: string): string[] => readdirSync(join(ROOT, folder), { withFileTypes: true }).flatMap((entry) => {
  const path = folder ? `${folder}/${entry.name}` : entry.name;
  if (entry.isDirectory()) return entry.name.startsWith('.') || NOT_OURS.includes(entry.name) ? [] : filesIn(path);
  return [path];
});

export const files: readonly string[] = filesIn('');
export const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

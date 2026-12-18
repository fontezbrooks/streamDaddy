// Gets the pages ready before the game starts: installs the packages and builds the pages when they are missing or
// out of date, and does nothing otherwise, so a start needs the internet only when something has to be installed.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
/** What the installed packages depend on. */
const PACKAGE_FILES = ['package.json', 'bun.lock', 'shared/package.json', 'games/trapdoors/package.json', 'games/rock-paper-scissors/package.json'];
/** What the built pages depend on. */
const PAGE_FILES = ['package.json', 'bun.lock', 'tsconfig.json', 'vite.config.ts', 'shared/ui', 'shared/home', 'games/trapdoors/web', 'games/rock-paper-scissors/web'];
// Beside what it is about, so deleting the folder forgets it too. It holds the mark of the files it was made from.
const INSTALLED = 'node_modules/.streamdaddy';
const BUILT = 'dist/.streamdaddy';
/** Older versions built here, inside a folder that is marked. */
const OLD_BUILD = /(^|[\\/])dist([\\/]|$)/;

const filesIn = (root: string, path: string): string[] => (statSync(join(root, path)).isDirectory()
  ? readdirSync(join(root, path), { encoding: 'utf8', recursive: true }).filter((file) => !OLD_BUILD.test(file)).sort().map((file) => join(path, file)).filter((file) => statSync(join(root, file)).isFile())
  : [path]);

/** One mark for the names and the contents of these files. It changes when any of them does. */
function markOf(root: string, paths: readonly string[]): string {
  const hash = createHash('sha256');
  for (const file of paths.flatMap((path) => filesIn(root, path))) hash.update(`${file}\0`).update(readFileSync(join(root, file))).update('\0');
  return hash.digest('hex');
}

const savedMark = (file: string): string | null => (existsSync(file) ? readFileSync(file, 'utf8') : null);

/** Each says whether it worked. */
interface Steps { install(): boolean; build(): boolean }

/** Runs bun, or npm when there is no bun. What it prints is shown only when it fails. */
function commands(root: string): Steps {
  const run = (command: string, args: readonly string[]): boolean => {
    const { status, stdout, stderr } = spawnSync(command, args, { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' });
    if (status !== 0) process.stderr.write(`${stdout ?? ''}${stderr ?? ''}`);
    return status === 0;
  };
  const hasBun = spawnSync('bun', ['--version'], { shell: process.platform === 'win32' }).status === 0;
  return hasBun
    ? { install: () => run('bun', ['install', '--frozen-lockfile']), build: () => run('bun', ['run', 'build']) }
    : { install: () => run('npm', ['install', '--no-package-lock', '--no-audit', '--no-fund']), build: () => run('npm', ['run', 'build']) };
}

/** Replaceable for tests. */
interface PrepareOptions { root?: string; steps?: Steps; say?: (text: string) => void }

/** @throws an error with words for the streamer, when the pages cannot be made */
export function prepare({ root = REPO_ROOT, steps, say = (text) => process.stdout.write(`${text}\n`) }: PrepareOptions = {}): void {
  const at = (path: string): string => join(root, path);
  const packages = markOf(root, PACKAGE_FILES);
  const pages = markOf(root, PAGE_FILES);
  const isInstalled = savedMark(at(INSTALLED)) === packages;
  const isBuilt = savedMark(at(BUILT)) === pages;
  if (isInstalled && isBuilt) return;

  const { install, build } = steps ?? commands(root);
  if (!isInstalled) {
    say('Installing what the pages need. This is done once, and again after an update that needs it…');
    if (install()) writeFileSync(at(INSTALLED), packages);
    else if (existsSync(at('node_modules/vite'))) say('Could not install the newest packages. Going on with the ones that are here; the next start tries again.');
    else throw new Error('the packages for the pages could not be installed. Check the internet connection and start again. It is only needed this once.');
  }
  if (isBuilt) return;
  say('Building the pages…');
  if (!build()) throw new Error('the pages could not be built. What went wrong is above.');
  writeFileSync(at(BUILT), pages);
}

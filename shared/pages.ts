// Which file answers which address. The home page and the dashboards are React, built by `bun run build` into dist/;
// Trapdoors' full view and overlay are plain files and need no build.
import { readFile } from 'node:fs/promises';
import { at, entryOf } from './read.ts';
import type { GameName } from './types.ts';

const REPO_ROOT = new URL('../', import.meta.url);
const TOKEN_PLACEHOLDER = '__CONTROL_TOKEN__';
const NOT_BUILT = 'The pages are not built yet. Stop the server and start it with: bun run start (or npm start).';

/** The pages that control the game. They carry the control token. */
const DASHBOARDS: Readonly<Record<string, string>> = {
  '/': 'shared/home/index.html',
  '/dashboard': 'shared/home/index.html',
  '/trapdoors': 'games/trapdoors/web/index.html',
  '/rps': 'games/rock-paper-scissors/web/index.html',
};
const RPS_STAGE = 'games/rock-paper-scissors/web/stage.html';
const ASSET = /^\/assets\/([\w-]+\.(js|css))$/;
const TYPES: Readonly<Record<string, string>> = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
// The addresses a streamer put in OBS. They show the selected game's page, so they never have to change.
const STAGE_PATHS = ['/full', '/overlay'];
const PLAIN: Readonly<Record<string, string>> = {
  '/full': 'games/trapdoors/public/full.html',
  '/overlay': 'games/trapdoors/public/overlay.html',
  '/client.js': 'games/trapdoors/public/client.js',
  '/style.css': 'games/trapdoors/public/style.css',
  '/ui/stream.js': 'shared/ui/stream.js',
  '/ui/tokens.css': 'shared/ui/tokens.css',
  '/ui/player-chip.css': 'shared/ui/player-chip.css',
};

const typeOf = (file: string): string => `${TYPES[file.slice(file.lastIndexOf('.') + 1)]}; charset=utf-8`;

export interface PagesOptions {
  token: string;
  /** Where the built pages are. */
  builtDir?: URL;
}
export interface Pages {
  /**
   * @param path the address asked for
   * @param game the selected game
   */
  read(path: string, game: GameName): Promise<{ body: string; type: string } | { error: string }>;
}

export function createPages({ token, builtDir = new URL('dist/', REPO_ROOT) }: PagesOptions): Pages {
  /** A built file, or null when it is not there. */
  const built = (name: string): Promise<string | null> => readFile(new URL(name, builtDir), 'utf8').catch((error: unknown) => {
    if (at(error, 'code') !== 'ENOENT') throw error;
    return null;
  });

  return {
    async read(path, game) {
      const dashboard = entryOf(DASHBOARDS, path);
      if (dashboard) {
        const page = await built(dashboard);
        return page === null ? { error: NOT_BUILT } : { body: page.replaceAll(TOKEN_PLACEHOLDER, token), type: typeOf('.html') };
      }
      const asset = ASSET.exec(path)?.[1];
      if (asset) {
        const body = await built(`assets/${asset}`);
        return body === null ? { error: 'Not found.' } : { body, type: typeOf(asset) };
      }
      if (game === 'rps' && STAGE_PATHS.includes(path)) {
        // Sent as it is: a page shown on stream never gets the control token.
        const body = await built(RPS_STAGE);
        if (body !== null) return { body, type: typeOf(RPS_STAGE) };
        // Not built: the Trapdoors page below answers instead, and shows nothing while another game is selected.
      }
      const plain = entryOf(PLAIN, path);
      if (!plain) return { error: 'Not found.' };
      return { body: await readFile(new URL(plain, REPO_ROOT), 'utf8'), type: typeOf(plain) };
    },
  };
}

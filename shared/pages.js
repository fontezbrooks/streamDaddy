// Which file answers which address. The home page and the dashboards are React, built by `bun run build` into dist/;
// Trapdoors' full view and overlay are plain files and need no build.
import { readFile } from 'node:fs/promises';

const REPO_ROOT = new URL('../', import.meta.url);
const TOKEN_PLACEHOLDER = '__CONTROL_TOKEN__';
const NOT_BUILT = 'The pages are not built yet. Stop the server and start it with: bun run start (or npm start).';

/** The pages that control the game. They carry the control token. */
const DASHBOARDS = {
  '/': 'shared/home/index.html',
  '/dashboard': 'shared/home/index.html',
  '/trapdoors': 'games/trapdoors/web/index.html',
  '/rps': 'games/rock-paper-scissors/web/index.html',
};
const RPS_STAGE = 'games/rock-paper-scissors/web/stage.html';
const ASSET = /^\/assets\/([\w-]+\.(js|css))$/;
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
// The addresses a streamer put in OBS. They show the selected game's page, so they never have to change.
const STAGE_PATHS = ['/full', '/overlay'];
const PLAIN = {
  '/full': 'games/trapdoors/public/full.html',
  '/overlay': 'games/trapdoors/public/overlay.html',
  '/client.js': 'games/trapdoors/public/client.js',
  '/style.css': 'games/trapdoors/public/style.css',
  '/ui/stream.js': 'shared/ui/stream.js',
  '/ui/tokens.css': 'shared/ui/tokens.css',
  '/ui/player-chip.css': 'shared/ui/player-chip.css',
};

const typeOf = (file) => `${TYPES[file.slice(file.lastIndexOf('.') + 1)]}; charset=utf-8`;

/**
 * @param {{token: string, builtDir?: URL}} options builtDir is where the built pages are
 */
export function createPages({ token, builtDir = new URL('dist/', REPO_ROOT) }) {
  /** A built file, or null when it is not there. */
  const built = (name) => readFile(new URL(name, builtDir), 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });

  return {
    /**
     * @param {string} path the address asked for
     * @param {string} game the selected game
     * @returns {Promise<{body: string, type: string} | {error: string}>}
     */
    async read(path, game) {
      if (Object.hasOwn(DASHBOARDS, path)) {
        const page = await built(DASHBOARDS[path]);
        return page === null ? { error: NOT_BUILT } : { body: page.replaceAll(TOKEN_PLACEHOLDER, token), type: typeOf('.html') };
      }
      const asset = ASSET.exec(path);
      if (asset) {
        const body = await built(`assets/${asset[1]}`);
        return body === null ? { error: 'Not found.' } : { body, type: typeOf(asset[1]) };
      }
      if (game === 'rps' && STAGE_PATHS.includes(path)) {
        // Sent as it is: a page shown on stream never gets the control token.
        const body = await built(RPS_STAGE);
        if (body !== null) return { body, type: typeOf(RPS_STAGE) };
        // Not built: the Trapdoors page below answers instead, and shows nothing while another game is selected.
      }
      if (!Object.hasOwn(PLAIN, path)) return { error: 'Not found.' };
      return { body: await readFile(new URL(PLAIN[path], REPO_ROOT), 'utf8'), type: typeOf(PLAIN[path]) };
    },
  };
}

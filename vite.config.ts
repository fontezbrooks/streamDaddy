import { defineConfig } from 'vite';

// One build for every page, so they share the design library. The files go to dist/, and shared/pages.ts says which
// address shows which page: the home page, a dashboard for each game, and the full view and the overlay of each game.
// Rock paper scissors has one page for both, stage.html.
export default defineConfig({
  input: [
    'shared/home/index.html',
    'games/trapdoors/web/index.html',
    'games/trapdoors/web/full.html',
    'games/trapdoors/web/overlay.html',
    'games/rock-paper-scissors/web/index.html',
    'games/rock-paper-scissors/web/stage.html',
  ],
  build: { outDir: 'dist', emptyOutDir: true },
});

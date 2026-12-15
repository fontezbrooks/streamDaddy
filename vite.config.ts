import { defineConfig } from 'vite';

// One build for every React page, so they share the design library. The files go to dist/, and shared/pages.js
// says which address shows which page: the home page, a dashboard for each game, and rock paper scissors' stage.html,
// which is the full view and the overlay while that game is selected.
export default defineConfig({
  input: [
    'shared/home/index.html',
    'games/trapdoors/web/index.html',
    'games/rock-paper-scissors/web/index.html',
    'games/rock-paper-scissors/web/stage.html',
  ],
  build: { outDir: 'dist', emptyOutDir: true },
});

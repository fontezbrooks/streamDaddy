import { defineConfig } from 'vite';

// The pages are built into web/dist and served by shared/server.js: index.html is the dashboard at /rps,
// stage.html is the full view and the overlay, at /full and /overlay while this game is selected.
export default defineConfig({
  root: 'web',
  base: '/rps/',
  input: ['index.html', 'stage.html'],
  build: { outDir: 'dist', emptyOutDir: true },
});

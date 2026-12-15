import { defineConfig } from 'vite';

// The pages are built into web/dist and served by shared/server.js under /rps.
export default defineConfig({
  root: 'web',
  base: '/rps/',
  build: { outDir: 'dist', emptyOutDir: true },
});

import { defineConfig } from 'vite';

export default defineConfig({
  // Relative URLs, so the build works from any sub-path (GitHub Pages, itch.io, ...).
  base: './',
  build: {
    target: ['es2022', 'safari16', 'chrome100', 'firefox110'],
    // The app is one small chunk, so the module-preload polyfill would be dead weight.
    modulePreload: { polyfill: false },
  },
  // Listen on the LAN so that real phones can open the dev server.
  server: { host: true },
  preview: { host: true },
});

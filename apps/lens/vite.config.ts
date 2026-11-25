import { defineConfig } from 'vite';

// The Worker serves the built app at /lens/. In dev, Vite proxies the API and
// the lens WebSocket to `wrangler dev` on :8787 (or LENS_API, e.g. the deployed
// Worker), so the page stays same-origin.
export default defineConfig({
  base: '/lens/',
  build: { outDir: 'dist', rollupOptions: { input: { main: 'index.html', dev: 'dev.html' } } },
  server: {
    proxy: {
      '/api': { target: process.env.LENS_API ?? 'http://localhost:8787', changeOrigin: true, ws: true },
    },
  },
});

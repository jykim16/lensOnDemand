import { defineConfig } from 'vite';

// Served by the Worker at /studio/. Telegram needs a public https URL, so test
// the studio against a deployed preview (see README); local dev is for layout.
export default defineConfig({
  base: '/studio/',
  build: { outDir: 'dist' },
  // /logo is the Worker's static folder (apps/backend/public/logo), not the studio's:
  // the mark is one file, served from the origin that serves the app.
  server: { proxy: { '/studio/api': 'http://localhost:8787', '/oauth': 'http://localhost:8787', '/logo': 'http://localhost:8787' } },
});

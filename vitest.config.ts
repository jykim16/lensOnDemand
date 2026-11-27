import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: {
      // The Workers runtime module has no Node build; unit tests get the minimal base class.
      'cloudflare:workers': fileURLToPath(new URL('./apps/backend/test/cloudflare-workers.ts', import.meta.url)),
    },
  },
  test: {
    include: ['scripts/**/*.test.ts', 'packages/**/*.test.ts', 'plugins/**/*.test.ts', 'apps/backend/test/**/*.test.ts', 'apps/lens/test/**/*.test.ts', 'apps/studio/test/**/*.test.ts'],
  },
});

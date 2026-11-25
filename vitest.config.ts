import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/**/*.test.ts', 'plugins/**/*.test.ts', 'apps/backend/test/**/*.test.ts', 'apps/lens/test/**/*.test.ts'],
  },
});

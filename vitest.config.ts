import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.spec.ts'],
    testTimeout: 30_000,
    pool: 'forks',
  },
  resolve: {
    alias: {
      '@everdreamsoft/sandraql': new URL('./packages/sandraql/src/index.ts', import.meta.url).pathname,
      '@everdreamsoft/sandra': new URL('./packages/core/src/index.ts', import.meta.url).pathname,
    },
  },
});

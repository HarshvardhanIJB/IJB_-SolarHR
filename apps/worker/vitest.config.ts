import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@solarhr/worker',
    include: ['src/**/*.test.ts'],
    // Database-backed tests create, migrate and seed their own database and run pg-boss on it.
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});

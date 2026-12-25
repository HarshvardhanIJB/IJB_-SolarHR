import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@solarhr/module-tax-declarations',
    include: ['src/**/*.test.ts'],
    // Database-backed tests create, migrate and seed their own database.
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});

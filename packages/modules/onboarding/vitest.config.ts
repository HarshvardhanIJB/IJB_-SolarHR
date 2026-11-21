import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@solarhr/module-onboarding',
    include: ['src/**/*.test.ts'],
    // Database-backed tests create, migrate and seed their own database.
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});

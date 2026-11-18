import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { name: '@solarhr/worker', include: ['src/**/*.test.ts'] },
});

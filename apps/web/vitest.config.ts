import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { name: '@solarhr/web', include: ['src/**/*.test.ts'] },
});

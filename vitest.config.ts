import './scripts/assert-node.mjs';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // One project per package. Module packages join automatically once they have a vitest.config.ts.
    projects: [
      { test: { name: 'repo', include: ['scripts/**/*.test.ts'] } },
      'apps/web',
      'apps/worker',
      'packages/db',
      'packages/core',
      'packages/ui',
      'packages/rules',
      'packages/payroll',
      'packages/modules/*/vitest.config.ts',
    ],
  },
});

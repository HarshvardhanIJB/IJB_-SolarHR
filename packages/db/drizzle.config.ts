import '../../scripts/assert-node.mjs';
import { defineConfig } from 'drizzle-kit';
// Relative import on purpose: @solarhr/core depends on @solarhr/db, so db must not depend on core.
import { getEnv } from '../core/src/env';

try {
  process.loadEnvFile('../../.env');
} catch {
  // No .env file: development defaults from the env module apply.
}

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/index.ts',
  out: './migrations',
  dbCredentials: { url: getEnv().DATABASE_URL },
  // Roles are created by migration 0001, not managed by drizzle-kit.
  entities: { roles: { provider: '', exclude: ['solarhr_app'] } },
});

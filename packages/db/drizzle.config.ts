import '../../scripts/assert-node.mjs';
import { defineConfig } from 'drizzle-kit';
import { getEnv } from '@solarhr/core';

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
});

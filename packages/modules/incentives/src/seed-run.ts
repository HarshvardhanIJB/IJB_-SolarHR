import '../../../../scripts/assert-node.mjs';
import { createDb } from '@solarhr/db';
import { findOrgIdBySlug, getEnv } from '@solarhr/core';
import { seedIncentives, seedIncentivesDemo } from './seed';

try {
  process.loadEnvFile('../../../.env');
} catch {
  // No .env file: development defaults apply.
}

const env = getEnv();
if (env.NODE_ENV === 'production') {
  console.error('Refusing to seed demo data in production.');
  process.exit(1);
}

const client = createDb(env.DATABASE_URL, { max: 2 });
try {
  const orgId = await findOrgIdBySlug(client.db, env.AUTH_ORG_SLUG);
  const summary = await seedIncentives(client.db, orgId);
  console.info(`Incentives: ${summary.permissions} role permissions added.`);
  const demo = await seedIncentivesDemo(client.db, orgId);
  console.info(`Incentives: ${demo.schemes} demo schemes added.`);
} finally {
  await client.close();
}

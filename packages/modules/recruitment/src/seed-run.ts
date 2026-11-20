import '../../../../scripts/assert-node.mjs';
import { createDb } from '@solarhr/db';
import { findOrgIdBySlug, getEnv } from '@solarhr/core';
import { seedRecruitment } from './seed';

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
  const summary = await seedRecruitment(client.db, orgId);
  console.info(
    `Recruitment: ${summary.permissions} role permissions, ${summary.templates} job description templates, workflow ${summary.workflowAdded ? 'added' : 'kept'}, ${summary.demoRequisitions} demo requisitions made.`,
  );
} finally {
  await client.close();
}

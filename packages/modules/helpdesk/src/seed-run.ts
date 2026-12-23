import '../../../../scripts/assert-node.mjs';
import { createDb } from '@solarhr/db';
import { findOrgIdBySlug, getEnv } from '@solarhr/core';
import { seedHelpdeskDemo, seedHelpdeskReference } from './seed';

try {
  process.loadEnvFile('../../../.env');
} catch {
  // No .env file: development defaults apply.
}

const env = getEnv();
const client = createDb(env.DATABASE_URL, { max: 2 });
try {
  const orgId = await findOrgIdBySlug(client.db, env.AUTH_ORG_SLUG);
  const reference = await seedHelpdeskReference(client.db, orgId);
  console.info(
    `Helpdesk: ${reference.permissions} role permissions, ${reference.categories} categories, ${reference.committees} committees added.`,
  );
  if (env.NODE_ENV !== 'production') {
    const demo = await seedHelpdeskDemo(client.db, orgId);
    console.info(
      `Helpdesk demo: ${demo.faq} FAQ articles, ${demo.cases} cases, ${demo.members} committee members.`,
    );
  }
} finally {
  await client.close();
}

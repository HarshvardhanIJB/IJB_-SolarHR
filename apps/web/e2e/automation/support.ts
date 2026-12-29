import { findOrgIdBySlug, getEnv } from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';
import { SUFFIX } from './env';

/* Database access for these browser tests only (the e2e database). */

/** Removes the rules and addresses these tests made, with everything that hangs off them. */
export async function removeAutomationData(): Promise<void> {
  const client = createTestClient(getEnv().DATABASE_URL, { max: 1 });
  try {
    const orgId = await findOrgIdBySlug(client.db, getEnv().AUTH_ORG_SLUG);
    const mine = `select id from automation_rules where org_id = $1 and name like $2`;
    const args = [orgId, `%${SUFFIX}%`];
    // Children first; the runs take their actions and tasks with them.
    await client.pool.query(
      `delete from automation_webhook_deliveries where org_id = $1 and endpoint_id in
         (select id from automation_webhook_endpoints where org_id = $1 and name like $2)`,
      args,
    );
    await client.pool.query(`delete from automation_runs where rule_id in (${mine})`, args);
    await client.pool.query(
      `delete from automation_rule_versions where rule_id in (${mine})`,
      args,
    );
    await client.pool.query(`delete from automation_rules where id in (${mine})`, args);
    await client.pool.query(
      `delete from automation_webhook_endpoints where org_id = $1 and name like $2`,
      args,
    );
  } finally {
    await client.close();
  }
}

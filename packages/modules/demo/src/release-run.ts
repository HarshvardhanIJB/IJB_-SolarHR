import '../../../../scripts/assert-node.mjs';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { findOrgIdBySlug, getEnv } from '@solarhr/core';
import { createDb } from '@solarhr/db';
import pg from 'pg';
import { grantDemoPermissions, prepareDemoOrg } from './release';

/*
 * Release step of a deployment (`pnpm release`, run by the host before each new version goes live):
 *   1. DEMO_RESET=true (and DEMO_MODE=true): empties the database first. Remove the variable after.
 *   2. Migrates the database (`pnpm db:migrate`), always.
 *   3. Only when DEMO_MODE=true: the idempotent demo seed, the suggestion permissions, and no
 *      second factor on the demo organisation. With DEMO_MODE off nothing is seeded, ever.
 * The demo seed scripts refuse to run when NODE_ENV is production; this step runs them as
 * development on purpose, and only after checking DEMO_MODE here.
 */

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const env = getEnv();
const run = (args: string[], extraEnv: Record<string, string> = {}) =>
  execFileSync('pnpm', args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
  });

if (process.env['DEMO_RESET'] === 'true') {
  if (!env.DEMO_MODE) {
    console.error('Refusing to reset: DEMO_RESET only works together with DEMO_MODE=true.');
    process.exit(1);
  }
  console.info('[release] DEMO_RESET: emptying the database');
  const client = new pg.Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try {
    await client.query('DROP SCHEMA IF EXISTS pgboss CASCADE');
    await client.query('DROP SCHEMA IF EXISTS drizzle CASCADE');
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
  } finally {
    await client.end();
  }
}

console.info('[release] migrating');
run(['db:migrate']);

if (!env.DEMO_MODE) {
  console.info('[release] demo mode is off: no demo data');
  process.exit(0);
}

console.info('[release] seeding the demo organisation (invented data)');
run(['db:seed'], {
  NODE_ENV: 'development',
  // The panel signs people in without a password; this one is never shown anywhere.
  SEED_PASSWORD: env.SEED_PASSWORD ?? randomBytes(18).toString('base64url'),
});

const client = createDb(env.DATABASE_URL, { max: 2 });
try {
  const orgId = await findOrgIdBySlug(client.db, env.AUTH_ORG_SLUG);
  const granted = await grantDemoPermissions(client.db, orgId);
  await prepareDemoOrg(client.db, orgId);
  console.info(`[release] demo ready: ${granted} permissions added; staff second factor off`);
} finally {
  await client.close();
}

import '../../../../scripts/assert-node.mjs';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  demoReleaseDecision,
  exitOnBadConfig,
  findOrgIdBySlug,
  getEnv,
  markDemoDatabase,
  NOT_A_DEMO_MESSAGE,
} from '@solarhr/core';
import { createDb } from '@solarhr/db';
import pg from 'pg';
import { configureBucketCors, grantDemoPermissions, prepareDemoOrg } from './release';
import { seedSteps } from './seed-steps';

/*
 * Release step of a deployment (`pnpm release`, run by the host before each new version goes live):
 *   0. DEMO_MODE=true needs a demo database: an empty one (it is marked here) or one already marked.
 *      Otherwise this step refuses before changing anything.
 *   1. DEMO_RESET=true (and DEMO_MODE=true): empties the database first. Remove the variable after.
 *   2. Migrates the database (drizzle-kit migrate, as `pnpm db:migrate` does), always.
 *   3. Only when DEMO_MODE=true: the idempotent demo seed (the packages listed in the root
 *      `db:seed` script, in that order), the suggestion permissions, and no second factor on the
 *      demo organisation. With DEMO_MODE off nothing is seeded, ever.
 * The seed scripts refuse to run when NODE_ENV is production; this step runs them as development
 * on purpose, and only after checking DEMO_MODE here.
 * Memory: a host's release container is small (0.5 GB), so each step is one plain Node process run
 * directly (no pnpm wrappers inside), one after the other.
 */

const root = fileURLToPath(new URL('../../../../', import.meta.url));
// A missing or malformed variable: one plain block naming it, then exit non-zero, before anything runs.
exitOnBadConfig('release step');
const env = getEnv();

function run(command: string, args: string[], cwd: string, extraEnv: Record<string, string> = {}) {
  execFileSync(command, args, { cwd, stdio: 'inherit', env: { ...process.env, ...extraEnv } });
}

// The demo interlock, before anything is changed: DEMO_MODE=true only ever acts on a database that is
// empty (it is marked as a demo below) or already marked as one. A database that holds data and has
// no marker is refused, loudly, and nothing is touched: no reset, no migration, no seed, no 2FA change.
if (env.DEMO_MODE) {
  const probe = createDb(env.DATABASE_URL, { max: 1 });
  try {
    const decision = await demoReleaseDecision(probe.db);
    if (decision === 'refused') {
      console.error(`[release] REFUSED. ${NOT_A_DEMO_MESSAGE}`);
      console.error('[release] Nothing was changed.');
      process.exit(1);
    }
    if (process.env['DEMO_RESET'] === 'true' && decision !== 'marked') {
      console.error(
        '[release] REFUSED. DEMO_RESET empties the database and only works on a database marked as a demo. Nothing was changed.',
      );
      process.exit(1);
    }
  } finally {
    await probe.close();
  }
}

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
run(
  join(root, 'packages/db/node_modules/.bin/drizzle-kit'),
  ['migrate'],
  join(root, 'packages/db'),
);

// Browser uploads go straight to the bucket: allow this site's address. Never stops a release.
{
  const cors = await configureBucketCors();
  const line = `[release] storage upload rule: ${cors.status}: ${cors.detail}`;
  if (cors.status === 'failed') console.warn(line.replace('[release]', '[release] WARNING'));
  else console.info(line);
}

if (!env.DEMO_MODE) {
  console.info('[release] demo mode is off: no demo data');
  process.exit(0);
}

// The schema exists now: mark this database as a demo (only possible while it holds no data).
{
  const marker = createDb(env.DATABASE_URL, { max: 1 });
  try {
    const result = await markDemoDatabase(marker.db);
    if (result === 'marked') console.info('[release] database marked as a demo database');
  } finally {
    await marker.close();
  }
}

console.info('[release] seeding the demo organisation (invented data)');
const seedEnv = {
  NODE_ENV: 'development',
  // The panel signs people in without a password; this one is never shown anywhere.
  SEED_PASSWORD: env.SEED_PASSWORD ?? randomBytes(18).toString('base64url'),
};
// A seed step that fails on a database people have already used (for example a reviewer added a legal
// entity that the period-close seed also wants to give a cycle) must not stop a new version from going
// live. The organisation's own seed (first step) is required; the others are reported and skipped.
const failedSteps: string[] = [];
for (const [index, step] of seedSteps(root).entries()) {
  console.info(`[release] seed ${step.name}`);
  try {
    run(process.execPath, step.args, step.cwd, seedEnv);
  } catch (error) {
    if (index === 0) throw error;
    failedSteps.push(step.name);
    console.warn(`[release] SEED FAILED (continuing): ${step.name}`);
  }
}
if (failedSteps.length > 0) {
  console.warn(
    `[release] ${failedSteps.length} seed step(s) failed: ${failedSteps.join(', ')}. The site still goes live; use DEMO_RESET (docs/DEPLOY.md) for a clean demo database.`,
  );
}

const client = createDb(env.DATABASE_URL, { max: 2 });
try {
  const orgId = await findOrgIdBySlug(client.db, env.AUTH_ORG_SLUG);
  const granted = await grantDemoPermissions(client.db, orgId);
  await prepareDemoOrg(client.db, orgId);
  console.info(`[release] demo ready: ${granted} permissions added; staff second factor off`);
} finally {
  await client.close();
}

import '../../../../scripts/assert-node.mjs';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findOrgIdBySlug, getEnv } from '@solarhr/core';
import { createDb } from '@solarhr/db';
import pg from 'pg';
import { grantDemoPermissions, prepareDemoOrg } from './release';

/*
 * Release step of a deployment (`pnpm release`, run by the host before each new version goes live):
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
const env = getEnv();

function run(command: string, args: string[], cwd: string, extraEnv: Record<string, string> = {}) {
  execFileSync(command, args, { cwd, stdio: 'inherit', env: { ...process.env, ...extraEnv } });
}

/** Workspace package name → folder, for the three places packages live. */
function workspacePackages(): Map<string, string> {
  const found = new Map<string, string>();
  for (const parent of ['apps', 'packages', 'packages/modules']) {
    const base = join(root, parent);
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      const manifest = join(base, entry.name, 'package.json');
      if (entry.isDirectory() && existsSync(manifest)) {
        const { name } = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string };
        if (name) found.set(name, join(base, entry.name));
      }
    }
  }
  return found;
}

/** The seed commands of the root `db:seed` script, in order, as [folder, node args]. */
function seedSteps(): { name: string; cwd: string; args: string[] }[] {
  const rootScripts = (
    JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    }
  ).scripts;
  const packages = workspacePackages();
  return (rootScripts['db:seed'] ?? '').split('&&').map((part) => {
    const name = /--filter\s+(\S+)\s+seed/.exec(part)?.[1];
    const cwd = name ? packages.get(name) : undefined;
    if (!name || !cwd) throw new Error(`Cannot read seed step: ${part.trim()}`);
    const script = (
      JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')) as {
        scripts?: Record<string, string>;
      }
    ).scripts?.['seed'];
    const match = /^tsx\s+(.+)$/.exec(script ?? '');
    if (!match?.[1]) throw new Error(`${name}: seed script is not "tsx <file>"`);
    return { name, cwd, args: ['--import', 'tsx', ...match[1].split(/\s+/)] };
  });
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

if (!env.DEMO_MODE) {
  console.info('[release] demo mode is off: no demo data');
  process.exit(0);
}

console.info('[release] seeding the demo organisation (invented data)');
const seedEnv = {
  NODE_ENV: 'development',
  // The panel signs people in without a password; this one is never shown anywhere.
  SEED_PASSWORD: env.SEED_PASSWORD ?? randomBytes(18).toString('base64url'),
};
for (const step of seedSteps()) {
  console.info(`[release] seed ${step.name}`);
  run(process.execPath, step.args, step.cwd, seedEnv);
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

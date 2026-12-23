import '../../../../scripts/assert-node.mjs';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkConfig,
  demoReleaseDecision,
  formatConfigProblems,
  findOrgIdBySlug,
  getEnv,
  markDemoDatabase,
  missingChannelsLine,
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
 *   3. DEMO_MODE off (a real site): every module's reference data, once per item, in one transaction
 *      (src/real-site.ts); before the setup screen has been used, nothing (the log says so).
 *      Only when DEMO_MODE=true: the idempotent demo seed (the packages listed in the root
 *      `db:seed` script, in that order), the suggestion permissions, and no second factor on the
 *      demo organisation. With DEMO_MODE off nothing invented is seeded, ever.
 *   4. Only when DEMO_MODE=true and DEMO_STORY is not `false`: the demo story (`src/story/run.ts`,
 *      its own process): months of invented history and work waiting for every demo role. A failed
 *      chapter is reported and the release goes on, like a failed seed step.
 * The seed scripts refuse to run when NODE_ENV is production; this step runs them as development
 * on purpose, and only after checking DEMO_MODE here.
 * Every way this step can stop early ends with ONE plain last line `[release] STOPPED: <what stopped
 * it>. <what to do>` (configuration, database not reachable, the demo lock, a migration or seed error):
 * that line is the one to paste when asking for help.
 * Memory: a host's release container is small (0.5 GB), so each step is one plain Node process run
 * directly (no pnpm wrappers inside), one after the other.
 */

const root = fileURLToPath(new URL('../../../../', import.meta.url));

/** The longest the demo story may run inside a release step. */
const STORY_TIME_LIMIT_MS = 10 * 60 * 1000;

/** The last line of every early stop: what stopped it and what to do. Exits non-zero. */
function stop(reason: string, advice: string): never {
  console.error(`[release] STOPPED: ${reason}. ${advice}`);
  process.exit(1);
}

function run(
  command: string,
  args: string[],
  cwd: string,
  extraEnv: Record<string, string> = {},
  timeoutMs?: number,
) {
  execFileSync(command, args, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
    ...(timeoutMs ? { timeout: timeoutMs, killSignal: 'SIGKILL' as const } : {}),
  });
}

/** Why a database cannot be reached, in words, from the error code only (never the address or password). */
function unreachableAdvice(error: unknown): string {
  const code = String((error as { code?: unknown }).code ?? 'unknown');
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return 'the database host name does not resolve: check that DATABASE_URL points at the Postgres service (a reference needs the exact service name shown on the project canvas) and press Deploy again';
  }
  if (code === '28P01' || code === '28000') {
    return 'the database refused the user name or password in DATABASE_URL: use the reference or the value from the Postgres service and press Deploy again';
  }
  if (code === '3D000') {
    return 'the database named in DATABASE_URL does not exist: use the reference or the value from the Postgres service and press Deploy again';
  }
  return 'the database is not accepting connections: check that the Postgres service is deployed and awake (a sleeping database wakes within a minute: deploy again), and that DATABASE_URL is its address';
}

async function main(): Promise<void> {
  // A missing or malformed variable: one plain block naming each, then the last line.
  const problems = checkConfig();
  if (problems.length > 0) {
    console.error(formatConfigProblems(problems, 'release step'));
    stop(
      `configuration is wrong (${problems.map((p) => p.name).join(', ')})`,
      "Set those variables on this service's Variables tab and deploy the change",
    );
  }
  const env = getEnv();
  {
    const channels = missingChannelsLine('release');
    if (channels) console.warn(channels);
  }

  // Can the database be reached at all?
  const reach = new pg.Client({
    connectionString: env.DATABASE_URL,
    connectionTimeoutMillis: 20_000,
  });
  try {
    await reach.connect();
    await reach.query('select 1');
  } catch (error) {
    stop('the database cannot be reached', unreachableAdvice(error));
  } finally {
    await reach.end().catch(() => undefined);
  }

  // The demo interlock, before anything is changed: DEMO_MODE=true only ever acts on a database that is
  // empty (it is marked as a demo below) or already marked as one. A database that holds data and has
  // no marker is refused, loudly, and nothing is touched: no reset, no migration, no seed, no 2FA change.
  if (env.DEMO_MODE) {
    const probe = createDb(env.DATABASE_URL, { max: 1 });
    try {
      const decision = await demoReleaseDecision(probe.db);
      if (decision === 'refused') {
        console.error(`[release] ${NOT_A_DEMO_MESSAGE}`);
        stop(
          'refused by the demo lock: this database holds data and is not marked as a demo database',
          'Nothing was changed. Turn DEMO_MODE off, or point DATABASE_URL at a new empty database',
        );
      }
      if (process.env['DEMO_RESET'] === 'true' && decision !== 'marked') {
        stop(
          'refused by the demo lock: DEMO_RESET empties the database and only works on one marked as a demo',
          'Nothing was changed. Remove DEMO_RESET',
        );
      }
    } finally {
      await probe.close();
    }
  }

  if (process.env['DEMO_RESET'] === 'true') {
    if (!env.DEMO_MODE) {
      stop(
        'DEMO_RESET only works together with DEMO_MODE=true',
        'Nothing was changed. Remove DEMO_RESET',
      );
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
  try {
    run(
      join(root, 'packages/db/node_modules/.bin/drizzle-kit'),
      ['migrate'],
      join(root, 'packages/db'),
    );
  } catch {
    stop(
      'a database migration failed (the error is printed just above)',
      'Nothing after it ran. Fix the cause shown above and deploy again; on a demo database DEMO_RESET (docs/DEPLOY.md) starts clean',
    );
  }

  // Browser uploads go straight to the bucket: allow this site's address. Never stops a release.
  {
    const cors = await configureBucketCors();
    const line = `[release] storage upload rule: ${cors.status}: ${cors.detail}`;
    if (cors.status === 'failed') console.warn(line.replace('[release]', '[release] WARNING'));
    else console.info(line);
  }

  if (!env.DEMO_MODE) {
    // A real site: every module's reference data, added once per item (src/real-site.ts).
    console.info('[release] demo mode is off: no demo data; applying reference data');
    try {
      run(
        process.execPath,
        ['--import', 'tsx', 'src/reference-run.ts'],
        join(root, 'packages/modules/demo'),
      );
    } catch {
      stop(
        'reference data could not be applied (the error is printed just above)',
        'Nothing of it was changed (one transaction). Fix the cause shown above and deploy again',
      );
    }
    return;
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
    } catch {
      if (index === 0) {
        stop(
          `the organisation's demo seed (${step.name}) failed (the error is printed just above)`,
          'Nothing else was seeded. Fix the cause shown above and deploy again, or use DEMO_RESET (docs/DEPLOY.md)',
        );
      }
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

  if (process.env['DEMO_STORY'] === 'false') {
    console.info('[release] demo story: switched off (DEMO_STORY=false)');
    return;
  }
  console.info('[release] demo story (invented history)');
  try {
    // At most ten minutes, so a story that hangs cannot keep a deploy from going live. A killed run
    // leaves whole steps behind (each service call is its own transaction); the next deploy finds
    // them by their keys and goes on from there.
    run(
      process.execPath,
      ['--import', 'tsx', 'src/story/run.ts'],
      join(root, 'packages/modules/demo'),
      seedEnv,
      STORY_TIME_LIMIT_MS,
    );
  } catch (error) {
    const { status, signal } = error as { status?: number; signal?: string };
    if (signal === 'SIGKILL') {
      console.warn(
        '[release] DEMO STORY STOPPED after ten minutes (continuing): the next deploy continues it. The site still goes live.',
      );
      return;
    }
    console.warn(
      status === 2
        ? '[release] DEMO STORY: some chapters failed (continuing; their lines say which). The site still goes live.'
        : '[release] DEMO STORY FAILED (continuing): the error is printed just above. The site still goes live.',
    );
  }
}

main().catch((error: unknown) => {
  console.error(error);
  stop(
    `an unexpected error (${(error as { name?: string }).name ?? 'error'}, printed just above)`,
    'Nothing more ran. Send this last line and the error above',
  );
});

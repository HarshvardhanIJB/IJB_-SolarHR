import '../../../../scripts/assert-node.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

/*
 * Browser tests of demo mode (Playwright project `demo`) run against their own database, because
 * demo mode switches the organisation's staff second factor off and the other projects need it on.
 * This creates a fresh database named by DEMO_DATABASE_URL (Playwright derives `<database>_demo` from
 * DATABASE_URL) and runs
 * the same release step a deployment runs (`pnpm release` with DEMO_MODE=true): migrations, the demo
 * seed, the suggestion permissions. Test use only.
 */

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const target = new URL(
  process.env['DEMO_DATABASE_URL'] ?? 'postgres://solarhr:solarhr@localhost:5433/solarhr_demo',
);
const name = target.pathname.slice(1);
if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`Unsafe database name: ${name}`);

const admin = new URL(target);
admin.pathname = '/postgres';
const client = new pg.Client({ connectionString: admin.toString() });
await client.connect();
try {
  await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await client.query(`CREATE DATABASE "${name}"`);
} finally {
  await client.end();
}

const result = spawnSync('pnpm', ['release'], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...process.env,
    DATABASE_URL: target.toString(),
    DEMO_MODE: 'true',
    DEMO_STORY_RENDER: 'true',
    NODE_ENV: 'development',
  },
});
process.exit(result.status ?? 1);

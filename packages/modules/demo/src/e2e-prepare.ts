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

// The demo sweep's later date (E2E_STORY_AT_REAL_TIME): the servers run at a pinned date weeks
// ahead, while the story runs at the real one, as on a site nobody has released to since.
const env: NodeJS.ProcessEnv = {
  ...process.env,
  DATABASE_URL: target.toString(),
  DEMO_MODE: 'true',
  DEMO_STORY_RENDER: 'true',
  NODE_ENV: 'development',
};
if (process.env['E2E_STORY_AT_REAL_TIME'] === 'true') {
  delete env['E2E_PIN_NOW_MS'];
  delete env['E2E_PIN_REAL_MS'];
}
const result = spawnSync('pnpm', ['release'], { cwd: root, stdio: 'inherit', env });
if (result.status !== 0) process.exit(result.status ?? 1);

// The payslip and register PDFs a hosted site's worker draws: these tests run without a worker.
const drawn = spawnSync(process.execPath, ['--import', 'tsx', 'src/draw-outputs.ts'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  stdio: 'inherit',
  env,
});
process.exit(drawn.status ?? 1);

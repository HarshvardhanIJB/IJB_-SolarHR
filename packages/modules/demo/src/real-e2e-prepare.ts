import '../../../../scripts/assert-node.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

/*
 * Browser test of a real site from empty (Playwright project `real-site`): a fresh database named by
 * REAL_DATABASE_URL (Playwright derives `<database>_real` from DATABASE_URL), then the same release
 * step a real deployment runs (`pnpm release` with DEMO_MODE off): migrations and nothing else,
 * because no organisation exists until the setup screen has been used. Test use only.
 */

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const target = new URL(
  process.env['REAL_DATABASE_URL'] ?? 'postgres://solarhr:solarhr@localhost:5433/solarhr_real',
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
    DEMO_MODE: 'false',
    NODE_ENV: 'development',
  },
});
process.exit(result.status ?? 1);

import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createDb, type DbClient } from './client';
import { migrateDatabase } from './migrate';

/*
 * Test isolation: every test file gets its own throwaway database on the shared Postgres server,
 * so several worktrees (and Vitest workers) can run integration tests at the same time.
 *
 *   const testDb = await createTestDatabase(getEnv().DATABASE_URL);
 *   afterAll(() => testDb.drop());
 *   testDb.client.db ...   // migrated, empty
 *
 * Databases are named `solarhr_test_<epoch-seconds>_<random>`; ones older than a day are left over
 * from crashed runs and are dropped opportunistically.
 */

const PREFIX = 'solarhr_test_';
const STALE_AFTER_SECONDS = 24 * 60 * 60;

function withDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

async function adminQuery(baseUrl: string, statements: string[]): Promise<pg.QueryResult[]> {
  const client = new pg.Client({
    connectionString: withDatabase(baseUrl, 'postgres'),
    connectionTimeoutMillis: 3000,
  });
  await client.connect();
  try {
    const results: pg.QueryResult[] = [];
    for (const statement of statements) results.push(await client.query(statement));
    return results;
  } finally {
    await client.end();
  }
}

/** True when the Postgres server behind `baseUrl` accepts connections. */
export async function isDatabaseReachable(baseUrl: string): Promise<boolean> {
  try {
    await adminQuery(baseUrl, ['select 1']);
    return true;
  } catch {
    return false;
  }
}

export interface TestDatabase {
  name: string;
  url: string;
  client: DbClient;
  drop: () => Promise<void>;
}

async function dropStale(baseUrl: string): Promise<void> {
  const [result] = await adminQuery(baseUrl, [
    `select datname from pg_database where datname like '${PREFIX}%'`,
  ]);
  const now = Math.floor(Date.now() / 1000);
  for (const row of (result?.rows ?? []) as { datname: string }[]) {
    const created = Number(row.datname.slice(PREFIX.length).split('_')[0]);
    if (Number.isFinite(created) && now - created > STALE_AFTER_SECONDS) {
      await adminQuery(baseUrl, [`drop database if exists "${row.datname}" with (force)`]).catch(
        () => undefined,
      );
    }
  }
}

/** Creates and migrates a fresh database. Call `drop()` in `afterAll`. */
export async function createTestDatabase(
  baseUrl: string,
  options: { migrate?: boolean } = {},
): Promise<TestDatabase> {
  await dropStale(baseUrl).catch(() => undefined);
  const name = `${PREFIX}${Math.floor(Date.now() / 1000)}_${randomBytes(4).toString('hex')}`;
  await adminQuery(baseUrl, [`create database "${name}"`]);
  const url = withDatabase(baseUrl, name);
  if (options.migrate !== false) await migrateDatabase(url);
  const client = createDb(url, { max: 20 });
  return {
    name,
    url,
    client,
    drop: async () => {
      await client.close().catch(() => undefined);
      await adminQuery(baseUrl, [`drop database if exists "${name}" with (force)`]);
    },
  };
}

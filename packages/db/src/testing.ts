import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import pg from 'pg';
import type { DbClient } from './client';
import { migrateDatabase, migrationsFolder } from './migrate';
import { createTestClient, TEST_CONNECT_TIMEOUT_MS } from './testing-client';
import { watchOverlappingQueries } from './testing-watch';

export { createTestClient, TEST_CONNECT_TIMEOUT_MS } from './testing-client';

/*
 * Test isolation: every test file gets its own throwaway database on the shared Postgres server,
 * so several worktrees (and Vitest workers) can run integration tests at the same time.
 *
 *   const testDb = await createTestDatabase(getEnv().DATABASE_URL);
 *   afterAll(() => testDb.drop());
 *   testDb.client.db ...   // migrated, empty
 *
 * Databases are named `solarhr_test_<epoch-seconds>_<random>`; ones older than a day are left over
 * from crashed runs and are dropped opportunistically. The templates they are copied from are dropped
 * too once unused for a day (see `sweepTemplates`).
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
    connectionTimeoutMillis: TEST_CONNECT_TIMEOUT_MS,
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

/*
 * Migrating 260+ tables for every test file was slow and, with several files at once, exhausted
 * Postgres's lock table. Instead the migrations run once into a template database named after a hash
 * of the migration files, and each test database is a copy of it (`create database ... template`).
 * Changed migrations get a new hash, so a new template. Nobody connects to a finished template, which
 * is what lets many copies be made at the same time.
 */
const TEMPLATE_PREFIX = 'solarhr_tpl_';
const TEMPLATE_LOCK = 7_314_002; // advisory lock key: one template build at a time per server
const TEMPLATE_RESTAMP_SECONDS = 60 * 60;
const templates = new Map<string, Promise<string>>();

function migrationsHash(): string {
  const hash = createHash('sha256');
  const files = readdirSync(migrationsFolder, { recursive: true, encoding: 'utf8' }).sort();
  for (const file of files) {
    const full = join(migrationsFolder, file);
    if (!statSync(full).isFile()) continue;
    hash.update(file).update('\0').update(readFileSync(full)).update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

/*
 * Postgres does not record when a database was made or last copied, and a template's name only holds
 * the migrations' hash. So each template carries its last use in its database comment, and one that no
 * run has asked for in a day is dropped; losing it only costs a rebuild. Call this while holding
 * TEMPLATE_LOCK: a build happens only under that lock, so any `_building_` database seen here was
 * left by a crashed one.
 */
async function sweepTemplates(admin: pg.Client, current: string): Promise<void> {
  const { rows } = await admin.query<{ datname: string; note: string | null }>(
    `select datname, shobj_description(oid, 'pg_database') as note
       from pg_database where starts_with(datname, $1)`,
    [TEMPLATE_PREFIX],
  );
  const now = Math.floor(Date.now() / 1000);
  const stamp = (name: string) => `comment on database "${name}" is 'last_used=${now}'`;
  for (const { datname, note } of rows) {
    const lastUsed = Number(/^last_used=(\d+)$/.exec(note ?? '')?.[1] ?? Number.NaN);
    let statement: string | null = null;
    if (datname.includes('_building_')) {
      statement = `drop database if exists "${datname}" with (force)`;
    } else if (datname === current) {
      // Not on every call: a comment waits for copies of the template that are under way.
      if (!(now - lastUsed < TEMPLATE_RESTAMP_SECONDS)) statement = stamp(datname);
    } else if (Number.isNaN(lastUsed)) {
      statement = stamp(datname); // Made before templates were stamped: its day starts now.
    } else if (now - lastUsed > STALE_AFTER_SECONDS) {
      statement = `drop database if exists "${datname}"`;
    }
    // One database that cannot be dropped must not keep the others, or the stamp, from being done.
    if (statement) await admin.query(statement).catch(() => undefined);
  }
}

async function buildTemplate(baseUrl: string): Promise<string> {
  const template = `${TEMPLATE_PREFIX}${migrationsHash()}`;
  const admin = new pg.Client({
    connectionString: withDatabase(baseUrl, 'postgres'),
    connectionTimeoutMillis: TEST_CONNECT_TIMEOUT_MS,
  });
  await admin.connect();
  try {
    // Other workers and worktrees wait here while one of them builds the template.
    await admin.query('select pg_advisory_lock($1)', [TEMPLATE_LOCK]);
    const exists = await admin.query('select 1 from pg_database where datname = $1', [template]);
    if (exists.rowCount === 0) {
      // Build under a temporary name, then rename: a half-built template is never used.
      const building = `${template}_building_${randomBytes(4).toString('hex')}`;
      await admin.query(`create database "${building}"`);
      try {
        await migrateDatabase(withDatabase(baseUrl, building));
        await admin.query(`alter database "${building}" rename to "${template}"`);
      } catch (error) {
        await admin.query(`drop database if exists "${building}" with (force)`).catch(() => {});
        throw error;
      }
    }
    await sweepTemplates(admin, template).catch(() => undefined);
    return template;
  } finally {
    await admin.query('select pg_advisory_unlock($1)', [TEMPLATE_LOCK]).catch(() => {});
    await admin.end();
  }
}

function migratedTemplate(baseUrl: string): Promise<string> {
  let template = templates.get(baseUrl);
  if (!template) {
    template = buildTemplate(baseUrl);
    templates.set(baseUrl, template);
    template.catch(() => templates.delete(baseUrl));
  }
  return template;
}

async function copyTemplate(baseUrl: string, name: string): Promise<void> {
  const copy = async () => {
    const template = await migratedTemplate(baseUrl);
    await adminQuery(baseUrl, [`create database "${name}" template "${template}"`]);
  };
  try {
    await copy();
  } catch (error) {
    // 3D000: the template was swept away after this process looked it up. Build it again, once.
    if ((error as { code?: string }).code !== '3D000') throw error;
    templates.delete(baseUrl);
    await copy();
  }
}

/** Waits, at most a few seconds, until no backend is connected to the database any more. */
async function waitForBackendsGone(baseUrl: string, database: string): Promise<void> {
  for (let tries = 0; tries < 60; tries += 1) {
    const [result] = await adminQuery(baseUrl, [
      `select count(*)::int as n from pg_stat_activity where datname = '${database}'`,
    ]).catch(() => [undefined]);
    if (!result || (result.rows[0] as { n: number }).n === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/**
 * Creates a fresh, migrated database (a copy of the template). Call `drop()` in `afterAll` and return
 * its promise: it fails when a query of this database ran on a connection that was still answering
 * another.
 */
export async function createTestDatabase(
  baseUrl: string,
  options: { migrate?: boolean } = {},
): Promise<TestDatabase> {
  await dropStale(baseUrl).catch(() => undefined);
  const name = `${PREFIX}${Math.floor(Date.now() / 1000)}_${randomBytes(4).toString('hex')}`;
  if (options.migrate === false) {
    await adminQuery(baseUrl, [`create database "${name}"`]);
  } else {
    await copyTemplate(baseUrl, name);
  }
  const url = withDatabase(baseUrl, name);
  const client = createTestClient(url, { max: 20 });
  const overlaps = watchOverlappingQueries(client.pool);
  return {
    name,
    url,
    client,
    drop: async () => {
      await client.close().catch(() => undefined);
      // `pool.end()` returns once it has told each client to end, not once the server has closed the
      // backend; forcing the drop in that gap terminates a connection that is still closing and the
      // driver reports it as an uncaught 57P01. So wait (bounded) for the backends to be gone first.
      await waitForBackendsGone(baseUrl, name);
      await adminQuery(baseUrl, [`drop database if exists "${name}" with (force)`]);
      const seen = overlaps();
      if (seen.length > 0) {
        throw new Error(
          `${seen.length} query(ies) started on a connection still answering another, or connection errors (run one session's reads one after another):\n${[...new Set(seen)].join('\n')}`,
        );
      }
    },
  };
}

export interface WakingDatabase {
  /** A connection string for the database as it is while "asleep": the port refuses connections. */
  url: string;
  /** Starts forwarding to the real database (the database "wakes"). */
  wake: () => Promise<void>;
  /** Number of connections accepted since the wake. */
  accepted: () => number;
  close: () => Promise<void>;
}

/**
 * A database that is asleep until `wake()`: a free local port that refuses connections (ECONNREFUSED,
 * as a sleeping host's database does), then forwards every connection to the real database at
 * `targetUrl`. Lets a test see what the code does when the connection is refused first and works
 * later. With `answerAfterMs` each connection is accepted at once and answered only after that time, as
 * on a machine too busy to open one quickly. Call `close()` in `afterAll`.
 */
export async function createWakingDatabase(
  targetUrl: string,
  options: { answerAfterMs?: number } = {},
): Promise<WakingDatabase> {
  const target = new URL(targetUrl);
  // Find a free port, then release it: until the wake nothing listens there.
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));

  let accepted = 0;
  const sockets = new Set<net.Socket>();
  const proxy = net.createServer((client) => {
    accepted += 1;
    const upstream = net.connect(Number(target.port || 5432), target.hostname);
    sockets.add(client);
    sockets.add(upstream);
    // What the client sends meanwhile waits in its socket until it is read.
    const forward = () => {
      if (client.destroyed || upstream.destroyed) return;
      client.pipe(upstream);
      upstream.pipe(client);
    };
    if (options.answerAfterMs) setTimeout(forward, options.answerAfterMs).unref();
    else forward();
    const end = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on('error', end);
    upstream.on('error', end);
    client.on('close', end);
    upstream.on('close', end);
  });

  const url = new URL(targetUrl);
  url.hostname = '127.0.0.1';
  url.port = String(port);
  return {
    url: url.toString(),
    wake: () => new Promise<void>((resolve) => proxy.listen(port, '127.0.0.1', resolve)),
    accepted: () => accepted,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      if (proxy.listening) await new Promise<void>((resolve) => proxy.close(() => resolve()));
    },
  };
}

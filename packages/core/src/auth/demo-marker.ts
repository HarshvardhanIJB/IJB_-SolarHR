import { createHash } from 'node:crypto';
import { sql } from '@solarhr/db/orm';
import { demoDatabaseMarker, type Database } from '@solarhr/db';

/*
 * The demo interlock. Demo mode (DEMO_MODE=true) hands out phone codes, signs people in without a
 * password and switches the staff second factor off, so it must be impossible to turn on against real
 * data. A database counts as a demo only if it carries a marker row, which the release step writes
 * the first time it runs with DEMO_MODE=true, and only on a freshly migrated database that holds no
 * organisation, person or login. Everything that is demo-only checks the marker first:
 *   - the release step (before it changes anything), see packages/modules/demo/src/release-run.ts
 *   - web app and worker start-up (they refuse to run), apps/web/src/instrumentation.ts, runtime.ts
 *   - the demo code sender and sign-in plugin (never built without it), apps/web/src/server/auth.ts
 */

/** The demo organisation's stable id: the same recipe as `seedId('org')` in the seed (a test checks it). */
export const DEMO_ORG_ID = (() => {
  const hex = createHash('sha1').update('solarhr-demo:org').digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
})();

export class DemoInterlockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DemoInterlockError';
  }
}

/** True when the table exists and has at least one row. */
async function tableHasRows(db: Database, table: 'orgs' | 'users' | 'people'): Promise<boolean> {
  const exists = await db.execute<{ found: boolean }>(
    sql`select to_regclass(${`public.${table}`}) is not null as found`,
  );
  if (!exists.rows[0]?.found) return false;
  const rows = await db.execute<{ present: boolean }>(
    sql`select exists (select 1 from ${sql.identifier(table)}) as present`,
  );
  return Boolean(rows.rows[0]?.present);
}

/** True when the database holds an organisation, a person or a login. */
export async function databaseHoldsData(db: Database): Promise<boolean> {
  for (const table of ['orgs', 'users', 'people'] as const) {
    if (await tableHasRows(db, table)) return true;
  }
  return false;
}

/** True when the database carries the demo marker. */
export async function isDemoDatabase(db: Database): Promise<boolean> {
  const exists = await db.execute<{ found: boolean }>(
    sql`select to_regclass('public.demo_database_marker') is not null as found`,
  );
  if (!exists.rows[0]?.found) return false;
  const rows = await db.execute<{ present: boolean }>(
    sql`select exists (select 1 from demo_database_marker) as present`,
  );
  return Boolean(rows.rows[0]?.present);
}

export const NOT_A_DEMO_MESSAGE =
  'DEMO_MODE=true refused: this database is not marked as a demo database. Demo mode only runs on a ' +
  'database that the release step marked when it was empty (docs/DEPLOY.md). Turn DEMO_MODE off, or use a new empty database.';

/** Throws unless the database is a marked demo database. */
export async function assertDemoDatabase(db: Database): Promise<void> {
  if (!(await isDemoDatabase(db))) throw new DemoInterlockError(NOT_A_DEMO_MESSAGE);
}

/**
 * What the release step may do with DEMO_MODE=true: `marked` (already a demo), `fresh` (empty: the
 * marker may be written once the schema exists), or `refused` (holds data and has no marker).
 * Reads only; it changes nothing.
 */
export async function demoReleaseDecision(db: Database): Promise<'marked' | 'fresh' | 'refused'> {
  if (await isDemoDatabase(db)) return 'marked';
  return (await databaseHoldsData(db)) ? 'refused' : 'fresh';
}

/**
 * Writes the marker. Only on a database that holds no organisation, person or login; throws
 * otherwise. Needs the `demo_database_marker` table (the migrations have run). Idempotent.
 */
export async function markDemoDatabase(db: Database): Promise<'marked' | 'already'> {
  if (await isDemoDatabase(db)) return 'already';
  if (await databaseHoldsData(db)) {
    throw new DemoInterlockError(
      'Refusing to mark this database as a demo: it already holds an organisation, a person or a login.',
    );
  }
  await db.insert(demoDatabaseMarker).values({ orgId: DEMO_ORG_ID });
  return 'marked';
}

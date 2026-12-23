import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from '@solarhr/db';
import { MAX_DUMP_BYTES } from './constants';
import { BackupError } from './errors';
import { assertToolsFit, pgEnvFor, runTool, scrubToolText, type PgTools } from './pg-tools';
import type { BackupManifest } from './manifest';

export interface DumpResult {
  bytes: Buffer;
  serverMajor: number;
  migrationLevel: BackupManifest['migrationLevel'];
  tables: BackupManifest['tables'];
  audit: BackupManifest['audit'];
}

/** The few things used of a pooled connection (the pool's own type is not importable here). */
interface Connection {
  query(text: string): Promise<{ rows: Record<string, unknown>[] }>;
  release(): void;
}
export function connectionOf(db: Database): Promise<Connection> {
  return (db as unknown as { $client: { connect(): Promise<Connection> } }).$client.connect();
}

/** The name of a table inside double quotes, for a count query. Names come from the catalog, not from a person. */
const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/**
 * One consistent picture of the database: a read-only repeatable-read transaction exports a
 * snapshot, the row counts are taken in it, and pg_dump reads that same snapshot, so the manifest's
 * counts are exactly what the dump holds, even while the site is in use.
 */
export async function takeDump(
  db: Database,
  databaseUrl: string,
  tools: PgTools,
): Promise<DumpResult> {
  const client = await connectionOf(db);
  const folder = await mkdtemp(join(tmpdir(), 'solarhr-dump-'));
  const file = join(folder, 'dump.custom');
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const snapshot = String(
      (await client.query('select pg_export_snapshot() as snapshot')).rows[0]?.['snapshot'],
    );
    const serverNum = Number(
      (await client.query('show server_version_num')).rows[0]?.['server_version_num'],
    );
    const serverMajor = Math.floor(serverNum / 10000);
    await assertToolsFit(tools, serverMajor);

    const names = (
      await client.query(
        `select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relkind in ('r', 'p') order by c.relname`,
      )
    ).rows.map((row) => String(row['name']));
    const tables: Record<string, number> = {};
    for (const name of names) {
      const row = (await client.query(`select count(*)::text as n from public.${quote(name)}`))
        .rows[0];
      tables[name] = Number(row?.['n']);
    }
    const migrations = (
      await client.query(
        `select count(*)::int as n, (array_agg(hash order by created_at desc))[1] as last
         from drizzle.__drizzle_migrations`,
      )
    ).rows[0];
    const auditRow = (
      await client.query(
        'select count(*)::text as n, min(seq)::text as lo, max(seq)::text as hi from audit_log',
      )
    ).rows[0];

    const result = await runTool(
      tools.dump,
      ['--format=custom', `--snapshot=${snapshot}`, '--file', file],
      pgEnvFor(databaseUrl),
    );
    if (result.code !== 0) {
      throw new BackupError('dump_failed', `pg_dump failed: ${scrubToolText(result.stderr)}`);
    }
    await client.query('COMMIT');

    const size = (await stat(file)).size;
    if (size > MAX_DUMP_BYTES) {
      throw new BackupError(
        'too_large',
        `The dump is ${Math.round(size / 1048576)} MB, more than the ${MAX_DUMP_BYTES / 1048576} MB this worker seals in memory. Streaming upload is needed.`,
      );
    }
    return {
      bytes: await readFile(file),
      serverMajor,
      migrationLevel: {
        count: Number(migrations?.['n']),
        lastHash: migrations?.['last'] ? String(migrations['last']) : null,
      },
      tables,
      audit: {
        rows: Number(auditRow?.['n']),
        minSeq: auditRow?.['lo'] ? String(auditRow['lo']) : null,
        maxSeq: auditRow?.['hi'] ? String(auditRow['hi']) : null,
      },
    };
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    await rm(folder, { recursive: true, force: true });
  }
}

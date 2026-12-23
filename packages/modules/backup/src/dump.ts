import type { Database } from '@solarhr/db';
import { BackupError } from './errors';
import { assertToolsFit, pgEnvFor, runTool, scrubToolText, type PgTools } from './pg-tools';
import type { BackupManifest } from './manifest';
import { ChunkSealer, type BackupKey } from './seal';

/** Takes the sealed dump a piece at a time (the upload); one call at a time, and pg_dump waits for each. */
export type DumpSink = (chunk: Buffer) => Promise<void>;

export interface DumpResult {
  plainBytes: number;
  /** The most plain bytes the sealer held at once. */
  peakSealerBytes: number;
  serverMajor: number;
  ownerRole: string;
  migrationLevel: BackupManifest['migrationLevel'];
  tables: BackupManifest['tables'];
  audit: BackupManifest['audit'];
}

/** The few things used of a pooled connection (the pool's own type is not importable here). */
export interface Connection {
  query(text: string): Promise<{ rows: Record<string, unknown>[] }>;
  release(): void;
  on(event: 'error', listener: (error: Error) => void): unknown;
}
export function connectionOf(db: Database): Promise<Connection> {
  return (db as unknown as { $client: { connect(): Promise<Connection> } }).$client.connect();
}

/** The name of a table inside double quotes, for a count query. Names come from the catalog, not from a person. */
const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** pg_dump's arguments: never an address or a password (those travel in the child's environment). */
export function dumpArgs(snapshot: string): string[] {
  return ['--format=custom', `--snapshot=${snapshot}`];
}

/**
 * One consistent picture of the database: a read-only repeatable-read transaction exports a
 * snapshot, the row counts are taken in it, and pg_dump reads that same snapshot, so the manifest's
 * counts are exactly what the dump holds, even while the site is in use. pg_dump writes to its
 * standard output, which is sealed chunk by chunk as it arrives and handed to `sink` (the upload) with
 * back-pressure: no plain dump is ever written to disk, and no more than a chunk or two is in memory.
 */
export async function takeDump(
  db: Database,
  databaseUrl: string,
  tools: PgTools,
  key: BackupKey,
  sink: DumpSink,
): Promise<DumpResult> {
  const client = await connectionOf(db);
  // A connection held open while pg_dump runs may be cut by the server: that fails the dump (its next
  // query throws), it must not take the process down.
  client.on('error', () => undefined);
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const snapshot = String(
      (await client.query('select pg_export_snapshot() as snapshot')).rows[0]?.['snapshot'],
    );
    const serverNum = Number(
      (await client.query('show server_version_num')).rows[0]?.['server_version_num'],
    );
    const serverMajor = Math.floor(serverNum / 10000);
    const ownerRole = String((await client.query('select current_user as role')).rows[0]?.['role']);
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

    const sealer = new ChunkSealer(key);
    const result = await runTool(tools.dump, dumpArgs(snapshot), pgEnvFor(databaseUrl), {
      onStdout: async (chunk) => {
        for (const sealed of sealer.write(chunk)) await sink(sealed);
      },
    });
    if (result.code !== 0) {
      throw new BackupError('dump_failed', `pg_dump failed: ${scrubToolText(result.stderr)}`);
    }
    for (const sealed of sealer.finish()) await sink(sealed);
    await client.query('COMMIT');
    return {
      plainBytes: sealer.plainBytes,
      peakSealerBytes: sealer.peakPending,
      serverMajor,
      ownerRole,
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
  }
}

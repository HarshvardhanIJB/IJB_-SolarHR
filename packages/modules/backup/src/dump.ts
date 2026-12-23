import type { Database } from '@solarhr/db';
import { MAX_DUMP_BYTES } from './constants';
import { BackupError } from './errors';
import { assertToolsFit, pgEnvFor, runTool, scrubToolText, type PgTools } from './pg-tools';
import type { BackupManifest } from './manifest';
import { ChunkSealer, type BackupKey } from './seal';

export interface DumpResult {
  /** The sealed dump. The plain dump never touches a disk: it goes from pg_dump through the sealer into memory. */
  sealed: Buffer;
  plainBytes: number;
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

/** pg_dump's arguments: never an address or a password (those travel in the child's environment). */
export function dumpArgs(snapshot: string): string[] {
  return ['--format=custom', `--snapshot=${snapshot}`];
}

/**
 * One consistent picture of the database: a read-only repeatable-read transaction exports a
 * snapshot, the row counts are taken in it, and pg_dump reads that same snapshot, so the manifest's
 * counts are exactly what the dump holds, even while the site is in use. pg_dump writes to its
 * standard output, which is sealed chunk by chunk as it arrives: no plain dump is ever written to disk.
 */
export async function takeDump(
  db: Database,
  databaseUrl: string,
  tools: PgTools,
  key: BackupKey,
): Promise<DumpResult> {
  const client = await connectionOf(db);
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

    const sealer = new ChunkSealer(key);
    const parts: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    const keep = (chunks: Buffer[]) => {
      for (const chunk of chunks) {
        parts.push(chunk);
        size += chunk.length;
      }
      tooLarge ||= size > MAX_DUMP_BYTES;
    };
    const result = await runTool(tools.dump, dumpArgs(snapshot), pgEnvFor(databaseUrl), {
      onStdout: (chunk) => keep(sealer.write(chunk)),
    });
    if (result.code !== 0) {
      throw new BackupError('dump_failed', `pg_dump failed: ${scrubToolText(result.stderr)}`);
    }
    keep(sealer.finish());
    await client.query('COMMIT');
    if (tooLarge) {
      throw new BackupError(
        'too_large',
        `The dump is ${Math.round(size / 1048576)} MB, more than the ${MAX_DUMP_BYTES / 1048576} MB this worker holds in memory. Streaming upload is needed.`,
      );
    }
    return {
      sealed: Buffer.concat(parts),
      plainBytes: sealer.plainBytes,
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
  }
}

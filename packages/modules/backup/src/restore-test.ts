import { randomBytes, randomUUID } from 'node:crypto';
import { and, desc, eq, isNull, sql } from '@solarhr/db/orm';
import { backupRuns, createDb } from '@solarhr/db';
import { systemActor, withScope, writeAudit, type FieldCipher } from '@solarhr/core';
import type { StreamingObjectStore } from '@solarhr/core/storage';
import type { BackupContext } from './context';
import { BackupError } from './errors';
import { assertDroppable, databaseNameOf, newScratchName, withDatabaseName } from './guard';
import { manifestSchema, type BackupManifest, type RestoreCheck } from './manifest';
import { assertToolsFit, pgEnvFor, restoreFailureText, runTool, scrubToolText } from './pg-tools';
import { createHash } from 'node:crypto';
import { keyFingerprint, openStream } from './seal';
import { connectionOf } from './dump';

export interface RestoreOutcome {
  runId: string;
  status: 'ok' | 'failed';
  testedRunId: string | null;
  checks: RestoreCheck[];
  error: string | null;
}

export interface RestoreTestContext extends BackupContext {
  /** Opens the site's encrypted fields (the keys of this deployment, not the backup key). */
  cipher: FieldCipher;
  /** Test seam: a hand-made manifest in place of the stored one (a partial dump, for instance). */
  manifestOverride?: (manifest: BackupManifest) => BackupManifest;
}

const ENCRYPTED_CANARY = { table: 'person_identifiers', purpose: 'person_identifiers.value' };

/** The object as a stream from the first bucket that has it (the site bucket, then the second one). */
async function streamFrom(
  stores: (StreamingObjectStore | null)[],
  key: string,
): Promise<AsyncIterable<Buffer> | null> {
  for (const store of stores) {
    if (!store) continue;
    const found = await store.getStream(key);
    if (found) return found;
  }
  return null;
}

async function readFrom(
  stores: (StreamingObjectStore | null)[],
  key: string,
): Promise<Buffer | null> {
  for (const store of stores) {
    if (!store) continue;
    const bytes = await store.get(key);
    if (bytes) return bytes;
  }
  return null;
}

/** Creates the scratch database (CREATE DATABASE runs outside a transaction) and remembers its name. */
async function createScratch(
  ctx: BackupContext,
  created: Set<string>,
  runId: string,
): Promise<string> {
  const name = newScratchName(ctx.now(), randomBytes(4).toString('hex'));
  // Written down BEFORE the database is made: a worker that dies in between leaves a name to clean up, never a copy nobody knows of.
  await withScope(ctx.db, systemActor(ctx.orgId), (s) =>
    s.tx.update(backupRuns).set({ scratchDatabase: name }).where(eq(backupRuns.id, runId)),
  );
  try {
    await ctx.db.execute(sql.raw(`create database "${name}"`));
  } catch {
    throw new BackupError(
      'scratch_failed',
      'The scratch database could not be created. The database user needs permission to create databases.',
    );
  }
  created.add(name);
  return name;
}

/** Drops a scratch database, and only one this run created: the guard refuses anything else. */
export async function dropScratch(
  ctx: Pick<BackupContext, 'db' | 'databaseUrl'>,
  name: string,
  created: ReadonlySet<string>,
): Promise<void> {
  assertDroppable({ name, createdThisRun: created, liveDatabaseUrl: ctx.databaseUrl });
  await ctx.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
}

async function scalarRows(
  conn: Awaited<ReturnType<typeof connectionOf>>,
  text: string,
): Promise<Record<string, unknown>[]> {
  return (await conn.query(text)).rows;
}

/** Checks the restored scratch database against the manifest. Returns every check, in order. */
async function inspectRestored(
  ctx: RestoreTestContext,
  scratchUrl: string,
  manifest: BackupManifest,
): Promise<RestoreCheck[]> {
  const scratch = createDb(scratchUrl, { max: 1 });
  // The scratch database is dropped under this connection if anything goes wrong: that is not an error of the process.
  scratch.pool.on('error', () => undefined);
  const checks: RestoreCheck[] = [];
  try {
    const conn = await connectionOf(scratch.db);
    conn.on('error', () => undefined);
    try {
      // 1. Migration level.
      const mig = (
        await scalarRows(
          conn,
          `select count(*)::int as n, (array_agg(hash order by created_at desc))[1] as last
           from drizzle.__drizzle_migrations`,
        )
      )[0];
      const n = Number(mig?.['n']);
      const last = mig?.['last'] ? String(mig['last']) : null;
      const levelOk =
        n === manifest.migrationLevel.count && last === manifest.migrationLevel.lastHash;
      checks.push({
        name: 'migration_level',
        status: levelOk ? 'ok' : 'failed',
        detail: levelOk
          ? `The restored database is at migration ${n}, as the manifest says.`
          : `The restored database is at migration ${n} but the manifest says ${manifest.migrationLevel.count}.`,
      });

      // 2. Every table of the manifest is there, with the same number of rows.
      const missing: string[] = [];
      const different: string[] = [];
      for (const [table, expected] of Object.entries(manifest.tables)) {
        const exists = await scalarRows(
          conn,
          `select 1 as x from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relname = '${table.replace(/'/g, "''")}' and c.relkind in ('r','p')`,
        );
        if (exists.length === 0) {
          missing.push(table);
          continue;
        }
        const got = Number(
          (
            await scalarRows(
              conn,
              `select count(*)::text as n from public."${table.replace(/"/g, '""')}"`,
            )
          )[0]?.['n'],
        );
        if (got !== expected) different.push(`${table}: expected ${expected}, restored ${got}`);
      }
      checks.push({
        name: 'tables',
        status: missing.length === 0 ? 'ok' : 'failed',
        detail:
          missing.length === 0
            ? `All ${Object.keys(manifest.tables).length} tables of the manifest are in the restored database.`
            : `${missing.length} table(s) of the manifest are missing from the restored database (first: ${missing[0]}).`,
      });
      checks.push({
        name: 'row_counts',
        status: different.length === 0 ? 'ok' : 'failed',
        detail:
          different.length === 0
            ? 'Every table has the row count the manifest recorded.'
            : `${different.length} table(s) have a different row count (first: ${different[0]}).`,
      });

      // 3. One encrypted field opens with this site's keys.
      const sample = (
        await scalarRows(
          conn,
          `select org_id::text as org_id, value_enc from ${ENCRYPTED_CANARY.table} order by id limit 1`,
        ).catch(() => [] as Record<string, unknown>[])
      )[0];
      if (!sample) {
        checks.push({
          name: 'field_decrypt',
          status: 'skipped',
          detail: 'No encrypted identifier is stored yet, so there was nothing to open.',
        });
      } else {
        try {
          await ctx.cipher.decrypt(String(sample['value_enc']), {
            orgId: String(sample['org_id']),
            purpose: ENCRYPTED_CANARY.purpose,
          });
          checks.push({
            name: 'field_decrypt',
            status: 'ok',
            detail: 'An encrypted identifier from the restored data opens with this site’s keys.',
          });
        } catch {
          checks.push({
            name: 'field_decrypt',
            status: 'failed',
            detail:
              'An encrypted identifier from the restored data does not open with this site’s keys (FIELD_ENCRYPTION_KEYS).',
          });
        }
      }

      // 4. The audit trail is whole and still append-only.
      const audit = (
        await scalarRows(
          conn,
          'select count(*)::text as n, min(seq)::text as lo, max(seq)::text as hi from audit_log',
        ).catch(() => [] as Record<string, unknown>[])
      )[0];
      const guarded = (
        await scalarRows(
          conn,
          `select 1 as x from pg_trigger where tgname = 'audit_log_no_update_delete' and not tgisinternal`,
        ).catch(() => [] as Record<string, unknown>[])
      ).length;
      const auditOk =
        audit !== undefined &&
        Number(audit['n']) === manifest.audit.rows &&
        (audit['lo'] ? String(audit['lo']) : null) === manifest.audit.minSeq &&
        (audit['hi'] ? String(audit['hi']) : null) === manifest.audit.maxSeq &&
        guarded > 0;
      checks.push({
        name: 'audit_trail',
        status: auditOk ? 'ok' : 'failed',
        detail: auditOk
          ? `All ${manifest.audit.rows} audit entries are there and the trail still refuses edits.`
          : 'The audit trail does not match the manifest, or its protection against edits is missing.',
      });
    } finally {
      conn.release();
    }
  } finally {
    await scratch.close();
  }
  return checks;
}

/**
 * Restores the newest backup into a scratch database and checks it against its manifest. The scratch
 * database has the fixed prefix and is dropped at the end; only a database this run created, with that
 * prefix and not the live one, can be dropped. Nothing here ever writes to the live database except
 * the run's own row. Restoring over the live database is a written procedure for a person.
 */
export async function runRestoreTest(ctx: RestoreTestContext): Promise<RestoreOutcome> {
  const runId = randomUUID();
  await withScope(ctx.db, systemActor(ctx.orgId), (s) =>
    s.tx.insert(backupRuns).values({
      id: runId,
      orgId: ctx.orgId,
      kind: 'restore_test',
      status: 'running',
      startedAt: ctx.now(),
    }),
  );
  const created = new Set<string>();
  let checks: RestoreCheck[] = [];
  let testedRunId: string | null = null;
  let failure: string | null = null;
  try {
    const [latest] = await withScope(ctx.db, systemActor(ctx.orgId), (s) =>
      s.tx
        .select()
        .from(backupRuns)
        .where(
          and(
            eq(backupRuns.orgId, ctx.orgId),
            eq(backupRuns.kind, 'backup'),
            eq(backupRuns.status, 'ok'),
            isNull(backupRuns.prunedAt),
          ),
        )
        .orderBy(desc(backupRuns.startedAt))
        .limit(1),
    );
    if (!latest?.objectKey || !latest.manifestKey) {
      throw new BackupError('no_backup', 'There is no backup to test yet.');
    }
    testedRunId = latest.id;
    const stores = [ctx.primary, ctx.second];
    const manifestBytes = await readFrom(stores, latest.manifestKey);
    if (!manifestBytes) {
      throw new BackupError('dump_missing', 'The backup’s manifest is not in the bucket any more.');
    }
    const parsed = manifestSchema.safeParse(JSON.parse(manifestBytes.toString('utf8')));
    if (!parsed.success) {
      throw new BackupError('unreadable', 'The backup’s manifest cannot be read.');
    }
    const manifest = ctx.manifestOverride ? ctx.manifestOverride(parsed.data) : parsed.data;
    // First pass over the file: its checksum, a piece at a time. A damaged file is named as damaged here,
    // before anything is restored.
    const first = await streamFrom(stores, latest.objectKey);
    if (!first) {
      throw new BackupError('dump_missing', 'The backup file is not in the bucket any more.');
    }
    const hash = createHash('sha256');
    for await (const piece of first) hash.update(piece);
    if (hash.digest('hex') !== manifest.dump.checksum) {
      throw new BackupError(
        'checksum_mismatch',
        'The backup file is damaged: its checksum does not match the manifest.',
      );
    }
    const known = ctx.keys.byId.get(manifest.keyId);
    if (!known) {
      throw new BackupError(
        'wrong_key',
        `This backup was sealed with key "${manifest.keyId}", which is not among the keys on this site.`,
      );
    }
    const ours = keyFingerprint(known);
    if (ours !== manifest.keyFingerprint) {
      throw new BackupError(
        'wrong_key',
        `This backup was sealed with a different key (fingerprint ${manifest.keyFingerprint}); the key "${manifest.keyId}" on this site is ${ours}.`,
      );
    }

    const serverNum = Number(
      (await ctx.db.execute(sql`show server_version_num`)).rows[0]?.['server_version_num'],
    );
    await assertToolsFit(ctx.tools, Math.floor(serverNum / 10000));

    // Second pass: the object is opened a chunk at a time and fed to pg_restore on its standard input.
    // The plain dump is never written to disk and never held whole; a stream that is cut, extended or
    // altered throws before its last chunk's final flag, kills pg_restore and fails the test.
    const second = await streamFrom(stores, latest.objectKey);
    if (!second) {
      throw new BackupError('dump_missing', 'The backup file is not in the bucket any more.');
    }
    const plain = openStream(second, ctx.keys);
    const scratchName = await createScratch(ctx, created, runId);
    const scratchUrl = withDatabaseName(ctx.databaseUrl, scratchName);
    // The live database is never the target: the name is checked once more before the tool runs.
    if (scratchName === databaseNameOf(ctx.databaseUrl)) {
      throw new BackupError('unsafe_drop', 'The scratch database would be the live database.');
    }
    const result = await runTool(
      ctx.tools.restore,
      ['--no-owner', '--exit-on-error', '--dbname', scratchName],
      pgEnvFor(scratchUrl),
      { stdinStream: plain },
    );
    if (result.code !== 0) {
      throw new BackupError('restore_failed', restoreFailureText(result.stderr));
    }
    checks = await inspectRestored(ctx, scratchUrl, manifest);
  } catch (error) {
    if (!(error instanceof BackupError)) {
      console.error(`[worker] restore test: unexpected error: ${scrubToolText(String(error))}`);
    }
    failure =
      error instanceof BackupError
        ? error.message
        : 'The restore test stopped on an unexpected error (it is in the worker log).';
    checks.push({
      name: error instanceof BackupError ? error.code : 'unexpected',
      status: 'failed',
      detail: failure,
    });
  } finally {
    for (const name of created) {
      try {
        await dropScratch(ctx, name, created);
        await withScope(ctx.db, systemActor(ctx.orgId), (s) =>
          s.tx.update(backupRuns).set({ scratchDatabase: null }).where(eq(backupRuns.id, runId)),
        );
      } catch (error) {
        // Not swallowed: the name stays on the run and the next look at the clock drops it (recover.ts).
        console.error(
          `[worker] restore test: could not drop scratch database ${name}: ${scrubToolText(String(error))}`,
        );
      }
    }
  }
  const firstBad = checks.find((c) => c.status === 'failed');
  const status = firstBad ? 'failed' : 'ok';
  const error = failure ?? firstBad?.detail ?? null;
  await withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
    await s.tx
      .update(backupRuns)
      .set({ status, finishedAt: ctx.now(), testedRunId, checks, error })
      .where(eq(backupRuns.id, runId));
    await writeAudit(s.tx, s.actor, {
      action: status === 'ok' ? 'backup.restore_test.pass' : 'backup.restore_test.fail',
      entityType: 'backup.run',
      entityId: runId,
      metadata: {
        testedRunId,
        failed: checks.filter((c) => c.status === 'failed').map((c) => c.name),
      },
    });
  });
  return { runId, status, testedRunId, checks, error };
}

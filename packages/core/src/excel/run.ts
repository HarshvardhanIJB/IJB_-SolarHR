import { createHash } from 'node:crypto';
import { and, eq, sql } from '@solarhr/db/orm';
import { importRuns, type Database } from '@solarhr/db';
import { hasPermission, type Actor } from '../access/actor';
import { withScope, type ScopedSession } from '../access/scope';
import { AccessDeniedError } from '../errors';
import { readWorkbook, type RawTable } from './read';
import { buildAnnotatedWorkbook, buildTemplateWorkbook, exportToBuffer } from './workbook';
import { type ImportContext, type ImportSpec, type ParsedRow, type RowIssue } from './spec';
import { validateTable } from './validate';

export interface ImportFile {
  fileName: string;
  bytes: Uint8Array;
}

export interface DryRunReport {
  ok: boolean;
  fileSha256: string;
  rowCount: number;
  skipped: number;
  errors: RowIssue[];
  warnings: RowIssue[];
  /** Workbook with the problems marked; present when there is anything to report. */
  annotated: Buffer | null;
}

const nowOf = (now?: () => Date) => (now ?? (() => new Date()))();

function assertCan(s: ScopedSession, permission: string): void {
  if (!hasPermission(s.actor, permission)) throw new AccessDeniedError();
}

/** Template workbook for a spec. Needs the spec's import permission. */
export async function createTemplate(
  s: ScopedSession,
  spec: ImportSpec,
  now?: () => Date,
): Promise<Buffer> {
  assertCan(s, spec.permissions.import);
  return buildTemplateWorkbook(spec, { s, now: nowOf(now) });
}

/** Export of the spec's records. Sensitive columns are masked unless the actor holds the reveal permission. */
export async function exportRecords(
  s: ScopedSession,
  spec: ImportSpec,
  now?: () => Date,
): Promise<{ bytes: Buffer; rows: number; revealed: boolean }> {
  assertCan(s, spec.permissions.export);
  const reveal = spec.permissions.reveal ? hasPermission(s.actor, spec.permissions.reveal) : false;
  const hasSensitive = spec.columns.some((column) => column.sensitive);
  const result = await exportToBuffer(spec, { s, now: nowOf(now) }, { reveal });
  await s.audit({
    action: 'excel.export',
    entityType: 'excel.import_spec',
    entityId: spec.key,
    metadata: { rows: result.rows, sensitiveColumnsRevealed: hasSensitive && reveal },
  });
  return { ...result, revealed: hasSensitive && reveal };
}

async function analyse(
  s: ScopedSession,
  spec: ImportSpec,
  file: ImportFile,
  now: () => Date,
): Promise<{ table: RawTable; rows: ParsedRow[]; issues: RowIssue[]; skipped: number }> {
  const table = await readWorkbook(spec, file.bytes);
  const ctx: ImportContext = { s, now: now() };
  const result = await validateTable(spec, ctx, table);
  return { table, ...result };
}

function report(
  spec: ImportSpec,
  file: ImportFile,
  analysis: Awaited<ReturnType<typeof analyse>>,
  annotated: Buffer | null,
): DryRunReport {
  return {
    ok: !analysis.issues.some((issue) => issue.severity === 'error'),
    fileSha256: createHash('sha256').update(file.bytes).digest('hex'),
    rowCount: analysis.rows.length,
    skipped: analysis.skipped,
    errors: analysis.issues.filter((issue) => issue.severity === 'error'),
    warnings: analysis.issues.filter((issue) => issue.severity === 'warning'),
    annotated,
  };
}

/**
 * Dry run: validates the file and reports every problem by row and column, plus an annotated
 * workbook. Writes nothing.
 */
export async function dryRunImport(
  s: ScopedSession,
  spec: ImportSpec,
  file: ImportFile,
  now?: () => Date,
): Promise<DryRunReport> {
  assertCan(s, spec.permissions.import);
  const at = nowOf(now);
  const analysis = await analyse(s, spec, file, () => at);
  const annotated =
    analysis.issues.length > 0
      ? await buildAnnotatedWorkbook(spec, analysis.table, analysis.issues, at)
      : null;
  return report(spec, file, analysis, annotated);
}

export type ImportOutcome<T = unknown> =
  | { status: 'committed'; runId: string; summary: T; report: DryRunReport }
  | { status: 'already_imported'; runId: string; summary: unknown }
  | { status: 'rejected'; report: DryRunReport };

export interface RunImportOptions {
  /** Defaults to the file's SHA-256: the same file never imports twice. */
  idempotencyKey?: string;
  now?: () => Date;
}

/**
 * Commits the file: validates again inside the transaction, then applies all rows through the
 * spec's commit function (which uses the scope helper) and records the run, or changes nothing.
 * Re-running the same file (or key) returns the earlier result and does not duplicate rows.
 */
export async function runImport<T>(
  db: Database,
  actor: Actor,
  spec: ImportSpec<T>,
  file: ImportFile,
  options: RunImportOptions = {},
): Promise<ImportOutcome<T>> {
  const sha = createHash('sha256').update(file.bytes).digest('hex');
  const key = options.idempotencyKey ?? sha;
  const now = nowOf(options.now);
  const existingRun = (s: ScopedSession) =>
    s.tx
      .select()
      .from(importRuns)
      .where(
        and(
          eq(importRuns.orgId, s.actor.orgId),
          eq(importRuns.specKey, spec.key),
          eq(importRuns.idempotencyKey, key),
        ),
      );
  try {
    return await withScope(db, actor, async (s): Promise<ImportOutcome<T>> => {
      assertCan(s, spec.permissions.import);
      // Uploads of the same file (same key) take turns: the second waits for the first to commit,
      // then finds its run and returns it instead of colliding with its rows.
      await s.tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`${s.actor.orgId}:${spec.key}:${key}`}))`,
      );
      const [previous] = await existingRun(s);
      if (previous)
        return { status: 'already_imported', runId: previous.id, summary: previous.summary };

      const analysis = await analyse(s, spec, file, () => now);
      if (analysis.issues.some((issue) => issue.severity === 'error')) {
        const annotated = await buildAnnotatedWorkbook(spec, analysis.table, analysis.issues, now);
        return { status: 'rejected', report: report(spec, file, analysis, annotated) };
      }
      const summary = await spec.commit({ s, now }, analysis.rows);
      const [run] = await s.tx
        .insert(importRuns)
        .values({
          orgId: s.actor.orgId,
          specKey: spec.key,
          specVersion: spec.version,
          fileName: file.fileName.slice(0, 200),
          fileSha256: sha,
          idempotencyKey: key,
          rowCount: analysis.rows.length,
          warningCount: analysis.issues.filter((issue) => issue.severity === 'warning').length,
          summary: summary as never,
          committedBy: s.actor.userId,
        })
        .returning({ id: importRuns.id });
      await s.audit({
        action: 'excel.import.commit',
        entityType: 'excel.import_spec',
        entityId: spec.key,
        metadata: {
          runId: run!.id,
          fileSha256: sha,
          rows: analysis.rows.length,
          summary: summary as never,
        },
      });
      return {
        status: 'committed',
        runId: run!.id,
        summary,
        report: report(spec, file, analysis, null),
      };
    });
  } catch (error) {
    // A concurrent run of the same file won the unique key; the work above rolled back.
    let cause: unknown = error;
    let duplicate = false;
    for (let depth = 0; cause && depth < 4; depth++) {
      const info = cause as { code?: string; cause?: unknown };
      if (info.code === '23505') duplicate = true;
      cause = info.cause;
    }
    if (duplicate) {
      const run = await withScope(db, actor, async (s) => (await existingRun(s))[0]);
      if (run) return { status: 'already_imported', runId: run.id, summary: run.summary };
      // A unique violation that is not a repeat of this import is a real conflict in the data.
    }
    throw error;
  }
}

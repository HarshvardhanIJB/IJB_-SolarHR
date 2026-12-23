import { createHash } from 'node:crypto';
import { and, desc, eq, inArray, sql } from '@solarhr/db/orm';
import { importRuns, migrationBatches, users } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  defineApprovalEntity,
  getFieldCipher,
  ScopedSession as Session,
  hasPermission,
  loadActor,
  resubmitRequest,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import {
  buildAnnotatedWorkbook,
  getImportSpec,
  readWorkbook,
  validateTable,
  type ImportSpec,
  type ParsedRow,
  type RowIssue,
} from '@solarhr/core/excel';
import { OUTSIDE_BAND_CODE } from '@solarhr/module-compensation';
import {
  BATCH_AUDIT,
  BATCH_ENTITY,
  PAYLOAD_PURPOSE,
  PAY_TOTAL_PURPOSE,
  STEPS,
  type StepKey,
} from './constants';
import { stepStates } from './checklist';
import { migrationPermissions as p, requireOrgWide } from './permissions';
import { decodeRows, encodeRows, monthlyPaise } from './pure';

/*
 * The staging of a migration file (WP-64). A user uploads a file for one step: the kit reads it and
 * runs its dry run. A clean file is held as sealed parsed rows (the file itself is never stored); the
 * uploader sends it for approval; a second person approves, and only then do the rows go in, in the
 * approver's transaction, all or nothing. The same file in the same step is one batch: a rerun
 * changes nothing. When a batch is committed or rejected its sealed rows are blanked.
 */

export type BatchRow = typeof migrationBatches.$inferSelect;

const MAX_ISSUES = 200;
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export function stepOfSpec(specKey: string): StepKey {
  const step = STEPS.find((candidate) => candidate.specKey === specKey && candidate.staged);
  if (!step) throw new ValidationError('errors.migration.unknownStep');
  return step.key;
}

/** Totals to compare with the earlier records, read from the parsed file. */
export function sourceTotalsOf(
  specKey: string,
  rows: ParsedRow[],
  issues: RowIssue[],
): { totals: Record<string, unknown>; payMonthly: bigint | null; exceptionRows: number[] } {
  const exceptionRows = issues.filter((i) => i.code === OUTSIDE_BAND_CODE).map((i) => i.row);
  if (specKey === 'leave.opening') {
    const byType: Record<string, number> = {};
    for (const row of rows) {
      const code = text(row.values['leaveType']).toUpperCase();
      byType[code] = (byType[code] ?? 0) + Math.round(Number(row.values['days']) * 1000);
    }
    return {
      totals: { rows: rows.length, leaveMilliByType: byType },
      payMonthly: null,
      exceptionRows,
    };
  }
  if (specKey === 'compensation.pay_history') {
    const latest = new Map<string, { date: string; annual: bigint }>();
    for (const row of rows) {
      const who = row.refs['employeeCode'] ?? row.refs['workEmail'];
      const annual = row.values['annualPay'];
      if (!who || typeof annual !== 'bigint') continue;
      const date = text(row.values['effectiveFrom']);
      const known = latest.get(who);
      if (!known || date > known.date) latest.set(who, { date, annual });
    }
    let monthly = 0n;
    for (const entry of latest.values()) monthly += monthlyPaise(entry.annual);
    return {
      totals: { rows: rows.length, people: latest.size },
      payMonthly: monthly,
      exceptionRows,
    };
  }
  return { totals: { rows: rows.length }, payMonthly: null, exceptionRows };
}

export interface UploadResult {
  batchId: string;
  status: BatchRow['status'];
  /** True when this exact file was already a batch: nothing was added. */
  alreadyUploaded: boolean;
  rowCount: number;
  errors: RowIssue[];
  warnings: RowIssue[];
  /** The workbook with the problems marked, for download now (it is not kept). */
  annotated: Buffer | null;
}

function specFor(specKey: string): ImportSpec {
  stepOfSpec(specKey);
  try {
    return getImportSpec(specKey);
  } catch {
    throw new NotFoundError('errors.migration.unknownStep');
  }
}

/** The step before this one must be committed: people must exist before their balances, pay and identifiers. */
async function assertPreviousCommitted(s: ScopedSession, step: StepKey): Promise<void> {
  const index = STEPS.findIndex((x) => x.key === step);
  const previous = STEPS[index - 1];
  if (!previous) return;
  const states = await stepStates(s);
  if (states.get(previous.key)?.state !== 'committed') {
    throw new ConflictError('errors.migration.previousStep');
  }
}

export async function uploadBatch(
  s: ScopedSession,
  input: { specKey: string; fileName: string; bytes: Uint8Array },
  options: { now?: Date } = {},
): Promise<UploadResult> {
  requireOrgWide(s, p['migration.batch.upload']);
  const spec = specFor(input.specKey);
  if (!hasPermission(s.actor, spec.permissions.import)) throw new AccessDeniedError();
  const step = stepOfSpec(input.specKey);
  await assertPreviousCommitted(s, step);
  const sha = createHash('sha256').update(input.bytes).digest('hex');
  const [same] = await s.tx
    .select()
    .from(migrationBatches)
    .where(
      and(
        eq(migrationBatches.orgId, s.actor.orgId),
        eq(migrationBatches.specKey, spec.key),
        eq(migrationBatches.fileSha256, sha),
        inArray(migrationBatches.status, ['dry_run_clean', 'awaiting_approval', 'committed']),
      ),
    );
  if (same) {
    return {
      batchId: same.id,
      status: same.status,
      alreadyUploaded: true,
      rowCount: same.rowCount,
      errors: [],
      warnings: [],
      annotated: null,
    };
  }
  const now = options.now ?? new Date();
  const table = await readWorkbook(spec, input.bytes);
  const result = await validateTable(spec, { s, now }, table);
  const errors = result.issues.filter((i) => i.severity === 'error');
  const warnings = result.issues.filter((i) => i.severity === 'warning');
  const clean = errors.length === 0;
  const annotated =
    result.issues.length > 0 ? await buildAnnotatedWorkbook(spec, table, result.issues, now) : null;
  const { totals, payMonthly, exceptionRows } = sourceTotalsOf(
    spec.key,
    result.rows,
    result.issues,
  );
  const cipher = getFieldCipher();
  const orgId = s.actor.orgId;
  const [row] = await s.tx
    .insert(migrationBatches)
    .values({
      orgId,
      step,
      specKey: spec.key,
      fileName: input.fileName.slice(0, 200),
      fileSha256: sha,
      status: clean ? 'dry_run_clean' : 'dry_run_errors',
      rowCount: result.rows.length,
      warningCount: warnings.length,
      issues: result.issues.slice(0, MAX_ISSUES).map((i) => ({
        severity: i.severity,
        row: i.row,
        ...(i.column ? { column: i.column } : {}),
        code: i.code,
        message: i.message,
      })),
      sourceTotals: totals,
      payTotalEnc:
        clean && payMonthly !== null
          ? await cipher.encrypt(payMonthly.toString(), { orgId, purpose: PAY_TOTAL_PURPOSE })
          : null,
      exceptionRows: clean ? exceptionRows : [],
      payloadEnc: clean
        ? await cipher.encrypt(encodeRows(result.rows), { orgId, purpose: PAYLOAD_PURPOSE })
        : null,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: migrationBatches.id });
  await s.audit({
    action: 'migration.upload',
    entityType: BATCH_AUDIT,
    entityId: row!.id,
    metadata: {
      specKey: spec.key,
      fileName: input.fileName.slice(0, 200),
      fileSha256: sha,
      rows: result.rows.length,
      errors: errors.length,
      warnings: warnings.length,
    },
  });
  return {
    batchId: row!.id,
    status: clean ? 'dry_run_clean' : 'dry_run_errors',
    alreadyUploaded: false,
    rowCount: result.rows.length,
    errors,
    warnings,
    annotated,
  };
}

async function loadBatch(s: ScopedSession, id: string, lock = false): Promise<BatchRow> {
  const query = s.tx
    .select()
    .from(migrationBatches)
    .where(and(eq(migrationBatches.orgId, s.actor.orgId), eq(migrationBatches.id, id)));
  const [row] = lock ? await query.for('update') : await query;
  if (!row) throw new NotFoundError();
  return row;
}

/** Sends a clean batch for a second person's approval. Exceptions outside the pay band must be accepted first. */
export async function submitBatch(
  s: ScopedSession,
  id: string,
  input: { acceptExceptions?: boolean } = {},
): Promise<{ approvalRequestId: string }> {
  requireOrgWide(s, p['migration.batch.upload']);
  const batch = await loadBatch(s, id, true);
  if (batch.createdBy !== s.actor.userId) throw new AccessDeniedError();
  const spec = specFor(batch.specKey);
  if (!hasPermission(s.actor, spec.permissions.import)) throw new AccessDeniedError();
  if (batch.status !== 'dry_run_clean') throw new ConflictError('errors.migration.notReady');
  const exceptions = batch.exceptionRows ?? [];
  if (exceptions.length > 0 && !batch.exceptionsAcceptedAt) {
    if (!input.acceptExceptions)
      throw new ValidationError('errors.migration.exceptionsNotAccepted');
    await s.tx
      .update(migrationBatches)
      .set({ exceptionsAcceptedBy: s.actor.userId, exceptionsAcceptedAt: new Date() })
      .where(eq(migrationBatches.id, id));
    await s.audit({
      action: 'migration.exceptions.accept',
      entityType: BATCH_AUDIT,
      entityId: id,
      metadata: { rows: exceptions.length },
    });
  }
  const title = `Go-live import: ${spec.title}, ${batch.rowCount} rows`;
  const facts = { step: batch.step, rows: batch.rowCount, outsideBand: exceptions.length };
  // The latest request of this batch: resubmitted when it was sent back.
  const open = (
    await s.tx.execute<{ id: string; status: string }>(sqlOpenRequest(s.actor.orgId, id))
  ).rows[0];
  let requestId: string;
  if (open?.status === 'sent_back') {
    requestId = (await resubmitRequest(s, open.id, { facts, title })).id;
  } else {
    requestId = (
      await submitForApproval(s, {
        entityType: BATCH_ENTITY,
        entityId: id,
        makerId: batch.createdBy ?? s.actor.userId!,
        title,
        facts,
      })
    ).id;
  }
  await s.tx
    .update(migrationBatches)
    .set({
      status: 'awaiting_approval',
      approvalRequestId: requestId,
      submittedAt: new Date(),
      updatedBy: s.actor.userId,
    })
    .where(eq(migrationBatches.id, id));
  await s.audit({
    action: 'migration.submit',
    entityType: BATCH_AUDIT,
    entityId: id,
    metadata: {
      requestId,
      specKey: batch.specKey,
      rows: batch.rowCount,
      outsideBand: exceptions.length,
    },
  });
  return { approvalRequestId: requestId };
}

function sqlOpenRequest(orgId: string, entityId: string) {
  return sql`select id, status from approval_requests
    where org_id = ${orgId}::uuid and entity_type = ${BATCH_ENTITY} and entity_id = ${entityId}
    order by created_at desc limit 1`;
}

/** Drops a batch that is not yet sent (a better file is coming). Its sealed rows are blanked. */
export async function discardBatch(s: ScopedSession, id: string): Promise<void> {
  requireOrgWide(s, p['migration.batch.upload']);
  const batch = await loadBatch(s, id, true);
  if (batch.createdBy !== s.actor.userId) throw new AccessDeniedError();
  if (batch.status !== 'dry_run_clean' && batch.status !== 'dry_run_errors') {
    throw new ConflictError('errors.migration.notReady');
  }
  await settle(s, id, 'rejected');
  await s.audit({ action: 'migration.discard', entityType: BATCH_AUDIT, entityId: id });
}

async function settle(
  s: ScopedSession,
  id: string,
  status: BatchRow['status'],
  extra: Partial<typeof migrationBatches.$inferInsert> = {},
) {
  const purge = status === 'committed' || status === 'rejected';
  await s.tx
    .update(migrationBatches)
    .set({
      status,
      ...(purge ? { payloadEnc: null, payloadPurgedAt: new Date() } : {}),
      ...extra,
    })
    .where(eq(migrationBatches.id, id));
}

/** Runs inside the approver's decision: the rows go in all together, or the decision rolls back. */
async function commitApproved(
  trusted: ScopedSession,
  approverId: string | null,
  batchId: string,
): Promise<void> {
  const batch = await loadBatch(trusted, batchId, true);
  if (batch.status !== 'awaiting_approval' || !batch.payloadEnc) {
    throw new ConflictError('errors.migration.notAwaiting');
  }
  const spec = specFor(batch.specKey);
  const rows = decodeRows(
    await getFieldCipher().decrypt(batch.payloadEnc, {
      orgId: batch.orgId,
      purpose: PAYLOAD_PURPOSE,
    }),
  );
  const [already] = await trusted.tx
    .select({ id: importRuns.id })
    .from(importRuns)
    .where(
      and(
        eq(importRuns.orgId, batch.orgId),
        eq(importRuns.specKey, spec.key),
        eq(importRuns.idempotencyKey, batch.fileSha256),
      ),
    );
  if (already) throw new ConflictError('errors.migration.alreadyImported');
  // The rows go in as the person who uploaded the file (so what they create names them as its maker
  // and a second person has approved it here), inside the approver's transaction.
  const uploader = batch.createdBy
    ? await loadActor(trusted.tx, { orgId: batch.orgId, userId: batch.createdBy })
    : trusted.actor;
  const writer = new Session(trusted.tx, uploader, getFieldCipher());
  const summary = (await spec.commit({ s: writer, now: new Date() }, rows)) as Record<
    string,
    unknown
  >;
  await trusted.tx.insert(importRuns).values({
    orgId: batch.orgId,
    specKey: spec.key,
    specVersion: spec.version,
    fileName: batch.fileName,
    fileSha256: batch.fileSha256,
    idempotencyKey: batch.fileSha256,
    rowCount: batch.rowCount,
    warningCount: batch.warningCount,
    summary: summary as never,
    committedBy: approverId,
  });
  await settle(trusted, batchId, 'committed', {
    committedAt: new Date(),
    approvedBy: approverId,
    summary,
  });
  await trusted.audit({
    action: 'migration.commit',
    entityType: BATCH_AUDIT,
    entityId: batchId,
    metadata: { specKey: spec.key, rows: batch.rowCount, approvedBy: approverId },
  });
}

let registered = false;
export function registerMigrationApproval(): void {
  if (registered) return;
  registered = true;
  defineApprovalEntity({
    entityType: BATCH_ENTITY,
    subject: 'none',
    noSubjectReason:
      'A migration file brings in many records at once; it is not a change about one person.',
    readPermission: p['migration.checklist.read'],
    onApproved: async ({ trusted, request, session }) => {
      await commitApproved(trusted, session.actor.userId, request.entityId);
    },
    onRejected: async ({ trusted, request }) => {
      await settle(trusted, request.entityId, 'rejected');
    },
    onSentBack: async ({ trusted, request }) => {
      await settle(trusted, request.entityId, 'dry_run_clean');
    },
    onWithdrawn: async ({ trusted, request }) => {
      await settle(trusted, request.entityId, 'dry_run_clean');
    },
  });
}

export interface BatchView {
  id: string;
  step: string;
  specKey: string;
  fileName: string;
  status: BatchRow['status'];
  rowCount: number;
  warningCount: number;
  exceptionCount: number;
  exceptionsAccepted: boolean;
  issues: NonNullable<BatchRow['issues']>;
  uploadedBy: string | null;
  uploadedById: string | null;
  approvedBy: string | null;
  createdAt: string;
  committedAt: string | null;
  approvalRequestId: string | null;
  /** Whether the sealed rows are still held (false once committed or rejected). */
  rowsHeld: boolean;
}

async function namesOf(s: ScopedSession, ids: (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (wanted.length === 0) return new Map();
  const rows = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, wanted));
  return new Map(rows.map((r) => [r.id, r.name]));
}

async function viewsOf(s: ScopedSession, rows: BatchRow[]): Promise<BatchView[]> {
  const names = await namesOf(
    s,
    rows.flatMap((r) => [r.createdBy, r.approvedBy]),
  );
  return rows.map((r) => ({
    id: r.id,
    step: r.step,
    specKey: r.specKey,
    fileName: r.fileName,
    status: r.status,
    rowCount: r.rowCount,
    warningCount: r.warningCount,
    exceptionCount: (r.exceptionRows ?? []).length,
    exceptionsAccepted: r.exceptionsAcceptedAt !== null,
    issues: r.issues ?? [],
    uploadedBy: r.createdBy ? (names.get(r.createdBy) ?? null) : null,
    uploadedById: r.createdBy,
    approvedBy: r.approvedBy ? (names.get(r.approvedBy) ?? null) : null,
    createdAt: r.createdAt.toISOString(),
    committedAt: r.committedAt ? r.committedAt.toISOString() : null,
    approvalRequestId: r.approvalRequestId,
    rowsHeld: r.payloadEnc !== null,
  }));
}

export async function listBatches(s: ScopedSession): Promise<BatchView[]> {
  requireOrgWide(s, p['migration.checklist.read']);
  const rows = await s.tx
    .select()
    .from(migrationBatches)
    .where(eq(migrationBatches.orgId, s.actor.orgId))
    .orderBy(desc(migrationBatches.createdAt));
  return viewsOf(s, rows);
}

export async function getBatch(s: ScopedSession, id: string): Promise<BatchView> {
  requireOrgWide(s, p['migration.checklist.read']);
  const [view] = await viewsOf(s, [await loadBatch(s, id)]);
  return view!;
}

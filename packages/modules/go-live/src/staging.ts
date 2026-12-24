import { createHash } from 'node:crypto';
import { and, desc, eq, inArray, isNotNull, isNull, lt, sql } from '@solarhr/db/orm';
import { goLiveBatches, importRuns, orgs, users, type Database } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  defineApprovalEntity,
  getFieldCipher,
  ScopedSession as Session,
  systemActor,
  withScope,
  hasPermission,
  loadActor,
  resubmitRequest,
  submitForApproval,
  grantsFor,
  type Actor,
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
  ABANDONED_AFTER_DAYS,
  BATCH_ENTITY,
  PAY_ENTITY,
  PAYLOAD_PURPOSE,
  PAY_TOTAL_PURPOSE,
  STEPS,
  type StepKey,
} from './constants';
import { stepStates } from './checklist';
import { goLivePermissions as p, requireOrgWide } from './permissions';
import { decodeRows, encodeRows, monthlyPaise } from './pure';

/*
 * The staging of a migration file (WP-64). A user uploads a file for one step: the kit reads it and
 * runs its dry run. A clean file is held as sealed parsed rows (the file itself is never stored); the
 * uploader sends it for approval; a second person approves, and only then do the rows go in, in the
 * approver's transaction, all or nothing. The same file in the same step is one batch: a rerun
 * changes nothing. When a batch is committed or rejected its sealed rows are blanked.
 */

export type BatchRow = typeof goLiveBatches.$inferSelect;

const MAX_ISSUES = 200;
/** A reason of 5 to 300 characters, as a reveal asks for. */
function cleanReason(reason: string): string {
  const trimmed = reason.trim();
  if (trimmed.length < 5 || trimmed.length > 300) {
    throw new ValidationError('errors.goLive.reasonNeeded');
  }
  return trimmed;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export function stepOfSpec(specKey: string): StepKey {
  const step = STEPS.find(
    (candidate) => candidate.specKey === specKey && candidate.mode === 'staged',
  );
  if (!step) throw new ValidationError('errors.goLive.unknownStep');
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
    throw new NotFoundError('errors.goLive.unknownStep');
  }
}

/** The step before this one must be committed: people must exist before their balances, pay and identifiers. */
async function assertPreviousCommitted(s: ScopedSession, step: StepKey): Promise<void> {
  const index = STEPS.findIndex((x) => x.key === step);
  const previous = STEPS[index - 1];
  if (!previous) return;
  const states = await stepStates(s);
  if (states.get(previous.key)?.state !== 'committed') {
    throw new ConflictError('errors.goLive.previousStep');
  }
}

export async function uploadBatch(
  s: ScopedSession,
  input: { specKey: string; fileName: string; bytes: Uint8Array },
  options: { now?: Date } = {},
): Promise<UploadResult> {
  requireOrgWide(s, p['go_live.batch.upload']);
  const spec = specFor(input.specKey);
  if (!hasPermission(s.actor, spec.permissions.import)) throw new AccessDeniedError();
  const step = stepOfSpec(input.specKey);
  await assertPreviousCommitted(s, step);
  const sha = createHash('sha256').update(input.bytes).digest('hex');
  const [same] = await s.tx
    .select()
    .from(goLiveBatches)
    .where(
      and(
        eq(goLiveBatches.orgId, s.actor.orgId),
        eq(goLiveBatches.specKey, spec.key),
        eq(goLiveBatches.fileSha256, sha),
        inArray(goLiveBatches.status, ['dry_run_clean', 'awaiting_approval', 'committed']),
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
    .insert(goLiveBatches)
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
    .returning({ id: goLiveBatches.id });
  await s.audit({
    action: 'go_live.upload',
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
    .from(goLiveBatches)
    .where(and(eq(goLiveBatches.orgId, s.actor.orgId), eq(goLiveBatches.id, id)));
  const [row] = lock ? await query.for('update') : await query;
  if (!row) throw new NotFoundError();
  return row;
}

/** Sends a clean batch for a second person's approval. Pay outside its band is decided there, row by row, by the approver. */
export async function submitBatch(
  s: ScopedSession,
  id: string,
): Promise<{ approvalRequestId: string }> {
  requireOrgWide(s, p['go_live.batch.upload']);
  const batch = await loadBatch(s, id, true);
  if (batch.createdBy !== s.actor.userId) throw new AccessDeniedError();
  const spec = specFor(batch.specKey);
  if (!hasPermission(s.actor, spec.permissions.import)) throw new AccessDeniedError();
  if (batch.status !== 'dry_run_clean') throw new ConflictError('errors.goLive.notReady');
  const exceptions = batch.exceptionRows ?? [];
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
        entityType: batch.step === 'pay' ? PAY_ENTITY : BATCH_ENTITY,
        entityId: id,
        makerId: batch.createdBy ?? s.actor.userId!,
        title,
        facts,
      })
    ).id;
  }
  await s.tx
    .update(goLiveBatches)
    .set({
      status: 'awaiting_approval',
      // What an approver decided before a send-back is theirs alone and is not carried into the next round.
      exceptionDecisions: null,
      approvalRequestId: requestId,
      submittedAt: new Date(),
      updatedBy: s.actor.userId,
    })
    .where(eq(goLiveBatches.id, id));
  await s.audit({
    action: 'go_live.submit',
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
    where org_id = ${orgId}::uuid and entity_type in (${BATCH_ENTITY}, ${PAY_ENTITY}) and entity_id = ${entityId}
    order by created_at desc limit 1`;
}

/** Drops a batch that is not yet sent (a better file is coming). Its sealed rows are blanked. */
export async function discardBatch(s: ScopedSession, id: string): Promise<void> {
  requireOrgWide(s, p['go_live.batch.upload']);
  const batch = await loadBatch(s, id, true);
  if (batch.createdBy !== s.actor.userId) throw new AccessDeniedError();
  if (batch.status !== 'dry_run_clean' && batch.status !== 'dry_run_errors') {
    throw new ConflictError('errors.goLive.notReady');
  }
  await settle(s, id, 'rejected');
  await s.audit({ action: 'go_live.discard', entityType: BATCH_AUDIT, entityId: id });
}

async function settle(
  s: ScopedSession,
  id: string,
  status: BatchRow['status'],
  extra: Partial<typeof goLiveBatches.$inferInsert> = {},
) {
  const purge = status === 'committed' || status === 'rejected';
  await s.tx
    .update(goLiveBatches)
    .set({
      status,
      ...(purge ? { payloadEnc: null, payloadPurgedAt: new Date() } : {}),
      ...extra,
    })
    .where(eq(goLiveBatches.id, id));
}

/** Runs inside the approver's decision: the rows go in all together, or the decision rolls back. */
const REVEAL = 'sensitive.salary.reveal';

async function commitApproved(
  trusted: ScopedSession,
  approver: Actor,
  batchId: string,
): Promise<void> {
  const approverId = approver.userId;
  const batch = await loadBatch(trusted, batchId, true);
  if (batch.status !== 'awaiting_approval' || !batch.payloadEnc) {
    throw new ConflictError('errors.goLive.notAwaiting');
  }
  if (batch.step === 'pay') {
    // Pay is approved by someone who may see pay in clear (the reveal permission, which is not the
    // administrator's by default), after opening the rows with a reason.
    if (!holdsOrgWide(approver, REVEAL)) throw new AccessDeniedError();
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
  if (already) throw new ConflictError('errors.goLive.alreadyImported');
  // The rows go in as the person who uploaded the file (so what they create names them as its maker
  // and a second person has approved it here), inside the approver's transaction.
  const uploader = batch.createdBy
    ? await loadActor(trusted.tx, { orgId: batch.orgId, userId: batch.createdBy })
    : trusted.actor;
  const writer = new Session(trusted.tx, uploader, getFieldCipher());
  // The checks of the upload are made again now: what was clean then may not be (pay set up since,
  // a balance posted, a structure changed), and every pay outside its band, as it stands today, has to
  // have been accepted by THIS approver: a decision of someone else, or from an earlier round, does not count.
  const issues = (await spec.fileRules?.(rows, { s: writer, now: new Date() })) ?? [];
  if (issues.some((issue) => issue.severity === 'error')) {
    throw new ConflictError('errors.goLive.stale');
  }
  if (batch.step === 'pay') {
    const outside = issues.filter((i) => i.code === OUTSIDE_BAND_CODE).map((i) => i.row);
    const unaccepted = [...new Set([...outside, ...(batch.exceptionRows ?? [])])].filter(
      (row) => batch.exceptionDecisions?.[String(row)]?.by !== approverId,
    );
    if (unaccepted.length > 0) throw new ConflictError('errors.goLive.exceptionsOpen');
  }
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
    action: 'go_live.commit',
    entityType: BATCH_AUDIT,
    entityId: batchId,
    metadata: { specKey: spec.key, rows: batch.rowCount, approvedBy: approverId },
  });
}

/** True when the actor holds the permission across the whole organisation. */
function holdsOrgWide(actor: Actor, permission: string): boolean {
  return grantsFor(actor, permission).some((grant) => grant.scopeType === 'all');
}

let registered = false;
export function registerGoLiveApproval(): void {
  if (registered) return;
  registered = true;
  // Both kinds act the same way; they differ in their route (pay goes to payroll) and in who may approve.
  const hooks: Pick<
    Parameters<typeof defineApprovalEntity>[0],
    'onApproved' | 'onRejected' | 'onSentBack' | 'onWithdrawn'
  > = {
    onApproved: async ({ trusted, request, session }) => {
      await commitApproved(trusted, session.actor, request.entityId);
    },
    onRejected: async ({ trusted, request }) => {
      await settle(trusted, request.entityId, 'rejected');
    },
    onSentBack: async ({ trusted, request }) => {
      await settle(trusted, request.entityId, 'dry_run_clean', { exceptionDecisions: null });
    },
    onWithdrawn: async ({ trusted, request }) => {
      await settle(trusted, request.entityId, 'dry_run_clean', { exceptionDecisions: null });
    },
  };
  defineApprovalEntity({
    entityType: BATCH_ENTITY,
    subject: 'none',
    noSubjectReason:
      'A go-live file brings in many records at once; it is not a change about one person.',
    readPermission: p['go_live.checklist.read'],
    ...hooks,
  });
  defineApprovalEntity({
    entityType: PAY_ENTITY,
    subject: 'none',
    noSubjectReason:
      'A go-live file brings in many records at once; it is not a change about one person.',
    readPermission: p['go_live.checklist.read'],
    ...hooks,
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
  /** Worksheet rows outside the band, each with whether the approver has accepted it. */
  exceptions: { row: number; accepted: boolean }[];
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
    exceptions: (r.exceptionRows ?? []).map((row) => ({
      row,
      accepted: Boolean(r.exceptionDecisions?.[String(row)]),
    })),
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
  requireOrgWide(s, p['go_live.checklist.read']);
  const rows = await s.tx
    .select()
    .from(goLiveBatches)
    .where(eq(goLiveBatches.orgId, s.actor.orgId))
    .orderBy(desc(goLiveBatches.createdAt));
  return viewsOf(s, rows);
}

export async function getBatch(s: ScopedSession, id: string): Promise<BatchView> {
  requireOrgWide(s, p['go_live.checklist.read']);
  const [view] = await viewsOf(s, [await loadBatch(s, id)]);
  return view!;
}

/**
 * The approver accepts or leaves open one pay that lies outside its grade's band. Only someone who may
 * see pay organisation-wide, who is not the one who uploaded the file, and only while the batch waits.
 * A batch with an open exception cannot be approved: it is sent back instead.
 */
export async function decideException(
  s: ScopedSession,
  batchId: string,
  row: number,
  accept: boolean,
  reason: string,
): Promise<void> {
  requireOrgWide(s, p['go_live.checklist.read']);
  if (!holdsOrgWide(s.actor, REVEAL)) throw new AccessDeniedError();
  const why = cleanReason(reason);
  const batch = await loadBatch(s, batchId, true);
  if (batch.createdBy === s.actor.userId) throw new AccessDeniedError();
  if (batch.status !== 'awaiting_approval') throw new ConflictError('errors.goLive.notAwaiting');
  if (!(batch.exceptionRows ?? []).includes(row)) throw new NotFoundError();
  const decisions = { ...(batch.exceptionDecisions ?? {}) };
  if (accept) decisions[String(row)] = { by: s.actor.userId!, at: new Date().toISOString() };
  else delete decisions[String(row)];
  await s.tx
    .update(goLiveBatches)
    .set({ exceptionDecisions: decisions })
    .where(eq(goLiveBatches.id, batchId));
  await s.audit({
    action: accept ? 'go_live.exception.accept' : 'go_live.exception.reopen',
    entityType: BATCH_AUDIT,
    entityId: batchId,
    metadata: { row, reason: why, amountsShown: true },
  });
}

export interface ReviewRow {
  row: number;
  person: string;
  /** Leave type code (leave) or the reason (pay). */
  what: string;
  date: string;
  /** Thousandths of a day (leave) or paise as text (pay): only for someone who may see it. */
  amount: string;
  outsideBand: boolean;
  accepted: boolean;
}

/**
 * The rows of a waiting batch, for the person who has to decide on them. Pay amounts come only to
 * someone who holds the pay permission organisation-wide, and each opening is audited (no amount in
 * the entry). Leave days need only the checklist permission.
 */
export async function reviewRows(
  s: ScopedSession,
  batchId: string,
  reason = '',
): Promise<ReviewRow[]> {
  requireOrgWide(s, p['go_live.checklist.read']);
  const batch = await loadBatch(s, batchId);
  if (batch.status !== 'awaiting_approval' && batch.status !== 'dry_run_clean') {
    throw new ConflictError('errors.goLive.notAwaiting');
  }
  if (!batch.payloadEnc) throw new ConflictError('errors.goLive.notAwaiting');
  const isPay = batch.step === 'pay';
  // Pay in clear is a reveal: the reveal permission, a reason, and an audit entry that says amounts were shown.
  if (isPay && !holdsOrgWide(s.actor, REVEAL)) throw new AccessDeniedError();
  const why = isPay ? cleanReason(reason) : null;
  const rows = decodeRows(
    await getFieldCipher().decrypt(batch.payloadEnc, {
      orgId: batch.orgId,
      purpose: PAYLOAD_PURPOSE,
    }),
  );
  const ids = [
    ...new Set(
      rows
        .map((r) => r.refs['employeeCode'] ?? r.refs['workEmail'])
        .filter((x): x is string => !!x),
    ),
  ];
  const names = new Map<string, string>();
  if (ids.length > 0) {
    const found = await s.tx.execute<{ key: string; name: string }>(
      isPay
        ? sql`select e.id::text as key, p.full_name as name from employments e join people p on p.id = e.person_id where e.id in (${sql.join(
            ids.map((i) => sql`${i}::uuid`),
            sql`, `,
          )})`
        : sql`select p.id::text as key, p.full_name as name from people p where p.id in (${sql.join(
            ids.map((i) => sql`${i}::uuid`),
            sql`, `,
          )})`,
    );
    for (const r of found.rows) names.set(r.key, r.name);
  }
  await s.audit({
    action: isPay ? 'go_live.rows.reveal' : 'go_live.rows.view',
    entityType: BATCH_AUDIT,
    entityId: batchId,
    metadata: { rows: rows.length, ...(isPay ? { amountsShown: true, reason: why } : {}) },
  });
  const outside = new Set(batch.exceptionRows ?? []);
  return rows.map((r) => {
    const who = r.refs['employeeCode'] ?? r.refs['workEmail'];
    return {
      row: r.rowNumber,
      person: who ? (names.get(who) ?? '') : '',
      what: isPay ? text(r.values['reason']) || 'other' : text(r.values['leaveType']).toUpperCase(),
      date: text(isPay ? r.values['effectiveFrom'] : r.values['asOf']),
      amount: isPay
        ? String(r.values['annualPay'] ?? '')
        : String(Math.round(Number(r.values['days']) * 1000)),
      outsideBand: outside.has(r.rowNumber),
      accepted: Boolean(batch.exceptionDecisions?.[String(r.rowNumber)]),
    };
  });
}

/**
 * Blanks the sealed rows of a batch that was uploaded and never sent, once it is older than `days`,
 * and marks it dropped. The totals read from the file at upload stay. Returns how many were swept.
 */
export async function sweepAbandonedBatches(
  db: Database,
  options: { now: Date; days?: number },
): Promise<number> {
  const limit = new Date(
    options.now.getTime() - (options.days ?? ABANDONED_AFTER_DAYS) * 86_400_000,
  );
  let swept = 0;
  for (const org of await db.select({ id: orgs.id }).from(orgs)) {
    swept += await withScope(db, systemActor(org.id), async (s) => {
      const old = await s.tx
        .select({ id: goLiveBatches.id })
        .from(goLiveBatches)
        .where(
          and(
            eq(goLiveBatches.orgId, org.id),
            inArray(goLiveBatches.status, ['dry_run_clean', 'dry_run_errors']),
            lt(goLiveBatches.createdAt, limit),
            isNotNull(goLiveBatches.payloadEnc),
            // A file that was ever sent belongs to its approval (sent back, it waits for its uploader); only a never-sent file is abandoned.
            isNull(goLiveBatches.approvalRequestId),
          ),
        );
      for (const batch of old) {
        await settle(s, batch.id, 'rejected');
        await s.audit({ action: 'go_live.sweep', entityType: BATCH_AUDIT, entityId: batch.id });
      }
      return old.length;
    });
  }
  return swept;
}

/**
 * "We have no opening balances": the company starts its leave from nothing. It is declared as a file
 * with no rows, held and approved like any other, so that it takes a second person; once it is
 * committed the leave step is complete and nightly accrual may run. Declared once.
 */
export async function declareNoOpeningBalances(s: ScopedSession): Promise<UploadResult> {
  requireOrgWide(s, p['go_live.batch.upload']);
  const spec = specFor('leave.opening');
  if (!hasPermission(s.actor, spec.permissions.import)) throw new AccessDeniedError();
  await assertPreviousCommitted(s, 'leave');
  const sha = createHash('sha256')
    .update(`go-live:no-opening-balances:${s.actor.orgId}`)
    .digest('hex');
  const [same] = await s.tx
    .select()
    .from(goLiveBatches)
    .where(
      and(
        eq(goLiveBatches.orgId, s.actor.orgId),
        eq(goLiveBatches.specKey, spec.key),
        eq(goLiveBatches.fileSha256, sha),
        inArray(goLiveBatches.status, ['dry_run_clean', 'awaiting_approval', 'committed']),
      ),
    );
  if (same) {
    return {
      batchId: same.id,
      status: same.status,
      alreadyUploaded: true,
      rowCount: 0,
      errors: [],
      warnings: [],
      annotated: null,
    };
  }
  const orgId = s.actor.orgId;
  const [row] = await s.tx
    .insert(goLiveBatches)
    .values({
      orgId,
      step: 'leave',
      specKey: spec.key,
      fileName: '(no opening balances)',
      fileSha256: sha,
      status: 'dry_run_clean',
      rowCount: 0,
      warningCount: 0,
      issues: [],
      sourceTotals: { rows: 0, leaveMilliByType: {} },
      exceptionRows: [],
      payloadEnc: await getFieldCipher().encrypt(encodeRows([]), {
        orgId,
        purpose: PAYLOAD_PURPOSE,
      }),
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: goLiveBatches.id });
  await s.audit({
    action: 'go_live.declare_none',
    entityType: BATCH_AUDIT,
    entityId: row!.id,
    metadata: { specKey: spec.key },
  });
  return {
    batchId: row!.id,
    status: 'dry_run_clean',
    alreadyUploaded: false,
    rowCount: 0,
    errors: [],
    warnings: [],
    annotated: null,
  };
}

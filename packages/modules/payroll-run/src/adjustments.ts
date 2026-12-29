import { and, asc, desc, eq, inArray, ne } from '@solarhr/db/orm';
import {
  approvalRequests,
  payrollAdjustmentTypes,
  payrollAdjustments,
  payrollRunPeople,
  payrollRuns,
} from '@solarhr/db';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  defineApprovalEntity,
  submitForApproval,
  withdrawRequest,
  type ScopedSession,
} from '@solarhr/core';
import { fromJson, type EmployeeResult } from '@solarhr/payroll';
import { ADJUSTMENT_ENTITY, AUDIT, SALARY_DAYS_WORKED, SEAL } from './constants';
import { can, namesOf, require_, seal, trustedSession, unseal, userNames } from './context';
import { payrollRunPermissions as p } from './permissions';
import { milliToText, textToMilli } from './pure/days';
import { adjustmentTypesResource, runsResource } from './resources';

/*
 * One-off earnings and deductions for a person in a run: the type comes from a catalogue held as
 * data, the amount is sealed, a reason is required, and a second person approves through the
 * approval engine before it counts. The maker cannot approve (the engine refuses). Only a draft run
 * takes new ones; the run cannot leave draft while one is pending.
 */

export type AdjustmentTypeRow = typeof payrollAdjustmentTypes.$inferSelect;
export type AdjustmentRow = typeof payrollAdjustments.$inferSelect;

export interface AdjustmentTypeInput {
  key: string;
  label: string;
  kind: 'earning' | 'deduction' | 'recovery';
  category?: string | null | undefined;
  taxable?: boolean | undefined;
  recoveryType?: string | null | undefined;
  cooperative?: boolean | undefined;
  active?: boolean | undefined;
}

const KEY = /^[a-z][a-z0-9_]{1,39}$/;

/** The catalogue of one-off payments and deductions. Needs `payroll.adjustment.read`. */
export async function listAdjustmentTypes(s: ScopedSession): Promise<AdjustmentTypeRow[]> {
  require_(s, p['payroll.adjustment.read']);
  return s.list(adjustmentTypesResource, { orderBy: [asc(payrollAdjustmentTypes.label)] });
}

/** Adds or changes a catalogue entry (its key never changes). Needs `payroll.catalogue.manage`. */
export async function saveAdjustmentType(
  s: ScopedSession,
  input: AdjustmentTypeInput,
): Promise<AdjustmentTypeRow> {
  require_(s, p['payroll.catalogue.manage']);
  const key = input.key.trim();
  const label = input.label.trim();
  if (!KEY.test(key)) throw new ValidationError('errors.payrollRun.badTypeKey');
  if (label.length < 2 || label.length > 80)
    throw new ValidationError('errors.payrollRun.badTypeLabel');
  if (input.kind === 'earning' && !input.category)
    throw new ValidationError('errors.payrollRun.typeNeedsCategory');
  if (input.kind !== 'earning' && !input.recoveryType)
    throw new ValidationError('errors.payrollRun.typeNeedsRecovery');
  const [existing] = await s.tx
    .select()
    .from(payrollAdjustmentTypes)
    .where(
      and(eq(payrollAdjustmentTypes.orgId, s.actor.orgId), eq(payrollAdjustmentTypes.key, key)),
    );
  const values = {
    label,
    kind: input.kind,
    category: input.kind === 'earning' ? (input.category ?? null) : null,
    taxable: input.taxable ?? true,
    recoveryType: input.kind === 'earning' ? null : (input.recoveryType ?? null),
    cooperative: input.cooperative ?? false,
    active: input.active ?? true,
  };
  if (existing) {
    if (existing.kind !== input.kind) throw new ConflictError('errors.payrollRun.typeKindFixed');
    return s.update(adjustmentTypesResource, existing.id, values);
  }
  return s.create(adjustmentTypesResource, { key, ...values });
}

/** A positive whole number of paise given as text or bigint (the transport carries text). */
export function parseAmount(value: string | bigint): bigint {
  const text = typeof value === 'bigint' ? value.toString() : value.trim();
  if (!/^\d{1,14}$/.test(text)) throw new ValidationError('errors.payrollRun.badAmount');
  const paise = BigInt(text);
  if (paise <= 0n) throw new ValidationError('errors.payrollRun.badAmount');
  return paise;
}

async function visibleDraftRun(s: ScopedSession, runId: string) {
  const run = await s.get(runsResource, runId);
  if (run.status !== 'draft') throw new ConflictError('errors.payrollRun.notDraft');
  if (run.computeState === 'running' || run.computeState === 'queued')
    throw new ConflictError('errors.payrollRun.computing');
  return run;
}

/**
 * Proposes a one-off for a person in a draft run. Pending until another person approves it. Needs
 * `payroll.adjustment.request`; the amount is sealed and appears in no title, log or notification.
 */
export async function requestAdjustment(
  s: ScopedSession,
  input: {
    runId: string;
    personId: string;
    typeId: string;
    amount: string | bigint;
    reason: string;
  },
): Promise<AdjustmentRow> {
  require_(s, p['payroll.adjustment.request']);
  const run = await visibleDraftRun(s, input.runId);
  const amount = parseAmount(input.amount);
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 300)
    throw new ValidationError('errors.payrollRun.reasonRequired');
  const [type] = await s.tx
    .select()
    .from(payrollAdjustmentTypes)
    .where(
      and(
        eq(payrollAdjustmentTypes.orgId, s.actor.orgId),
        eq(payrollAdjustmentTypes.id, input.typeId),
        eq(payrollAdjustmentTypes.active, true),
      ),
    );
  if (!type) throw new NotFoundError();
  const [row] = await s.tx
    .select()
    .from(payrollRunPeople)
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        eq(payrollRunPeople.runId, run.id),
        eq(payrollRunPeople.personId, input.personId),
      ),
    );
  if (!row) throw new NotFoundError();
  if (row.mode === 'release') throw new ConflictError('errors.payrollRun.releaseTakesNoAdjustment');
  const sealed = await seal(s, SEAL.adjustment, amount.toString());
  const [created] = await s.tx
    .insert(payrollAdjustments)
    .values({
      orgId: s.actor.orgId,
      runId: run.id,
      personId: input.personId,
      typeId: type.id,
      amountEnc: sealed,
      reason,
      status: 'pending',
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  const name = (await namesOf(s, [input.personId])).get(input.personId) ?? '';
  await s.audit({
    action: 'payroll.adjustment.requested',
    entityType: AUDIT.adjustment,
    entityId: created!.id,
    after: { runId: run.id, personId: input.personId, typeId: type.id },
  });
  await submitForApproval(s, {
    entityType: ADJUSTMENT_ENTITY,
    entityId: created!.id,
    makerId: s.actor.userId!,
    title: `${type.label} for ${name}`.slice(0, 200),
    facts: { legalEntityId: run.legalEntityId, subjectId: input.personId },
  });
  return created!;
}

/** Withdraws a pending adjustment (the maker, or anyone who may prepare the run). */
export async function withdrawAdjustment(s: ScopedSession, adjustmentId: string): Promise<void> {
  require_(s, p['payroll.adjustment.request']);
  const [row] = await s.tx
    .select()
    .from(payrollAdjustments)
    .where(
      and(eq(payrollAdjustments.orgId, s.actor.orgId), eq(payrollAdjustments.id, adjustmentId)),
    );
  if (!row) throw new NotFoundError();
  await s.get(runsResource, row.runId);
  if (row.status !== 'pending') throw new ConflictError('errors.payrollRun.notPending');
  const [request] = await s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, ADJUSTMENT_ENTITY),
        eq(approvalRequests.entityId, row.id),
        inArray(approvalRequests.status, ['pending', 'sent_back']),
      ),
    );
  if (request) await withdrawRequest(s, request.id, { comment: null });
  else {
    await trustedSession(s)
      .tx.update(payrollAdjustments)
      .set({ status: 'withdrawn', decidedAt: new Date() })
      .where(eq(payrollAdjustments.id, row.id));
  }
}

export interface AdjustmentView {
  id: string;
  runId: string;
  personId: string;
  personName: string;
  typeId: string;
  typeKey: string;
  typeLabel: string;
  kind: 'earning' | 'deduction' | 'recovery';
  status: AdjustmentRow['status'];
  reason: string;
  /** Paise as text; null unless the reader holds `payroll.result.read`. */
  amount: string | null;
  /**
   * For salary for days worked: the days a locked run already paid the person for this month. Null
   * for any other kind, where no run did, and for a reader without `payroll.result.read`.
   */
  paidDays: string | null;
  requestedBy: string;
  requestedAt: string;
  approvalId: string | null;
}

/**
 * The days locked runs of the run's month and company already paid people their salary for, so that
 * a one-off for days worked is entered, and approved, as what is due less what was paid. Read from
 * the sealed results: empty for a reader without `payroll.result.read`.
 */
async function daysAlreadyPaid(
  s: ScopedSession,
  run: { legalEntityId: string; periodFrom: string },
  personIds: readonly string[],
): Promise<Map<string, string>> {
  if (personIds.length === 0 || !can(s, p['payroll.result.read'])) return new Map();
  const rows = await s.tx
    .select({ personId: payrollRunPeople.personId, resultEnc: payrollRunPeople.resultEnc })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        inArray(payrollRunPeople.personId, [...new Set(personIds)]),
        eq(payrollRunPeople.mode, 'full'),
        ne(payrollRunPeople.state, 'excluded'),
        inArray(payrollRuns.status, ['locked', 'paid']),
        eq(payrollRuns.legalEntityId, run.legalEntityId),
        eq(payrollRuns.periodFrom, run.periodFrom),
      ),
    );
  const milli = new Map<string, number>();
  for (const row of rows) {
    if (!row.resultEnc) continue;
    const result = fromJson<EmployeeResult>(await unseal(s, SEAL.result, row.resultEnc));
    if (result.status !== 'ok' || !result.facts.time) continue;
    milli.set(
      row.personId,
      (milli.get(row.personId) ?? 0) + textToMilli(result.facts.time.payableDays),
    );
  }
  return new Map([...milli].map(([id, days]) => [id, milliToText(days)]));
}

/** `daysAlreadyPaid` for one person, beside the entry form. Needs `payroll.adjustment.request`. */
export async function paidDaysFor(
  s: ScopedSession,
  input: { runId: string; personId: string },
): Promise<string | null> {
  require_(s, p['payroll.adjustment.request']);
  const run = await s.get(runsResource, input.runId);
  return (await daysAlreadyPaid(s, run, [input.personId])).get(input.personId) ?? null;
}

/** The adjustments of a run. Amounts need `payroll.result.read` too. Needs `payroll.adjustment.read`. */
export async function listAdjustments(
  s: ScopedSession,
  input: { runId: string },
): Promise<AdjustmentView[]> {
  require_(s, p['payroll.adjustment.read']);
  const run = await s.get(runsResource, input.runId);
  const rows = await s.tx
    .select({ a: payrollAdjustments, t: payrollAdjustmentTypes })
    .from(payrollAdjustments)
    .innerJoin(payrollAdjustmentTypes, eq(payrollAdjustmentTypes.id, payrollAdjustments.typeId))
    .where(
      and(eq(payrollAdjustments.orgId, s.actor.orgId), eq(payrollAdjustments.runId, input.runId)),
    )
    .orderBy(desc(payrollAdjustments.createdAt));
  const names = await namesOf(
    s,
    rows.map((r) => r.a.personId),
  );
  const makers = await userNames(
    s,
    rows.map((r) => r.a.createdBy),
  );
  const approvals = rows.length
    ? await s.tx
        .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.orgId, s.actor.orgId),
            eq(approvalRequests.entityType, ADJUSTMENT_ENTITY),
            inArray(
              approvalRequests.entityId,
              rows.map((r) => r.a.id),
            ),
          ),
        )
        .orderBy(asc(approvalRequests.createdAt))
    : [];
  const approvalOf = new Map(approvals.map((a) => [a.entityId, a.id]));
  const amounts = can(s, p['payroll.result.read']);
  const forDays = (key: string) => key === SALARY_DAYS_WORKED.key;
  const paidDays = await daysAlreadyPaid(
    s,
    run,
    rows.filter((r) => forDays(r.t.key)).map((r) => r.a.personId),
  );
  const out: AdjustmentView[] = [];
  for (const { a, t } of rows) {
    out.push({
      id: a.id,
      runId: a.runId,
      personId: a.personId,
      personName: names.get(a.personId) ?? '',
      typeId: t.id,
      typeKey: t.key,
      typeLabel: t.label,
      kind: t.kind as AdjustmentView['kind'],
      status: a.status as AdjustmentRow['status'],
      reason: a.reason,
      amount: amounts ? await unseal(s, SEAL.adjustment, a.amountEnc) : null,
      paidDays: forDays(t.key) ? (paidDays.get(a.personId) ?? null) : null,
      requestedBy: makers.get(a.createdBy ?? '') ?? '',
      requestedAt: a.createdAt.toISOString(),
      approvalId: approvalOf.get(a.id) ?? null,
    });
  }
  return out;
}

/** The approved adjustments of a run with their amounts, for the compute step (decrypts: callers check permission). */
export async function approvedAdjustments(s: ScopedSession, runId: string) {
  const rows = await s.tx
    .select({ a: payrollAdjustments, t: payrollAdjustmentTypes })
    .from(payrollAdjustments)
    .innerJoin(payrollAdjustmentTypes, eq(payrollAdjustmentTypes.id, payrollAdjustments.typeId))
    .where(
      and(
        eq(payrollAdjustments.orgId, s.actor.orgId),
        eq(payrollAdjustments.runId, runId),
        eq(payrollAdjustments.status, 'approved'),
      ),
    )
    .orderBy(asc(payrollAdjustments.createdAt), asc(payrollAdjustments.id));
  const out: {
    id: string;
    personId: string;
    type: AdjustmentTypeRow;
    amount: bigint;
    reason: string;
  }[] = [];
  for (const { a, t } of rows)
    out.push({
      id: a.id,
      personId: a.personId,
      type: t,
      amount: BigInt(await unseal(s, SEAL.adjustment, a.amountEnc)),
      reason: a.reason,
    });
  return out;
}

let registered = false;

/** Declares the approval entity of adjustments (idempotent). */
export function registerAdjustmentApproval(): void {
  if (registered) return;
  registered = true;
  const decide =
    (status: 'approved' | 'rejected' | 'withdrawn') =>
    async ({ trusted, request }: { trusted: ScopedSession; request: { entityId: string } }) => {
      const [row] = await trusted.tx
        .update(payrollAdjustments)
        .set({ status, decidedAt: new Date() })
        .where(
          and(
            eq(payrollAdjustments.orgId, trusted.actor.orgId),
            eq(payrollAdjustments.id, request.entityId),
          ),
        )
        .returning();
      if (!row) throw new NotFoundError();
      await trusted.audit({
        action: `payroll.adjustment.${status}`,
        entityType: AUDIT.adjustment,
        entityId: row.id,
        after: { runId: row.runId, status },
      });
    };
  defineApprovalEntity({
    entityType: ADJUSTMENT_ENTITY,
    subject: 'person',
    readPermission: p['payroll.adjustment.read'],
    onApproved: decide('approved'),
    onRejected: decide('rejected'),
    onSentBack: decide('rejected'),
    onWithdrawn: decide('withdrawn'),
  });
}

export { payrollRuns };

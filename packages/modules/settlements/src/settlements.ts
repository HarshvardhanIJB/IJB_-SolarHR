import {
  adjustmentsFor,
  closeOwedByHand,
  handClosedMonths,
  owedAmount,
  owedToSettle,
  recordOvertimeOwed,
  type OwedToSettle,
} from './overtime-owed';
import { and, asc, desc, eq, gt, gte, inArray, lte, ne, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  employmentDetails,
  employments,
  payrollPayGroups,
  payrollRunPeople,
  payrollRuns,
  people,
  settlementEvents,
  settlementRecoveries,
  settlements,
  type SettlementRow,
  attendanceDutyRequests,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  approveRequest,
  rejectRequest,
  resubmitRequest,
  submitForApproval,
  getFieldCipher,
  ScopedSession,
} from '@solarhr/core';
import { employmentFactsList, gradePolicyFor } from '@solarhr/module-compensation';
import { endEmployment, reopenEmployment } from '@solarhr/module-org';
import {
  monthCanBeRun,
  ISSUE_WORDS,
  owedAfterAbsence,
  type OwedState,
} from '@solarhr/module-payroll-run';
import {
  SEPARATION_REASONS,
  computeSettlement,
  type SettlementInput,
  type SettlementResult,
  type SeparationReason,
} from '@solarhr/payroll';
import { RECOVERY_ENTITY } from '@solarhr/module-assets';
import { assertRulesVerified } from '@solarhr/module-rules';
import { isBusinessDate, RulesError } from '@solarhr/rules';
import { refuseBlocked, settlementBlocks, type SettlementBlock } from './gates';
import { lateAssetRecoveries } from './late';
import { recoveryAccount } from './receipts';
import { now as clockNow } from './clock';
import {
  APPROVE_ENTITY,
  AUDIT,
  RECOVERY_TYPES,
  SEAL,
  VERIFY_ENTITY,
  recoverySeal,
} from './constants';
import { randomUUID } from 'node:crypto';
import {
  can,
  delegated,
  keyedHash,
  orgToday,
  personNames,
  require_,
  sealJson,
  sealText,
  trustedSession,
  unsealJson,
  unsealText,
  userNames,
} from './context';
import {
  absenceExitOf,
  deadlineOf,
  gatherFacts,
  hasAssetClearance,
  type AssetRecoveryRef,
  attendedNotice,
} from './facts';
import { releaseSettlementClaims } from './claims';
import { employedOn } from './employed';
import { settlementPermissions as p } from './permissions';
import { PolicyMissingError, rulesBook } from './policy';
import {
  deadlineState,
  nextAction,
  nextRecoveryCode,
  trackerOrder,
  refuseActor,
  stageIndex,
  STALE_STOPS_APPROVAL,
  staleReasons,
  type DeadlineState,
  type SettlementFingerprint,
  type StaleReason,
} from './pure';
import { settlementsResource } from './resources';
import type { SettlementStatus } from './constants';

/*
 * Full and final settlement (PAY-13). A settlement is opened for an employment that ends (by
 * offboarding through `openSettlement`, or from payroll's "Start settlement" form), computed from
 * the facts the owning modules give (see facts.ts) with the pure calculator, recomputed while it is
 * a draft and marked stale when a fact changes, sent for verification and approval through the
 * approval engine (three different people, never the leaver), and paid by the payroll run of the
 * leaving month, which must reproduce the approved figures before it can lock (payroll.ts).
 * Figures are sealed; the list and the tracker carry no amount.
 */

export type { SettlementRow };

const reasonOk = (r: string): r is SeparationReason =>
  (SEPARATION_REASONS as readonly string[]).includes(r);

async function event(
  s: ScopedSession,
  row: Pick<SettlementRow, 'id' | 'personId'>,
  action: string,
  extra: {
    from?: string;
    to?: string;
    comment?: string | null;
    receivedOn?: string;
    amountEnc?: string;
  } = {},
) {
  await trustedSession(s)
    .tx.insert(settlementEvents)
    .values({
      orgId: s.actor.orgId,
      settlementId: row.id,
      personId: row.personId,
      action,
      fromStatus: extra.from ?? null,
      toStatus: extra.to ?? null,
      actorId: s.actor.userId,
      comment: extra.comment ?? null,
      receivedOn: extra.receivedOn ?? null,
      amountEnc: extra.amountEnc ?? null,
    });
}

/** Reads a settlement the caller may see (scope by entity, department and person). */
export async function loadSettlement(s: ScopedSession, id: string): Promise<SettlementRow> {
  return s.get(settlementsResource, id);
}

/**
 * A settlement within the scope of the permission being exercised (review 6): a read-everything
 * grant with a prepare grant for one department may act in that department only.
 */
export async function loadFor(
  s: ScopedSession,
  id: string,
  permission: string,
  options: { lock?: boolean } = {},
): Promise<SettlementRow> {
  require_(s, permission);
  const scope = await s.where(settlementsResource, permission);
  const q = s.tx
    .select({ id: settlements.id })
    .from(settlements)
    .where(and(scope, eq(settlements.id, id)));
  const [seen] = await q;
  if (!seen) throw new NotFoundError();
  const base = trustedSession(s)
    .tx.select()
    .from(settlements)
    .where(and(eq(settlements.orgId, s.actor.orgId), eq(settlements.id, id)));
  const [row] = options.lock ? await base.for('update') : await base;
  if (!row) throw new NotFoundError();
  return row;
}

const lockRow = (s: ScopedSession, id: string, permission: string) =>
  loadFor(s, id, permission, { lock: true });

async function update(
  s: ScopedSession,
  row: SettlementRow,
  patch: Partial<typeof settlements.$inferInsert>,
): Promise<SettlementRow> {
  const [out] = await trustedSession(s)
    .tx.update(settlements)
    .set({ ...patch, updatedBy: s.actor.userId })
    .where(eq(settlements.id, row.id))
    .returning();
  return out!;
}

function refuse(action: 'prepare' | 'verify' | 'approve', s: ScopedSession, row: SettlementRow) {
  if (!s.actor.userId) throw new AccessDeniedError();
  const key = refuseActor(action, s.actor.userId, {
    personUserId: row.personUserId,
    preparedBy: row.preparedBy,
    verifiedBy: row.verifiedBy,
  });
  if (key) throw new AccessDeniedError(key);
}

// ---------------------------------------------------------------------------------------------
// Opening

/** The end reason a settlement writes on the employment (and looks for when it takes it back). */
export const endReasonOf = (reason: string) => `Final settlement: ${reason}`;

/** A rule or policy that does not resolve (the only failure that leaves a deadline empty). */
export function isMissingRule(error: unknown): boolean {
  return error instanceof PolicyMissingError || error instanceof RulesError;
}

/** Deadlock, lock not available, serialization failure: contention that passes, not a fault. */
const CONTENTION = new Set(['40P01', '55P03', '40001']);

/**
 * Whether an error (or the database error it wraps, as the query builder does) is transient
 * contention. Such an error is never stored as a failed compute: the caller tries again (review 6).
 */
export function isContention(error: unknown): boolean {
  for (let e: unknown = error, depth = 0; e && depth < 5; depth += 1) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string' && CONTENTION.has(code)) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

export interface OpenSettlementInput {
  personId: string;
  employmentId: string;
  /** Last day of service. */
  lastWorkingDay: string;
  reason: SeparationReason;
  /** Days of notice served. */
  noticeServedDays: number;
  /** Days of notice required (default: the grade policy's notice days). */
  noticeRequiredDays?: number | undefined;
}

/**
 * Opens a settlement (the service offboarding, WP-54, calls). Records the end of the employment on
 * the last working day when it is not recorded yet, computes the deadline from the `wage_payment`
 * pack and computes the settlement. Needs `settlements.settlement.open`, within the caller's scope
 * for the person's legal entity and department.
 */
export async function openSettlement(
  s: ScopedSession,
  input: OpenSettlementInput,
  options: { now?: Date; newId?: () => string } = {},
): Promise<SettlementRow> {
  require_(s, p['settlements.settlement.open']);
  if (!isBusinessDate(input.lastWorkingDay))
    throw new ValidationError('errors.settlements.badDate');
  if (!reasonOk(input.reason)) throw new ValidationError('errors.settlements.badReason');
  const served = Math.trunc(input.noticeServedDays);
  if (!(served >= 0 && served <= 365)) throw new ValidationError('errors.settlements.badNotice');
  const facts = (
    await employmentFactsList(
      delegated(s, ['compensation.payroll_input.read']),
      input.lastWorkingDay,
      'compensation.payroll_input.read',
      sql`e.id = ${input.employmentId}::uuid`,
    )
  )[0];
  if (!facts || facts.personId !== input.personId) throw new NotFoundError();
  if (input.lastWorkingDay < facts.startDate)
    throw new ValidationError('errors.settlements.beforeJoining');
  // After a seat move the live row starts on the move date (WP-55): a last working day before it
  // is no exit (the person moved after it), and ending the row there would end it before it began.
  const [seat] = await trustedSession(s)
    .tx.select({ since: employments.startDate })
    .from(employments)
    .where(and(eq(employments.orgId, s.actor.orgId), eq(employments.id, input.employmentId)));
  if (seat && input.lastWorkingDay < seat.since)
    throw new ValidationError('errors.settlements.beforeSeatMove');
  if (facts.endDate && facts.endDate !== input.lastWorkingDay)
    throw new ConflictError('errors.settlements.employmentEndsOtherDay');
  if (!facts.legalEntityId) throw new ConflictError('errors.settlements.noLegalEntity');
  const [clash] = await trustedSession(s)
    .tx.select({ id: settlements.id })
    .from(settlements)
    .where(
      and(
        eq(settlements.orgId, s.actor.orgId),
        eq(settlements.employmentId, input.employmentId),
        ne(settlements.status, 'cancelled'),
      ),
    );
  if (clash) throw new ConflictError('errors.settlements.alreadyOpen');
  // Abandonment is only ever the end of an absence case: never typed in from here.
  const absence =
    input.reason === 'abandonment'
      ? await absenceExitOf(s, {
          employmentId: input.employmentId,
          lastWorkingDay: input.lastWorkingDay,
        })
      : null;
  const terms = absence?.terms ?? null;
  if (input.reason === 'abandonment' && !terms)
    throw new ConflictError('errors.settlements.abandonmentNeedsCase');

  const book = await rulesBook(s);
  let required = input.noticeRequiredDays;
  if (required === undefined) {
    try {
      const policy = await gradePolicyFor(
        delegated(s, ['compensation.policy.read']),
        facts.gradeCode,
        input.lastWorkingDay,
      );
      required = Number(policy.noticeDays ?? 0) || 0;
    } catch {
      required = 0;
    }
  }
  required = Math.trunc(required ?? 0);
  if (!(required >= 0 && required <= 365))
    throw new ValidationError('errors.settlements.badNotice');

  const [person] = await s.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, input.personId)));
  const [detail] = await s.tx
    .select({ type: employmentDetails.employmentType })
    .from(employmentDetails)
    .where(eq(employmentDetails.employmentId, input.employmentId));
  const [group] = await s.tx
    .select({ id: payrollPayGroups.id })
    .from(payrollPayGroups)
    .where(
      and(
        eq(payrollPayGroups.orgId, s.actor.orgId),
        eq(payrollPayGroups.legalEntityId, facts.legalEntityId),
        eq(payrollPayGroups.active, true),
      ),
    )
    .orderBy(asc(payrollPayGroups.code))
    .limit(1);
  let due: { dueOn: string; rule: string } | null = null;
  try {
    due = await deadlineOf(s, book, {
      lastWorkingDay: input.lastWorkingDay,
      // For abandonment the case says which deadline it falls under and from which day.
      reason: terms?.deadlineAs === 'resignation' ? 'resignation' : input.reason,
      legalEntityId: facts.legalEntityId,
      ...(terms?.deadlineFrom === 'approval' && absence?.decidedAt
        ? { countFrom: await orgToday(s, absence.decidedAt) }
        : {}),
    });
  } catch (error) {
    // Only a missing rule leaves the deadline empty (shown as "no deadline set"); anything else fails.
    if (!isMissingRule(error)) throw error;
  }

  const row = await s.create(settlementsResource, {
    id: await settlementIdWithFreeReference(s, options.newId),
    personId: input.personId,
    employmentId: input.employmentId,
    legalEntityId: facts.legalEntityId,
    departmentId: facts.departmentId,
    payGroupId: group?.id ?? null,
    personUserId: person?.userId ?? null,
    reason: input.reason,
    lastWorkingDay: input.lastWorkingDay,
    noticeRequiredDays: required,
    noticeServedDays: served,
    fixedTerm: detail?.type === 'fixed_term',
    dueOn: due?.dueOn ?? null,
    dueRule: due?.rule ?? null,
    status: 'draft',
    openedBy: s.actor.userId!,
  });
  if (!facts.endDate) {
    await endEmployment(delegated(s, ['org.position.manage']), input.employmentId, {
      endDate: input.lastWorkingDay,
      reason: endReasonOf(input.reason),
    });
    await update(s, row, { endedEmployment: true });
  }
  await event(s, row, 'opened', { to: 'draft' });
  await s.audit({
    action: 'settlements.settlement.opened',
    entityType: AUDIT.settlement,
    entityId: row.id,
    after: {
      reason: input.reason,
      lastWorkingDay: input.lastWorkingDay,
      dueOn: due?.dueOn ?? null,
    },
  });
  return computeRow(s, row, options);
}

/**
 * Payroll's "Start settlement" form: finds the employment the person holds on the last working day
 * and opens the settlement for it.
 */
export async function startSettlement(
  s: ScopedSession,
  input: Omit<OpenSettlementInput, 'employmentId'>,
  options: { now?: Date; newId?: () => string } = {},
): Promise<SettlementRow> {
  require_(s, p['settlements.settlement.open']);
  if (!isBusinessDate(input.lastWorkingDay))
    throw new ValidationError('errors.settlements.badDate');
  const list = await employmentFactsList(
    s,
    input.lastWorkingDay,
    p['settlements.settlement.open'],
    sql`e.person_id = ${input.personId}::uuid and ${employedOn(input.lastWorkingDay)}`,
  );
  const job = list[0];
  if (!job) throw new ConflictError('errors.settlements.noEmployment');
  return openSettlement(s, { ...input, employmentId: job.employmentId }, options);
}

/** People the caller may start a settlement for: employed on the date, no settlement open. */
export async function settlementCandidates(
  s: ScopedSession,
  input: { asOf: string },
): Promise<{ personId: string; name: string; employeeCode: string | null; title: string }[]> {
  require_(s, p['settlements.settlement.open']);
  if (!isBusinessDate(input.asOf)) throw new ValidationError('errors.settlements.badDate');
  // Under the caller's own scope for opening settlements (never the whole organisation).
  const list = await employmentFactsList(
    s,
    input.asOf,
    p['settlements.settlement.open'],
    employedOn(input.asOf),
  );
  const open = await trustedSession(s)
    .tx.select({ employmentId: settlements.employmentId })
    .from(settlements)
    .where(and(eq(settlements.orgId, s.actor.orgId), ne(settlements.status, 'cancelled')));
  const taken = new Set(open.map((o) => o.employmentId));
  return list
    .filter((f) => !taken.has(f.employmentId) && f.legalEntityId)
    .map((f) => ({
      personId: f.personId,
      name: f.personName,
      employeeCode: f.employeeCode,
      title: f.title,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------------------------
// Computing

export interface StoredInput {
  format: 'solarhr.settlement-input/1';
  input: SettlementInput | null;
  problems: string[];
  sources: {
    key: string;
    label: string;
    items: { code: string; label: string; kind: string; amount: bigint }[];
  }[];
  attendance: { periodId: string | null; closed: boolean; inSnapshot: boolean };
  /** Held payroll rows this settlement counts as payable: the payout run must release them. */
  heldRows?: { rowId: string; runId: string; periodFrom: string }[];
  /** Bonus-run rows paid by this settlement. */
  bonusRows?: string[];
  warnings?: string[];
  /** Instalments and premiums of a brought-in leaving month that were not taken. */
  leftOut?: { label: string; amount: bigint }[];
  /** Recoveries taken from the asset register (WP-54); their amounts are in `input.recoveries`. */
  assetRecoveries?: AssetRecoveryRef[];
  payDate: string;
}

async function computeRow(
  s: ScopedSession,
  row: SettlementRow,
  options: { now?: Date } = {},
): Promise<SettlementRow> {
  if (row.status !== 'draft') throw new ConflictError('errors.settlements.notDraft');
  const book = await rulesBook(s);
  let gathered;
  // In a savepoint (review 5): a database error inside the gather (the claim guard refusing, say)
  // aborts only the savepoint, so the failure is still recorded and the claims released below.
  await s.tx.execute(sql`savepoint settlement_gather`);
  try {
    gathered = await gatherFacts(s, row, book, { claim: true });
    await s.tx.execute(sql`release savepoint settlement_gather`);
  } catch (error) {
    await s.tx.execute(sql`rollback to savepoint settlement_gather`);
    // Contention passes: nothing is stored, the caller (or the user) tries again.
    if (isContention(error))
      throw Object.assign(new ConflictError('errors.settlements.tryAgain'), { cause: error });
    const code =
      error instanceof PolicyMissingError
        ? 'POLICY_MISSING'
        : error instanceof AccessDeniedError
          ? 'ACCESS_DENIED'
          : 'FACTS_FAILED';
    if (process.env.SETTLEMENTS_DEBUG) console.error(error);
    // Claims taken before the failure end here: a settlement that failed cannot pay them (F4).
    await releaseSettlementClaims(trustedSession(s), row.id, [], {
      by: s,
      why: 'settlement_compute_failed',
    });
    const updated = await update(s, row, {
      resultStatus: 'failed',
      resultEnc: null,
      inputEnc: await sealJson(s, SEAL.input, {
        format: 'solarhr.settlement-input/1',
        input: null,
        problems: [code],
        sources: [],
        attendance: { periodId: null, closed: false, inSnapshot: false },
        payDate: row.lastWorkingDay,
      } satisfies StoredInput),
      computedAt: options.now ?? clockNow(),
      computedBy: s.actor.userId,
    });
    await s.audit({
      action: 'settlements.settlement.compute_failed',
      entityType: AUDIT.settlement,
      entityId: row.id,
      after: { code },
    });
    return updated;
  }
  const result: SettlementResult | null =
    gathered.input && gathered.problems.length === 0
      ? computeSettlement(book, gathered.input)
      : null;
  const status = result ? result.status : 'blocked';
  // A result that is not ok cannot be sent, approved or paid: it gives up every claim it took (F4).
  const carries = status === 'ok';
  if (!carries)
    await releaseSettlementClaims(trustedSession(s), row.id, [], {
      by: s,
      why: 'settlement_not_ok',
    });
  const stored: StoredInput = {
    format: 'solarhr.settlement-input/1',
    input: gathered.input,
    problems: gathered.problems,
    sources: gathered.preview.sources,
    ...(gathered.preview.leftOut ? { leftOut: gathered.preview.leftOut } : {}),
    attendance: gathered.preview.attendance,
    payDate: gathered.preview.period.payDate,
    heldRows: gathered.held.map((h) => ({
      rowId: h.rowId,
      runId: h.runId,
      periodFrom: h.periodFrom,
    })),
    bonusRows: carries ? gathered.bonusRows : [],
    warnings: gathered.warnings,
    assetRecoveries: gathered.assetRecoveries,
  };
  // What these figures leave out is on record as owed for as long as they can go ahead.
  await recordOvertimeOwed(s, row, carries ? gathered.owedWork : [], gathered.preview.wages);
  const updated = await update(s, row, {
    inputEnc: await sealJson(s, SEAL.input, stored),
    resultEnc: result ? await sealJson(s, SEAL.result, result) : null,
    resultStatus: status,
    fingerprint: gathered.fingerprint as unknown as Record<string, unknown>,
    recoverable: result ? result.totals.recoverable > 0n : false,
    computedAt: options.now ?? clockNow(),
    computedBy: s.actor.userId,
    noticeExtraDays: gathered.noticeExtraDays,
    // Figures worked again: whoever approves decides again. A waiver stands while it still covers
    // what is found absent.
    ...(row.noticeExtraDecision === 'recover' ||
    (row.noticeExtraDecision === 'waive' && gathered.noticeExtraDays > 0)
      ? {
          noticeExtraDecision: null,
          noticeExtraReason: null,
          noticeExtraBy: null,
          noticeExtraAt: null,
          noticeWaivedDays: 0,
        }
      : {}),
  });
  await event(s, row, 'computed');
  await s.audit({
    action: 'settlements.settlement.computed',
    entityType: AUDIT.settlement,
    entityId: row.id,
    after: { status, problems: gathered.problems.length },
  });
  return updated;
}

/** Recomputes a draft settlement from the current facts. Needs `settlements.settlement.prepare`. */
export async function recomputeSettlement(
  s: ScopedSession,
  input: { id: string },
  options: { now?: Date } = {},
): Promise<SettlementRow> {
  require_(s, p['settlements.settlement.prepare']);
  const row = await lockRow(s, input.id, p['settlements.settlement.prepare']);
  refuse('prepare', s, row);
  return computeRow(s, row, options);
}

/**
 * HR's choice while approved extra work is not yet in the figures: wait for the month to close
 * (nothing goes on until then), or settle now, owing it after exit. The figures are worked again.
 * Needs `settlements.settlement.prepare`.
 */
export async function chooseOvertime(
  s: ScopedSession,
  input: { id: string; choice: 'close_first' | 'settle_now' },
  options: { now?: Date } = {},
): Promise<SettlementRow> {
  require_(s, p['settlements.settlement.prepare']);
  const row = await lockRow(s, input.id, p['settlements.settlement.prepare']);
  refuse('prepare', s, row);
  if (row.status !== 'draft') throw new ConflictError('errors.settlements.notDraft');
  const chosen = await update(s, row, {
    overtimeChoice: input.choice,
    overtimeChoiceBy: s.actor.userId,
    overtimeChoiceAt: options.now ?? clockNow(),
  });
  await s.audit({
    action: 'settlements.settlement.overtime_choice',
    entityType: AUDIT.settlement,
    entityId: row.id,
    before: { choice: row.overtimeChoice },
    after: { choice: input.choice },
  });
  return computeRow(s, chosen, options);
}

/**
 * Extra work asked for since an approved settlement's figures were fixed, for a day up to the last:
 * the leaving month's run would pay it and so differ from them. Said on the settlement.
 */
async function askedSinceApproval(s: ScopedSession, row: SettlementRow): Promise<boolean> {
  if (row.status !== 'approved' || !row.approvedAt) return false;
  const [asked] = await trustedSession(s)
    .tx.select({ id: attendanceDutyRequests.id })
    .from(attendanceDutyRequests)
    .where(
      and(
        eq(attendanceDutyRequests.orgId, s.actor.orgId),
        eq(attendanceDutyRequests.personId, row.personId),
        inArray(attendanceDutyRequests.status, ['pending', 'approved', 'sent_back', 'proposed']),
        gt(attendanceDutyRequests.createdAt, row.approvedAt),
        lte(attendanceDutyRequests.workDate, row.lastWorkingDay),
      ),
    )
    .limit(1);
  return Boolean(asked);
}

/**
 * Closes for good a month HR has settled by an adjustment: one owed to someone since taken on again,
 * or the difference of a month closed again after it was paid. Only once the month is closed, so
 * there is a figure to settle. Two people, as money decisions are: whoever closes it did not prepare,
 * check or approve this settlement, and is not the person. They say what paid it. Recorded on the
 * settlement's trail with the closed month's figure (the amount sealed) and on its statement.
 */
export async function settleOwedByAdjustment(
  s: ScopedSession,
  input: { id: string; owedId: string; note: string; reference: string },
  options: { now?: Date } = {},
): Promise<void> {
  const { row, item } = await owedForClosing(s, input);
  const note = input.note.trim();
  if (note.length < 3 || note.length > 200)
    throw new ValidationError('errors.settlements.reasonRequired');
  const reference = input.reference.trim();
  if (reference.length < 3 || reference.length > 100)
    throw new ValidationError('errors.settlements.adjustmentRefRequired');
  const at = options.now ?? clockNow();
  const amount = await owedAmount(s, item, at.toISOString().slice(0, 10));
  await closeOwedByHand(s, item.id, { at, reference });
  const hours = Math.round((item.minutes / 60) * 100) / 100;
  const what =
    item.kind === 'difference'
      ? 'the closed month holds beyond what was paid'
      : 'the closed month holds';
  await event(s, row, 'overtime_settled_by_adjustment', {
    comment: `Attendance month ${item.periodFrom} to ${item.periodTo}: ${what} ${hours} hours of overtime and ${item.days} day(s) of holiday work. Paid by: ${reference}. ${note}`,
    ...(amount === null
      ? {}
      : {
          amountEnc: await sealText(s, `${SEAL.overtimeSettled}:${row.id}`, amount.toString()),
        }),
  });
  await s.audit({
    action:
      item.kind === 'difference'
        ? 'settlements.overtime_owed.difference_settled'
        : 'settlements.overtime_owed.settled_by_adjustment',
    entityType: AUDIT.settlement,
    entityId: row.id,
    metadata: { personId: row.personId, periodFrom: item.periodFrom, note, reference },
  });
  // A statement already made says the money is owed: it is drawn again.
  if (row.statementState !== 'none')
    await trustedSession(s)
      .tx.update(settlements)
      .set({ statementState: 'queued', statementError: null })
      .where(eq(settlements.id, row.id));
}

/**
 * What a month to be settled by hand comes to, and the approved adjustments that may have paid it,
 * for whoever is about to close it. Audited.
 */
export async function owedFigure(
  s: ScopedSession,
  input: { id: string; owedId: string },
  options: { now?: Date } = {},
): Promise<{ amount: string | null; adjustments: { id: string; month: string; type: string }[] }> {
  const { row, item } = await owedForClosing(s, input);
  const amount = await owedAmount(s, item, (options.now ?? clockNow()).toISOString().slice(0, 10));
  await s.audit({
    action: 'settlements.overtime_owed.amount_read',
    entityType: AUDIT.settlement,
    entityId: row.id,
    metadata: { personId: row.personId, periodFrom: item.periodFrom },
  });
  return {
    amount:
      amount === null || !can(s, p['settlements.settlement.figures']) ? null : amount.toString(),
    adjustments: await adjustmentsFor(s, row.personId, item),
  };
}

/** Whether this user may close an owed month of the settlement by hand. */
const actedOnIt = (userId: string | null, row: SettlementRow) =>
  userId === row.preparedBy || userId === row.verifiedBy || userId === row.approvedBy;

async function owedForClosing(s: ScopedSession, input: { id: string; owedId: string }) {
  require_(s, p['settlements.settlement.approve']);
  const row = await lockRow(s, input.id, p['settlements.settlement.approve']);
  refuse('approve', s, row);
  if (actedOnIt(s.actor.userId, row))
    throw new AccessDeniedError('errors.settlements.closerActedBefore');
  const item = (await owedToSettle(s, row)).find((o) => o.id === input.owedId);
  if (!item) throw new ConflictError('errors.settlements.owedNotRehired');
  if (!item.closed) throw new ConflictError('errors.settlements.owedMonthOpen');
  return { row, item };
}

/**
 * Why figures that can still be approved no longer match the facts (empty when current, and once
 * approved: from then on they are what was agreed).
 *
 * The recount reads as the system does, for the page as for sending, verifying and approving, so
 * that they cannot disagree over what one of them may not read; only reason codes come out of it.
 * A recount that fails is not "stale": it is logged and refused as not checked.
 */
export async function staleOf(s: ScopedSession, row: SettlementRow): Promise<StaleReason[]> {
  if (!['draft', 'verifying', 'verified'].includes(row.status) || !row.fingerprint) return [];
  try {
    // A savepoint: a database error rolls back to here and leaves the page's transaction usable.
    return await s.tx.transaction(async (inner) => {
      const t = trustedSession(new ScopedSession(inner, s.actor, getFieldCipher()));
      const current = await gatherFacts(t, row, await rulesBook(t), { recount: true });
      return staleReasons(row.fingerprint as unknown as SettlementFingerprint, current.fingerprint);
    });
  } catch (error) {
    // A database error arrives wrapped: its SQLSTATE is on the cause. Never the message.
    const { name, code, cause } = error as {
      name?: string;
      code?: string;
      cause?: { code?: string };
    };
    console.error(
      '[settlements] figures could not be checked',
      row.id,
      name,
      code ?? cause?.code ?? '',
    );
    throw new ConflictError('errors.settlements.notChecked');
  }
}

// ---------------------------------------------------------------------------------------------
// Recoveries and hold (draft)

export async function addRecovery(
  s: ScopedSession,
  input: { id: string; label: string; amountPaise: bigint; type: string },
): Promise<SettlementRow> {
  require_(s, p['settlements.settlement.prepare']);
  const row = await lockRow(s, input.id, p['settlements.settlement.prepare']);
  refuse('prepare', s, row);
  if (row.status !== 'draft') throw new ConflictError('errors.settlements.notDraft');
  const label = input.label.trim();
  if (label.length < 2 || label.length > 80)
    throw new ValidationError('errors.settlements.badLabel');
  if (input.amountPaise <= 0n || input.amountPaise > 10_000_000_000n)
    throw new ValidationError('errors.settlements.badAmount');
  if (!(RECOVERY_TYPES as readonly string[]).includes(input.type))
    throw new ValidationError('errors.settlements.badType');
  // Once the person has an asset clearance the register is the only source of asset recoveries
  // (WP-54): an item never in the register is added to it and to the clearance instead.
  if (input.type === 'asset' && (await hasAssetClearance(s, row)))
    throw new ConflictError('errors.settlements.assetInClearance');
  const existing = await s.tx
    .select({ code: settlementRecoveries.code })
    .from(settlementRecoveries)
    .where(eq(settlementRecoveries.settlementId, row.id));
  const code = nextRecoveryCode(existing.map((e) => e.code));
  const recoveryId = randomUUID();
  const [rec] = await trustedSession(s)
    .tx.insert(settlementRecoveries)
    .values({
      id: recoveryId,
      orgId: s.actor.orgId,
      settlementId: row.id,
      personId: row.personId,
      code,
      label,
      recoveryType: input.type,
      amountEnc: await sealText(s, recoverySeal(recoveryId), input.amountPaise.toString()),
      createdBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'settlements.recovery.added',
    entityType: AUDIT.recovery,
    entityId: rec!.id,
    metadata: { settlementId: row.id, type: input.type },
  });
  return computeRow(s, row);
}

export async function removeRecovery(
  s: ScopedSession,
  input: { id: string; recoveryId: string },
): Promise<SettlementRow> {
  require_(s, p['settlements.settlement.prepare']);
  const row = await lockRow(s, input.id, p['settlements.settlement.prepare']);
  refuse('prepare', s, row);
  if (row.status !== 'draft') throw new ConflictError('errors.settlements.notDraft');
  const removed = await trustedSession(s)
    .tx.delete(settlementRecoveries)
    .where(
      and(
        eq(settlementRecoveries.settlementId, row.id),
        eq(settlementRecoveries.id, input.recoveryId),
      ),
    )
    .returning({ id: settlementRecoveries.id });
  if (removed.length === 0) throw new NotFoundError();
  await s.audit({
    action: 'settlements.recovery.removed',
    entityType: AUDIT.recovery,
    entityId: input.recoveryId,
    metadata: { settlementId: row.id },
  });
  return computeRow(s, row);
}

/** Holds the payment (clearance pending, a dispute) or lets it go. Not once paid. */
export async function setHold(
  s: ScopedSession,
  input: { id: string; onHold: boolean; reason?: string | undefined },
): Promise<SettlementRow> {
  require_(s, p['settlements.settlement.prepare']);
  const row = await lockRow(s, input.id, p['settlements.settlement.prepare']);
  refuse('prepare', s, row);
  if (row.status === 'paid' || row.status === 'cancelled')
    throw new ConflictError('errors.settlements.closed');
  const reason = input.reason?.trim() ?? '';
  if (input.onHold && (reason.length < 3 || reason.length > 200))
    throw new ValidationError('errors.settlements.reasonRequired');
  const updated = await update(s, row, {
    onHold: input.onHold,
    holdReason: input.onHold ? reason : null,
  });
  await event(s, row, input.onHold ? 'held' : 'hold_lifted', {
    comment: input.onHold ? reason : null,
  });
  await s.audit({
    action: input.onHold ? 'settlements.settlement.held' : 'settlements.settlement.hold_lifted',
    entityType: AUDIT.settlement,
    entityId: row.id,
  });
  return updated;
}

/**
 * Cancels a draft (opened in error). The employment end this settlement recorded is taken back
 * (only that end, audited by the org module); an end recorded by someone else stays.
 */
/**
 * What a cancel did to the employment the settlement ended: put it back, or left it ended because
 * it can no longer be put back (its end was changed since, the seat was filled after it, or the
 * position is closed). A cancel always succeeds; when the employment stays ended the result, the
 * trail and the audit say so and why, and the organisation screens are where to change it.
 */
export type CancelEmployment =
  'reopened' | 'not_ended' | 'kept_end_changed' | 'kept_seat_taken' | 'kept_position_closed';

const KEPT: Record<string, CancelEmployment> = {
  'errors.org.endChanged': 'kept_end_changed',
  'errors.org.seatTaken': 'kept_seat_taken',
  'errors.org.positionClosed': 'kept_position_closed',
};

export async function cancelSettlement(
  s: ScopedSession,
  input: { id: string; reason: string },
): Promise<SettlementRow & { employment: CancelEmployment }> {
  require_(s, p['settlements.settlement.prepare']);
  const row = await lockRow(s, input.id, p['settlements.settlement.prepare']);
  refuse('prepare', s, row);
  if (row.status !== 'draft') throw new ConflictError('errors.settlements.notDraft');
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 200)
    throw new ValidationError('errors.settlements.reasonRequired');
  // Undo exactly what opening did: the employment end it recorded, if that can still be undone.
  let employment: CancelEmployment = 'not_ended';
  if (row.endedEmployment) {
    // In a savepoint: a hire into the seat committed meanwhile makes the database refuse the
    // overlap; that undoes only this step, and the cancel goes on with the employment kept ended.
    await s.tx.execute(sql`savepoint settlement_reopen_employment`);
    try {
      await reopenEmployment(delegated(s, ['org.position.manage']), row.employmentId, {
        endDate: row.lastWorkingDay,
        endReason: endReasonOf(row.reason),
      });
      employment = 'reopened';
      await s.tx.execute(sql`release savepoint settlement_reopen_employment`);
    } catch (error) {
      await s.tx.execute(sql`rollback to savepoint settlement_reopen_employment`);
      const pgCode = (error as { cause?: { code?: string }; code?: string }).cause?.code;
      const kept =
        error instanceof ConflictError || error instanceof ValidationError
          ? KEPT[error.code]
          : pgCode === '23P01' || (error as { code?: string }).code === '23P01'
            ? 'kept_seat_taken'
            : undefined;
      if (!kept) throw error;
      employment = kept;
    }
  }
  await recordOvertimeOwed(s, row, [], undefined);
  const updated = await update(s, row, {
    status: 'cancelled',
    cancelledReason: reason,
    endedEmployment: false,
  });
  // Its bonus claims end with it: payroll (or another settlement) takes those rows (review 3).
  await releaseSettlementClaims(trustedSession(s), row.id, [], {
    by: s,
    why: 'settlement_cancelled',
  });
  await event(s, row, 'cancelled', { from: 'draft', to: 'cancelled', comment: reason });
  // The employment could not be put back: a trail entry of its own says so (the audit has why).
  if (employment.startsWith('kept_')) await event(s, row, 'employment_kept', {});
  await s.audit({
    action: 'settlements.settlement.cancelled',
    entityType: AUDIT.settlement,
    entityId: row.id,
    before: { status: 'draft' },
    after: { status: 'cancelled' },
    metadata: { employment },
  });
  return { ...updated, employment };
}

/**
 * Asset recoveries approved after the settlement was paid: recorded on it as due from the person,
 * each with the amount approved, so that the receipt is recorded the usual way. The paid figures and
 * any earlier receipt stay as they are.
 *
 * The second person: the amount was approved through the approval engine by someone other than who
 * prepared the asset clearance. Recording it moves no money and changes no figure, and is refused
 * for a clearance not approved that way, for its approver and for the person concerned.
 */
export async function recordLateRecovery(
  s: ScopedSession,
  input: { id: string },
): Promise<SettlementRow> {
  require_(s, p['settlements.settlement.prepare']);
  const row = await lockRow(s, input.id, p['settlements.settlement.prepare']);
  refuse('prepare', s, row);
  if (row.status !== 'paid') throw new ConflictError('errors.settlements.notPaid');
  const lines = (await lateAssetRecoveries(s, row)).filter((l) => !l.recorded);
  if (lines.length === 0) throw new ConflictError('errors.settlements.nothingRecoverable');
  for (const line of lines) {
    const [approved] = await trustedSession(s)
      .tx.select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.orgId, s.actor.orgId),
          eq(approvalRequests.entityType, RECOVERY_ENTITY),
          eq(approvalRequests.entityId, line.clearanceId),
          eq(approvalRequests.status, 'approved'),
        ),
      );
    if (!approved) throw new ConflictError('errors.settlements.notEngineApproved');
    if (line.approvedBy === s.actor.userId)
      throw new AccessDeniedError('errors.settlements.ownRecoveryApproval');
  }
  // A line is recorded once (the database refuses a repeat too).
  const ids = [...(row.lateRecoveryLines ?? []), ...lines].map((l) => l.lineId);
  if (new Set(ids).size !== ids.length)
    throw new ConflictError('errors.settlements.nothingRecoverable');
  const added: { lineId: string; amountEnc: string; approvedAt: string }[] = [];
  for (const line of lines)
    added.push({
      lineId: line.lineId,
      amountEnc: await sealText(s, recoverySeal(line.lineId), line.amount.toString()),
      approvedAt: line.approvedAt.toISOString(),
    });
  const updated = await update(s, row, {
    lateRecoveryLines: [...(row.lateRecoveryLines ?? []), ...added],
    recoverable: true,
  });
  await event(s, row, 'late_recovery');
  await s.audit({
    action: 'settlements.settlement.late_recovery',
    entityType: AUDIT.settlement,
    entityId: row.id,
    // A person's amounts are never plain in the audit: the same seal as on the row.
    metadata: { lines: added.map(({ lineId, amountEnc }) => ({ lineId, amountEnc })) },
  });
  return updated;
}

/** Records that the amount recoverable from the person was received. */
export async function recordRecovery(
  s: ScopedSession,
  input: { id: string; receivedOn: string; reference: string },
  options: { now?: Date } = {},
): Promise<SettlementRow> {
  require_(s, p['settlements.settlement.prepare']);
  const row = await lockRow(s, input.id, p['settlements.settlement.prepare']);
  refuse('prepare', s, row);
  if (row.status !== 'approved' && row.status !== 'paid')
    throw new ConflictError('errors.settlements.notApproved');
  if (!row.recoverable) throw new ConflictError('errors.settlements.nothingRecoverable');
  const { due } = await recoveryAccount(s, row);
  if (due === 0n) throw new ConflictError('errors.settlements.alreadyRecovered');
  if (!isBusinessDate(input.receivedOn)) throw new ValidationError('errors.settlements.badDate');
  if (input.receivedOn > (await orgToday(s, options.now)))
    throw new ValidationError('errors.settlements.inFuture');
  const reference = input.reference.trim();
  if (reference.length < 3 || reference.length > 60)
    throw new ValidationError('errors.settlements.badReference');
  const updated = await update(s, row, {
    recoveredOn: input.receivedOn,
    recoveryReference: reference,
    recoveryRecordedBy: s.actor.userId,
  });
  await event(s, row, 'recovered', {
    comment: reference,
    receivedOn: input.receivedOn,
    amountEnc: await sealText(s, recoverySeal(row.id), due.toString()),
  });
  await s.audit({
    action: 'settlements.settlement.recovered',
    entityType: AUDIT.settlement,
    entityId: row.id,
    metadata: { receivedOn: input.receivedOn },
  });
  return updated;
}

// ---------------------------------------------------------------------------------------------
// Stages

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const REFERENCE_DIGITS = 6;
const referenceCode = (id: string) => id.slice(0, REFERENCE_DIGITS);

/**
 * A new settlement's id, drawn again while another settlement of the organisation has the same first
 * digits: those are what its printed reference shows (`referenceOf`), so no two settlements opened
 * from here on print the same one, in any month. Two opened at once with the same digits wait for
 * each other (the advisory lock is per organisation and digits, held to the end of the transaction).
 */
async function settlementIdWithFreeReference(
  s: ScopedSession,
  newId: () => string = randomUUID,
): Promise<string> {
  const t = trustedSession(s);
  for (let tries = 0; tries < 20; tries += 1) {
    const id = newId();
    const code = referenceCode(id);
    await t.tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`settlements.reference:${s.actor.orgId}:${code}`}, 0))`,
    );
    const [taken] = await t.tx
      .select({ id: settlements.id })
      .from(settlements)
      .where(
        and(
          eq(settlements.orgId, s.actor.orgId),
          sql`left(${settlements.id}::text, ${REFERENCE_DIGITS}::int) = ${code}`,
        ),
      )
      .limit(1);
    if (!taken) return id;
  }
  throw new ConflictError('errors.settlements.tryAgain');
}

/** A short reference for inboxes (no name, no amount), one per settlement (see above). */
export const referenceOf = (row: Pick<SettlementRow, 'id' | 'lastWorkingDay'>): string => {
  const [y, m] = row.lastWorkingDay.split('-').map(Number) as [number, number];
  return `FNF-${referenceCode(row.id).toUpperCase()} (${MONTHS[m - 1]} ${y})`;
};

/** The settlement's stage approvals still open; with `lock`, held until the transaction ends. */
async function stageRequests(s: ScopedSession, id: string, lock: boolean): Promise<string[]> {
  const query = s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        inArray(approvalRequests.entityType, [VERIFY_ENTITY, APPROVE_ENTITY]),
        eq(approvalRequests.entityId, id),
        inArray(approvalRequests.status, ['pending', 'sent_back']),
      ),
    )
    .orderBy(approvalRequests.id);
  return (await (lock ? query.for('update') : query)).map((r) => r.id);
}

/**
 * The settlement row locked behind its open stage approvals: the one order (LOCK ORDER in
 * gates.ts), which the inbox follows too, so a screen and the inbox acting at once wait in turn
 * instead of deadlocking. A stage's request can be made while the row is waited for (a verify
 * finishing at once). It is looked for again, without locking, and if there is one both are given
 * back and taken anew in order.
 */
async function lockBehindRequests(
  s: ScopedSession,
  id: string,
  permission: string,
): Promise<SettlementRow> {
  await s.tx.execute(sql`savepoint settlements_stage_locks`);
  const held = await stageRequests(s, id, true);
  const row = await lockRow(s, id, permission);
  if ((await stageRequests(s, id, false)).every((open) => held.includes(open))) {
    await s.tx.execute(sql`release savepoint settlements_stage_locks`);
    return row;
  }
  await s.tx.execute(sql`rollback to savepoint settlements_stage_locks`);
  await s.tx.execute(sql`release savepoint settlements_stage_locks`);
  await stageRequests(s, id, true);
  return lockRow(s, id, permission);
}

async function openRequest(s: ScopedSession, entityType: string, id: string) {
  const [request] = await s.tx
    .select()
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, entityType),
        eq(approvalRequests.entityId, id),
        eq(approvalRequests.status, 'pending'),
      ),
    );
  if (!request) throw new NotFoundError();
  return request;
}

/** Starts a stage's approval, or continues one the inbox sent back. */
export async function submitStage(
  s: ScopedSession,
  input: { entityType: string; row: SettlementRow; makerId: string; verb: string },
): Promise<void> {
  const title = `${input.verb}: final settlement ${referenceOf(input.row)}`;
  const [sentBack] = await s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, input.entityType),
        eq(approvalRequests.entityId, input.row.id),
        eq(approvalRequests.status, 'sent_back'),
      ),
    );
  // The leaver is the subject: the engine never assigns or lets them decide. Passed on resubmit
  // too, so a request sent back before the subject rule existed gains its subject.
  const facts = { legalEntityId: input.row.legalEntityId, subjectId: input.row.personId };
  if (sentBack) {
    await resubmitRequest(s, sentBack.id, { title, comment: null, facts });
    return;
  }
  await submitForApproval(s, {
    entityType: input.entityType,
    entityId: input.row.id,
    makerId: input.makerId,
    title,
    facts,
  });
}

export async function moveSettlement(
  s: ScopedSession,
  row: SettlementRow,
  to: SettlementStatus,
  patch: Partial<typeof settlements.$inferInsert>,
  action: string,
  comment?: string | null,
): Promise<SettlementRow> {
  const updated = await update(s, row, { status: to, ...patch });
  await event(s, row, action, { from: row.status, to, comment: comment ?? null });
  await s.audit({
    action: `settlements.settlement.${action}`,
    entityType: AUDIT.settlement,
    entityId: row.id,
    before: { status: row.status },
    after: { status: to },
  });
  return updated;
}

/** Sends a computed, current draft for verification. The sender is the preparer. */
export async function sendForVerification(
  s: ScopedSession,
  input: { id: string },
): Promise<SettlementRow> {
  require_(s, p['settlements.settlement.prepare']);
  const row = await lockBehindRequests(s, input.id, p['settlements.settlement.prepare']);
  if (row.status !== 'draft') throw new ConflictError('errors.settlements.notDraft');
  refuse('prepare', s, row);
  if (row.resultStatus !== 'ok' || !row.resultEnc)
    throw new ConflictError('errors.settlements.notComputed');
  await refuseBlocked(s, row);
  // Not while a notice period counted by attendance still runs: days to come would be taken as
  // served and never looked at again.
  await refuseNoticeRunning(s, row);
  if ((await staleOf(s, row)).length > 0) throw new ConflictError('errors.settlements.stale');
  // A real site: gratuity, bonus and the final month are worked out from rule versions, which must
  // be verified before the settlement leaves draft (where the organisation requires it).
  const computed = await unsealJson<SettlementResult>(s, SEAL.result, row.resultEnc);
  await assertRulesVerified(s, computed.versionIds);
  const moved = await moveSettlement(
    s,
    row,
    'verifying',
    {
      preparedBy: s.actor.userId,
      preparedAt: clockNow(),
      verifiedBy: null,
      verifiedAt: null,
      sentBackComment: null,
    },
    'sent_for_verification',
  );
  await submitStage(s, {
    entityType: VERIFY_ENTITY,
    row: moved,
    makerId: s.actor.userId!,
    verb: 'Verify',
  });
  return moved;
}

/** The verifier passes it on to approval. Needs `settlements.settlement.verify`. */
export async function verifySettlement(
  s: ScopedSession,
  input: { id: string; comment?: string | undefined },
): Promise<SettlementRow> {
  require_(s, p['settlements.settlement.verify']);
  const row = await lockBehindRequests(s, input.id, p['settlements.settlement.verify']);
  if (row.status !== 'verifying') throw new ConflictError('errors.settlements.notVerifying');
  refuse('verify', s, row);
  const request = await openRequest(s, VERIFY_ENTITY, row.id);
  await approveRequest(s, request.id, { comment: input.comment ?? null });
  return loadSettlement(s, row.id);
}

/** Approves a verified settlement: its figures are fixed. Needs `settlements.settlement.approve`. */
export async function approveSettlement(
  s: ScopedSession,
  /** `recoverNoticeDays`: the number of days the approver was shown and says to recover. */
  input: { id: string; comment?: string | undefined; recoverNoticeDays?: number | undefined },
): Promise<SettlementRow> {
  require_(s, p['settlements.settlement.approve']);
  const row = await lockBehindRequests(s, input.id, p['settlements.settlement.approve']);
  if (row.status !== 'verified') throw new ConflictError('errors.settlements.notVerified');
  refuse('approve', s, row);
  // A page opened before the figures were computed again may name another number.
  if (input.recoverNoticeDays !== undefined && input.recoverNoticeDays !== row.noticeExtraDays)
    throw new ConflictError('errors.settlements.noticeDaysChanged');
  if (row.noticeExtraDays > 0 && input.recoverNoticeDays) {
    await update(s, row, {
      noticeExtraDecision: 'recover',
      noticeExtraReason: null,
      noticeExtraBy: s.actor.userId,
      noticeExtraAt: clockNow(),
    });
    await s.audit({
      action: 'settlements.notice.extra_recovered',
      entityType: AUDIT.settlement,
      entityId: row.id,
      after: { days: row.noticeExtraDays },
    });
  }
  const request = await openRequest(s, APPROVE_ENTITY, row.id);
  await approveRequest(s, request.id, { comment: input.comment ?? null });
  return loadSettlement(s, row.id);
}

/**
 * The approver lets the days go that were counted as served at the exit's approval and have turned
 * out absent. The figures change, so the settlement goes back to be computed and verified again.
 */
export async function waiveNoticeDays(
  s: ScopedSession,
  input: { id: string; reason: string },
): Promise<SettlementRow> {
  require_(s, p['settlements.settlement.approve']);
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 300)
    throw new ValidationError('errors.settlements.commentRequired');
  const row = await lockBehindRequests(s, input.id, p['settlements.settlement.approve']);
  if (row.status !== 'verified') throw new ConflictError('errors.settlements.notVerified');
  refuse('approve', s, row);
  if (row.noticeExtraDays <= 0) throw new ConflictError('errors.settlements.noNoticeDays');
  await refuseNoticeRunning(s, row);
  await update(s, row, {
    noticeExtraDecision: 'waive',
    noticeWaivedDays: row.noticeExtraDays,
    noticeExtraReason: reason,
    noticeExtraBy: s.actor.userId,
    noticeExtraAt: clockNow(),
  });
  await s.audit({
    action: 'settlements.notice.extra_waived',
    entityType: AUDIT.settlement,
    entityId: row.id,
    after: { days: row.noticeExtraDays },
    metadata: { reason },
  });
  await rejectRequest(s, (await openRequest(s, APPROVE_ENTITY, row.id)).id, {
    comment: `Notice days waived: ${reason}`,
  });
  return loadSettlement(s, row.id);
}

/** Sends it back to draft with a comment (the verifier or the approver). */
export async function sendBackSettlement(
  s: ScopedSession,
  input: { id: string; comment: string },
): Promise<SettlementRow> {
  const comment = input.comment.trim();
  if (comment.length < 3) throw new ValidationError('errors.settlements.commentRequired');
  // Scoped by the grant of the stage being sent back: the checker's at verification, the
  // approver's at approval (a reader of the row is not enough).
  const seen = await loadFor(s, input.id, p['settlements.settlement.read']);
  const row = await lockBehindRequests(
    s,
    seen.id,
    seen.status === 'verified'
      ? p['settlements.settlement.approve']
      : p['settlements.settlement.verify'],
  );
  if (row.status === 'verifying') {
    require_(s, p['settlements.settlement.verify']);
    refuse('verify', s, row);
    await rejectRequest(s, (await openRequest(s, VERIFY_ENTITY, row.id)).id, { comment });
  } else if (row.status === 'verified') {
    require_(s, p['settlements.settlement.approve']);
    refuse('approve', s, row);
    await rejectRequest(s, (await openRequest(s, APPROVE_ENTITY, row.id)).id, { comment });
  } else throw new ConflictError('errors.settlements.cannotSendBack');
  return loadSettlement(s, row.id);
}

/** Figures are not passed on once the facts behind them have moved: send back and compute again. */
export async function refuseStale(s: ScopedSession, row: SettlementRow): Promise<void> {
  if ((await staleOf(s, row)).some((reason) => STALE_STOPS_APPROVAL[reason]))
    throw new ConflictError('errors.settlements.stale');
}

/**
 * A notice period counted by attendance is not settled while it still runs: the days to come would
 * be paid as served and never looked at again.
 */
export async function refuseNoticeRunning(s: ScopedSession, row: SettlementRow): Promise<void> {
  const absence = await absenceExitOf(s, row);
  if (!absence?.byAttendance || absence.waived) return;
  const counted = await attendedNotice(s, {
    personId: row.personId,
    from: absence.noticeStart,
    to: row.lastWorkingDay,
  });
  if (counted.toCome > 0) throw new ConflictError('errors.settlements.noticeStillRunning');
}

/** The digest the payout run is checked against (keyed: reveals nothing). */
export function digestOf(orgId: string, result: SettlementResult): string {
  return keyedHash(orgId, {
    totals: result.engine.totals,
    items: result.items.map((i) => [i.code, i.amount, i.kind]),
    held: result.heldSalary,
  });
}

// ---------------------------------------------------------------------------------------------
// Reads

export interface SettlementListRow {
  id: string;
  reference: string;
  personId: string;
  personName: string;
  reason: string;
  lastWorkingDay: string;
  dueOn: string | null;
  deadline: DeadlineState;
  status: SettlementStatus;
  onHold: boolean;
  recoverable: boolean;
  resultStatus: string | null;
  paidOn: string | null;
  nextAction: 'prepare' | 'verify' | 'approve' | 'pay' | null;
  /**
   * Still to be paid, and no pay run here can pay it: its leaving month has no run for the pay
   * group and none can be made. It stays open; the product records no payment outside a run.
   */
  noPayRun: boolean;
  /** The caller's own settlement (never a task for them). */
  mine: boolean;
  openedAt: string;
}

/**
 * Why no pay run can be made for an unpaid settlement's leaving month, or null where one can: the
 * cause a refusal names, since "pay the run first" cannot be followed.
 */
export async function noPayRunCause(
  s: ScopedSession,
  row: Pick<SettlementRow, 'payGroupId' | 'lastWorkingDay'>,
): Promise<{ month: string; why: 'group_inactive' | 'no_settings' | 'no_pay_group' } | null> {
  const month = row.lastWorkingDay.slice(0, 7);
  if (!row.payGroupId) return { month, why: 'no_pay_group' };
  const runs = delegated(s, ['payroll.run.read']);
  if (await monthCanBeRun(runs, { payGroupId: row.payGroupId, month })) return null;
  const [group] = await trustedSession(s)
    .tx.select({ active: payrollPayGroups.active })
    .from(payrollPayGroups)
    .where(and(eq(payrollPayGroups.orgId, s.actor.orgId), eq(payrollPayGroups.id, row.payGroupId)));
  return { month, why: group?.active ? 'no_settings' : 'group_inactive' };
}

/** Of these, the settlements still to be paid that no pay run here can pay. */
async function noPayRunFor(
  s: ScopedSession,
  rows: readonly Pick<SettlementRow, 'id' | 'status' | 'payGroupId' | 'lastWorkingDay'>[],
): Promise<Set<string>> {
  const out = new Set<string>();
  const runs = delegated(s, ['payroll.run.read']);
  const known = new Map<string, boolean>();
  for (const row of rows) {
    if (row.status === 'paid' || row.status === 'cancelled' || !row.payGroupId) continue;
    const month = row.lastWorkingDay.slice(0, 7);
    const key = `${row.payGroupId}:${month}`;
    let can = known.get(key);
    if (can === undefined) {
      can = await monthCanBeRun(runs, { payGroupId: row.payGroupId, month });
      known.set(key, can);
    }
    if (!can) out.add(row.id);
  }
  return out;
}

/** Settlements the caller may see, with the deadline tracker (no amounts). */
export async function listSettlements(
  s: ScopedSession,
  input: { status?: SettlementStatus | 'open' | undefined } = {},
  options: { now?: Date } = {},
): Promise<{ today: string; rows: SettlementListRow[] }> {
  require_(s, p['settlements.settlement.read']);
  const today = await orgToday(s, options.now);
  const scope = await s.where(settlementsResource, p['settlements.settlement.read']);
  const statusCond =
    input.status === 'open'
      ? inArray(settlements.status, ['draft', 'verifying', 'verified', 'approved'])
      : input.status
        ? eq(settlements.status, input.status)
        : undefined;
  const rows = await s.tx
    .select()
    .from(settlements)
    .where(and(scope, ...(statusCond ? [statusCond] : [])))
    // Newest first, so a long history drops its oldest rows, never the open ones just started.
    .orderBy(desc(settlements.createdAt))
    .limit(2000);
  const names = await personNames(
    trustedSession(s),
    rows.map((r) => r.personId),
  );
  const unpayable = await noPayRunFor(s, rows);
  return {
    today,
    rows: trackerOrder(
      rows.map((r) => ({
        id: r.id,
        reference: referenceOf(r),
        personId: r.personId,
        personName: names.get(r.personId) ?? '',
        reason: r.reason,
        lastWorkingDay: r.lastWorkingDay,
        dueOn: r.dueOn,
        deadline: deadlineState(
          { status: r.status as SettlementStatus, dueOn: r.dueOn, paidOn: r.paidOn },
          today,
        ),
        status: r.status as SettlementStatus,
        onHold: r.onHold,
        recoverable: r.recoverable,
        resultStatus: r.resultStatus,
        paidOn: r.paidOn,
        nextAction: nextAction(r.status as SettlementStatus, r.onHold)?.action ?? null,
        noPayRun: unpayable.has(r.id),
        mine: r.personUserId !== null && r.personUserId === s.actor.userId,
        openedAt: r.createdAt.toISOString(),
      })),
    ),
  };
}

export interface SettlementView extends SettlementListRow {
  employmentId: string;
  legalEntityId: string;
  noticeRequiredDays: number;
  noticeServedDays: number;
  fixedTerm: boolean;
  dueRule: string | null;
  holdReason: string | null;
  stage: number;
  stale: StaleReason[];
  /** Whether the figures are current could not be worked out. */
  staleUnchecked: boolean;
  problems: string[];
  /** What keeps it from going on to verification and approval (another module's gate). */
  blocks: SettlementBlock[];
  actors: {
    openedBy: string | null;
    preparedBy: string | null;
    verifiedBy: string | null;
    approvedBy: string | null;
  };
  /** What the caller may do now. */
  can: {
    compute: boolean;
    send: boolean;
    verify: boolean;
    approve: boolean;
    sendBack: boolean;
    hold: boolean;
    cancel: boolean;
    recordRecovery: boolean;
    recordLateRecovery: boolean;
    reopen: boolean;
    seeFigures: boolean;
  };
  /**
   * Why an approved settlement cannot be reopened: a locked run pays it with these figures (a
   * locked run is not sent back, and once paid the settlement is paid), so a correction goes into
   * a later payroll run.
   */
  reopenBlocked: 'run_locked' | null;
  /**
   * The approval request of the stage now waiting (verification or approval), or null. The page
   * reads the engine's own request detail for it, "no one else can approve this" included: this
   * module keeps no second reading of that state (WP-55 follow-up).
   */
  approvalRequestId: string | null;
  /** Why the caller cannot act on the waiting stage, when they hold the permission. */
  refusal: string | null;
  /** Typed on the settlement (removable in a draft). */
  recoveries: { id: string; label: string; type: string }[] | null;
  /** From the asset register's approved exit clearance: never typed or removed here (WP-54). */
  assetRecoveries: { id: string; label: string; clearanceId: string }[] | null;
  /** Asset recoveries approved after these figures were fixed, not yet dealt with (no amount). */
  lateRecoveries: { approvedOn: string }[];
  warnings: string[];
  /** HR's choice while approved extra work was not yet in the figures. */
  overtimeChoice: 'close_first' | 'settle_now' | null;
  /** Owed months HR settles by an adjustment and then closes by hand. */
  owedToSettle: OwedToSettle[];
  mayCloseOwed: boolean;
  recoveredOn: string | null;
  recoveryReference: string | null;
  sentBackComment: string | null;
  statementState: string;
  attendanceClosed: boolean | null;
  /** What the calculation itself flagged (codes only; any amount comes with the figures). */
  issues: string[];
  /** The calculation's own reasons, in words, where it is blocked. */
  engineReasons: string[];
  /** Months left out of a pay run while they were away and not yet paid by one. */
  owedMonths: {
    month: string;
    state: OwedState;
    days: number;
    /** The dates the days are counted over. */
    from: string;
    to: string;
    unknown: number;
    noRun: boolean;
  }[];
  trail: { action: string; at: string; actor: string | null; comment: string | null }[];
  /** Notice days counted served at approval and found absent since, and what was decided. */
  noticeExtra: {
    days: number;
    decision: 'recover' | 'waive' | null;
    reason: string | null;
    by: string | null;
  };
}

/** A settlement's page (no figures; `getSettlementFigures` gives them). */
export async function getSettlement(
  s: ScopedSession,
  input: { id: string },
  options: { now?: Date } = {},
): Promise<SettlementView> {
  require_(s, p['settlements.settlement.read']);
  const row = await loadSettlement(s, input.id);
  const today = await orgToday(s, options.now);
  const t = trustedSession(s);
  const names = await personNames(t, [row.personId]);
  const users = await userNames(t, [
    row.openedBy,
    row.preparedBy,
    row.verifiedBy,
    row.approvedBy,
    row.noticeExtraBy,
  ]);
  const status = row.status as SettlementStatus;
  const me = s.actor.userId ?? '';
  const who = {
    personUserId: row.personUserId,
    preparedBy: row.preparedBy,
    verifiedBy: row.verifiedBy,
  };
  const seeFigures = can(s, p['settlements.settlement.figures']);
  const stored =
    row.inputEnc && can(s, p['settlements.settlement.figures'])
      ? await unsealJson<StoredInput>(s, SEAL.input, row.inputEnc)
      : null;
  const computed =
    row.resultEnc && seeFigures
      ? await unsealJson<SettlementResult>(s, SEAL.result, row.resultEnc)
      : null;
  // Shown to whoever can act on it: the preparer of a draft, the checker and the approver after.
  let stale: StaleReason[] = [];
  let staleUnchecked = false;
  if (
    status === 'draft'
      ? can(s, p['settlements.settlement.prepare'])
      : can(s, p['settlements.settlement.verify']) || can(s, p['settlements.settlement.approve'])
  )
    try {
      // Past draft, only what would stop it is a warning.
      stale = (await staleOf(s, row)).filter((r) => status === 'draft' || STALE_STOPS_APPROVAL[r]);
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
      staleUnchecked = true;
    }
  const owed = ['draft', 'verifying', 'verified'].includes(status)
    ? await owedAfterAbsence(t, {
        employmentId: row.employmentId,
        before: `${row.lastWorkingDay.slice(0, 7)}-01`,
      })
    : [];
  // Amounts stay sealed here: they arrive with the figures, after a reason is given.
  const recoveries = seeFigures
    ? (
        await s.tx
          .select()
          .from(settlementRecoveries)
          .where(eq(settlementRecoveries.settlementId, row.id))
          .orderBy(asc(settlementRecoveries.createdAt))
      ).map((r) => ({ id: r.id, label: r.label, type: r.recoveryType }))
    : null;
  const trail = await t.tx
    .select()
    .from(settlementEvents)
    .where(eq(settlementEvents.settlementId, row.id))
    .orderBy(asc(settlementEvents.at));
  const trailNames = await userNames(
    t,
    trail.map((e) => e.actorId),
  );
  const waiting = nextAction(status, row.onHold);
  const runLocked = status === 'approved' && (await carriedByLockedRun(s, row));
  const toSettle = await owedToSettle(s, row);
  const byHand = await handClosedMonths(s, row.id);
  // Settled by hand, or owed to someone taken on again: no longer "paid after your last day".
  const asItStands = (warning: string) => {
    const [name, from, to] = warning.split(':');
    if (name !== 'OVERTIME_OWED_AFTER_EXIT' && name !== 'OVERTIME_OWED_AFTER_DEATH') return warning;
    if (byHand.has(from!)) return `OVERTIME_SETTLED_BY_ADJUSTMENT:${from}:${to}`;
    if (toSettle.some((o) => o.kind === 'rehired' && o.periodFrom === from))
      return `OVERTIME_OWED_BY_ADJUSTMENT:${from}:${to}`;
    return warning;
  };
  const [waitingRequest] =
    status === 'verifying' || status === 'verified'
      ? await t.tx
          .select({ id: approvalRequests.id })
          .from(approvalRequests)
          .where(
            and(
              eq(approvalRequests.orgId, s.actor.orgId),
              eq(
                approvalRequests.entityType,
                status === 'verifying' ? VERIFY_ENTITY : APPROVE_ENTITY,
              ),
              eq(approvalRequests.entityId, row.id),
              eq(approvalRequests.status, 'pending'),
            ),
          )
      : [];
  const refusal =
    waiting && waiting.action !== 'pay' && can(s, waiting.permission) && me
      ? refuseActor(waiting.action, me, who)
      : null;
  const prepare = can(s, p['settlements.settlement.prepare']) && !refuseActor('prepare', me, who);
  const blocks = ['draft', 'verifying', 'verified'].includes(status)
    ? await settlementBlocks(s, row)
    : [];
  const open = blocks.length === 0;
  const late = (await lateAssetRecoveries(s, row)).filter((l) => !l.recorded);
  return {
    id: row.id,
    reference: referenceOf(row),
    personId: row.personId,
    personName: names.get(row.personId) ?? '',
    reason: row.reason,
    lastWorkingDay: row.lastWorkingDay,
    dueOn: row.dueOn,
    deadline: deadlineState({ status, dueOn: row.dueOn, paidOn: row.paidOn }, today),
    status,
    onHold: row.onHold,
    recoverable: row.recoverable,
    resultStatus: row.resultStatus,
    paidOn: row.paidOn,
    nextAction: waiting?.action ?? null,
    noPayRun: (await noPayRunFor(s, [row])).has(row.id),
    employmentId: row.employmentId,
    legalEntityId: row.legalEntityId,
    noticeRequiredDays: row.noticeRequiredDays,
    noticeServedDays: row.noticeServedDays,
    noticeExtra: {
      days: row.noticeExtraDays,
      decision: row.noticeExtraDecision ?? null,
      reason: row.noticeExtraReason,
      by: row.noticeExtraBy ? (users.get(row.noticeExtraBy) ?? null) : null,
    },
    fixedTerm: row.fixedTerm,
    dueRule: row.dueRule,
    holdReason: row.holdReason,
    stage: stageIndex(status),
    stale,
    staleUnchecked,
    problems: stored?.problems ?? [],
    issues: [
      ...new Set((computed?.issues ?? []).filter((i) => i.severity !== 'info').map((i) => i.code)),
    ],
    engineReasons: [
      ...new Set(
        (computed?.issues ?? [])
          .filter((i) => i.code === 'ENGINE_BLOCKED')
          .flatMap((i) => (i.params['codes'] ?? '').split(',').filter(Boolean))
          .map((code) => ISSUE_WORDS[code] ?? code),
      ),
    ],
    owedMonths: owed.map((o) => ({
      month: o.month,
      state: o.state,
      days: o.days,
      from: o.from,
      to: o.to,
      unknown: o.unknown,
      noRun: o.noRun,
    })),
    blocks,
    actors: {
      openedBy: users.get(row.openedBy) ?? null,
      preparedBy: row.preparedBy ? (users.get(row.preparedBy) ?? null) : null,
      verifiedBy: row.verifiedBy ? (users.get(row.verifiedBy) ?? null) : null,
      approvedBy: row.approvedBy ? (users.get(row.approvedBy) ?? null) : null,
    },
    can: {
      compute: status === 'draft' && prepare,
      send:
        status === 'draft' && prepare && row.resultStatus === 'ok' && stale.length === 0 && open,
      verify:
        open &&
        status === 'verifying' &&
        can(s, p['settlements.settlement.verify']) &&
        !refuseActor('verify', me, who),
      approve:
        open &&
        status === 'verified' &&
        can(s, p['settlements.settlement.approve']) &&
        !refuseActor('approve', me, who),
      sendBack:
        (status === 'verifying' &&
          can(s, p['settlements.settlement.verify']) &&
          !refuseActor('verify', me, who)) ||
        (status === 'verified' &&
          can(s, p['settlements.settlement.approve']) &&
          !refuseActor('approve', me, who)),
      hold: prepare && status !== 'paid' && status !== 'cancelled',
      cancel: status === 'draft' && can(s, p['settlements.settlement.prepare']),
      recordRecovery:
        can(s, p['settlements.settlement.prepare']) &&
        (status === 'approved' || status === 'paid') &&
        row.recoverable &&
        (await recoveryAccount(s, row)).due > 0n,
      recordLateRecovery: status === 'paid' && prepare && late.length > 0,
      reopen: status === 'approved' && prepare && !runLocked,
      seeFigures,
    },
    reopenBlocked: runLocked ? 'run_locked' : null,
    approvalRequestId: waitingRequest?.id ?? null,
    refusal,
    recoveries,
    assetRecoveries: recoveries
      ? (stored?.assetRecoveries ?? []).map((a) => ({
          id: a.lineId,
          label: a.label,
          clearanceId: a.clearanceId,
        }))
      : null,
    lateRecoveries: late.map((l) => ({ approvedOn: l.approvedOn })),
    recoveredOn: row.recoveredOn,
    recoveryReference: row.recoveryReference,
    sentBackComment: row.sentBackComment,
    statementState: row.statementState,
    attendanceClosed: stored ? stored.attendance.closed : null,
    warnings: [
      ...(stored?.warnings ?? []).map(asItStands),
      ...((await askedSinceApproval(s, row)) ? ['OVERTIME_ASKED_SINCE'] : []),
    ],
    overtimeChoice: row.overtimeChoice,
    owedToSettle: toSettle,
    mayCloseOwed:
      can(s, p['settlements.settlement.approve']) && !actedOnIt(me, row) && row.personUserId !== me,
    mine: row.personUserId !== null && row.personUserId === me,
    openedAt: row.createdAt.toISOString(),
    trail: trail.map((e) => ({
      action: e.action,
      at: e.at.toISOString(),
      actor: e.actorId ? (trailNames.get(e.actorId) ?? null) : null,
      comment: e.comment,
    })),
  };
}

/**
 * The settlement's figures: lines with their explanation, the parts (encashment, notice, gratuity,
 * bonus), held salary and totals. Needs `settlements.settlement.figures`; every opening is audited.
 */
export async function getSettlementFigures(
  s: ScopedSession,
  input: { id: string; reason: string },
): Promise<{
  result: SettlementResult | null;
  sources: StoredInput['sources'];
  problems: string[];
  /** Not taken because the leaving month was brought in: payroll adds what is still owed. */
  leftOut: { label: string; amount: string }[];
  recoveries: { id: string; label: string; type: string; amount: string }[];
  /** The asset register's lines, keyed by clearance line id (WP-54). */
  assetRecoveries: { id: string; label: string; amount: string }[];
  /** What is still to be received from the person, and what was. */
  amountDue: string;
  receipts: { receivedOn: string; reference: string; amount: string }[];
  /**
   * Extra work closed by hand as settled by adjustment: the history's words, and what the closed
   * month came to at this settlement's wages (null where it could not be worked out).
   */
  handClosed: { id: string; text: string; amount: string | null }[];
  /** Approved after the figures were fixed: not in them. */
  lateRecoveries: {
    id: string;
    label: string;
    approvedOn: string;
    amount: string;
    recorded: boolean;
  }[];
}> {
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 200)
    throw new ValidationError('errors.settlements.revealReason');
  const row = await loadFor(s, input.id, p['settlements.settlement.figures']);
  await s.audit({
    action: 'settlements.settlement.figures_opened',
    entityType: AUDIT.settlement,
    entityId: row.id,
    metadata: { reason },
  });
  const stored = row.inputEnc ? await unsealJson<StoredInput>(s, SEAL.input, row.inputEnc) : null;
  const result = row.resultEnc
    ? await unsealJson<SettlementResult>(s, SEAL.result, row.resultEnc)
    : null;
  const recoveries = [];
  for (const r of await s.tx
    .select()
    .from(settlementRecoveries)
    .where(eq(settlementRecoveries.settlementId, row.id))
    .orderBy(asc(settlementRecoveries.createdAt)))
    recoveries.push({
      id: r.id,
      label: r.label,
      type: r.recoveryType,
      amount: await unsealText(s, recoverySeal(r.id), r.amountEnc),
    });
  const assetRecoveries = (stored?.assetRecoveries ?? []).map((a) => ({
    id: a.lineId,
    label: a.label,
    amount: String(stored?.input?.recoveries.find((r) => r.code === a.code)?.amount ?? 0n),
  }));
  const lateRecoveries = (await lateAssetRecoveries(s, row)).map((l) => ({
    id: l.lineId,
    label: l.label,
    approvedOn: l.approvedOn,
    amount: String(l.amount),
    recorded: l.recorded,
  }));
  const handClosed = [];
  for (const e of await s.tx
    .select()
    .from(settlementEvents)
    .where(
      and(
        eq(settlementEvents.settlementId, row.id),
        eq(settlementEvents.action, 'overtime_settled_by_adjustment'),
      ),
    )
    .orderBy(asc(settlementEvents.at)))
    handClosed.push({
      id: e.id,
      text: e.comment ?? '',
      amount: e.amountEnc
        ? await unsealText(s, `${SEAL.overtimeSettled}:${row.id}`, e.amountEnc)
        : null,
    });
  const account = await recoveryAccount(s, row);
  return {
    handClosed,
    amountDue: account.due.toString(),
    receipts: account.receipts.map((r) => ({
      receivedOn: r.receivedOn,
      reference: r.reference,
      amount: r.amount.toString(),
    })),
    lateRecoveries,
    result,
    sources: stored?.sources ?? [],
    problems: stored?.problems ?? [],
    leftOut: (stored?.leftOut ?? []).map((x) => ({ label: x.label, amount: String(x.amount) })),
    recoveries,
    assetRecoveries,
  };
}

/**
 * True when the settlement was worked out for a leaving month already paid (a person who stopped
 * coming and was paid for the days worked): the run that pays it adds them for one-off payments and
 * pays no salary again, so its row, not a full one, is the one to match and to pay.
 */
export async function paidAsOneOff(s: ScopedSession, row: SettlementRow): Promise<boolean> {
  if (!row.inputEnc) return false;
  const stored = await unsealJson<StoredInput>(s, SEAL.input, row.inputEnc);
  return !!stored.input?.paidByRuns?.asEnded;
}

/** The stored facts of a settlement (held rows, bonus rows), read as trusted code by the payroll seams. */
export async function storedOf(
  s: ScopedSession,
  row: SettlementRow,
): Promise<{
  heldRows: { rowId: string; runId: string; periodFrom: string }[];
  bonusRows: string[];
}> {
  if (!row.inputEnc) return { heldRows: [], bonusRows: [] };
  const stored = await unsealJson<StoredInput>(s, SEAL.input, row.inputEnc);
  return { heldRows: stored.heldRows ?? [], bonusRows: stored.bonusRows ?? [] };
}

/**
 * A locked (not yet paid) payroll run pays the leaver's final month in full. A locked run cannot be
 * sent back, so this clears only when that run is paid (the settlement is then paid with it); figures
 * found wrong after that are corrected in a later run.
 *
 * A run locked before the settlement existed counts too. Extra work owed may go past a settlement
 * with nothing to pay once this is true, because tax on the later payment reads what is recorded,
 * and such a run has recorded the last salary. (A full-month settlement made after it cannot be
 * approved at all: FINAL_MONTH_LOCKED. One paid as a one-off exists only because a run already paid
 * the leaving month.)
 */
export async function carriedByLockedRun(s: ScopedSession, row: SettlementRow): Promise<boolean> {
  const t = trustedSession(s);
  // The run that paid the month itself does not carry a settlement worked out after it.
  const mode = (await paidAsOneOff(t, row)) ? 'one_off' : 'full';
  const [hit] = await t.tx
    .select({ id: payrollRunPeople.id })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRuns.orgId, s.actor.orgId),
        eq(payrollRuns.legalEntityId, row.legalEntityId),
        eq(payrollRuns.status, 'locked'),
        ne(payrollRuns.kind, 'off_cycle'),
        lte(payrollRuns.periodFrom, row.lastWorkingDay),
        gte(payrollRuns.periodTo, row.lastWorkingDay),
        eq(payrollRunPeople.personId, row.personId),
        eq(payrollRunPeople.mode, mode),
        // Only a run that pays the final month carries the settlement (a held person's run does not).
        eq(payrollRunPeople.state, 'included'),
      ),
    )
    .limit(1);
  return !!hit;
}

/**
 * Reopens an approved settlement whose payout run disagrees with it (an attendance correction or a
 * new reimbursement after approval): back to draft with a reason, figures recomputed, approvals
 * cleared, so it is verified and approved again by the usual different people. Never once paid.
 */
export async function reopenSettlement(
  s: ScopedSession,
  input: { id: string; reason: string },
  options: { now?: Date } = {},
): Promise<SettlementRow> {
  // The row lock is the one the payroll lock hook takes: a lock in progress finishes first (review N2).
  const row = await lockRow(s, input.id, p['settlements.settlement.prepare']);
  refuse('prepare', s, row);
  if (row.status !== 'approved') throw new ConflictError('errors.settlements.notApproved');
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 200)
    throw new ValidationError('errors.settlements.reasonRequired');
  // A locked run already carries these figures and will pay them: reopening now would pay the
  // settlement twice. Once that run is paid the settlement is paid and cannot be reopened.
  if (await carriedByLockedRun(s, row)) throw new ConflictError('errors.settlements.runLocked');
  const reopened = await moveSettlement(
    s,
    row,
    'draft',
    {
      preparedBy: null,
      preparedAt: null,
      verifiedBy: null,
      verifiedAt: null,
      approvedBy: null,
      approvedAt: null,
      approvedDigest: null,
      sentBackComment: reason,
      // A recovery recorded against the approved figures no longer matches them.
      recoveredOn: null,
      recoveryReference: null,
      recoveryRecordedBy: null,
      // A statement drawn of the figures being reopened is no longer the settlement's.
      statementState: 'none',
    },
    'reopened',
    reason,
  );
  return computeRow(s, reopened, options);
}

/** The sealed result (for the payroll seams and the statement), read as trusted code. */
export async function resultOf(
  s: ScopedSession,
  row: SettlementRow,
): Promise<SettlementResult | null> {
  return row.resultEnc ? unsealJson<SettlementResult>(s, SEAL.result, row.resultEnc) : null;
}

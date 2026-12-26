import { and, eq, gt, gte, inArray, ne, sql } from '@solarhr/db/orm';
import {
  employments,
  exitClearanceItems,
  payrollRunPeople,
  payrollRuns,
  positionVersions,
  settlements,
  type ExitCaseRow,
} from '@solarhr/db';
import { ConflictError, DomainError, ValidationError, type ScopedSession } from '@solarhr/core';
import { endEmployment, reopenEmployment } from '@solarhr/module-org';
import { updateEmploymentDetails } from '@solarhr/module-people';
import { cancelSettlement, openSettlement } from '@solarhr/module-settlements';
import type { SeparationReason } from '@solarhr/payroll';
import { ASSETS_ITEM, EXIT_END_REASON } from './constants';
import { delegated, trustedSession } from './context';
import { employmentRow, settlementOf, updateCase } from './load';
import { policyOn } from './policy';
import { noticeSummary, type Release } from './pure/notice';

/*
 * What an approved exit does to other modules' records, and how a withdrawal or a new last working
 * day takes it back. Offboarding ends the employment (org's `endEmployment`, through a delegated
 * grant), so the seat is vacant from the next day; the settlement is then opened with what the case
 * knows and finds the employment already ended, so it does not claim the end. Every refusal of
 * those modules is turned into words saying what blocks it and who can unblock it.
 */

/** The refusals of org and settlements, as offboarding's own messages. */
const REFUSALS: Record<string, string> = {
  'errors.org.seatTaken': 'errors.offboarding.seatTaken',
  'errors.org.seatHeld': 'errors.offboarding.seatTaken',
  'errors.org.positionClosed': 'errors.offboarding.positionClosed',
  'errors.org.endChanged': 'errors.offboarding.endChanged',
  'errors.org.alreadyEnded': 'errors.offboarding.endedEarlier',
  'errors.org.badDate': 'errors.offboarding.beforeSeat',
  'errors.settlements.notDraft': 'errors.offboarding.settlementMoved',
};

export function translateRefusal(error: unknown): never {
  if (error instanceof DomainError && REFUSALS[error.code]) {
    throw new ConflictError(REFUSALS[error.code]!);
  }
  const pg = (error as { cause?: { code?: string } }).cause?.code;
  if (pg === '23P01') throw new ConflictError('errors.offboarding.seatTaken');
  throw error;
}

const orgSession = (s: ScopedSession) => delegated(s, ['org.position.manage']);

/**
 * The exit date and reason on the job facts belong to the exit case (one truth): written in the
 * case's own transaction when it ends the employment, cleared when the exit is taken back. The
 * reason is a neutral marker, never the kind of exit (the employee export carries the column).
 */
export const EXIT_REASON_MARKER = 'Exit case';

export async function writeTypedExit(
  s: ScopedSession,
  employmentId: string,
  lastDay: string | null,
): Promise<void> {
  await updateEmploymentDetails(
    delegated(s, ['people.profile.read', 'people.employment.manage']),
    employmentId,
    { exitDate: lastDay, exitReason: lastDay ? EXIT_REASON_MARKER : null },
    { fromExitCase: true },
  );
}

/** Ends the employment on the last working day (someone else may have recorded that day already). */
export async function endFor(
  s: ScopedSession,
  row: Pick<ExitCaseRow, 'employmentId' | 'reason'>,
  lastDay: string,
): Promise<void> {
  const job = await employmentRow(s, row.employmentId);
  if (job.continuedByEmploymentId) throw new ConflictError('errors.offboarding.movedSeat');
  if (job.endDate !== lastDay) {
    try {
      await endEmployment(orgSession(s), row.employmentId, {
        endDate: lastDay,
        reason: EXIT_END_REASON,
      });
    } catch (error) {
      translateRefusal(error);
    }
  }
  await writeTypedExit(s, row.employmentId, lastDay);
}

/**
 * Takes back the end an exit recorded. What the settlement recorded is put back by cancelling the
 * settlement, which callers do first; an end written by anyone else is refused, never overwritten.
 */
export async function reopenFor(
  s: ScopedSession,
  row: Pick<ExitCaseRow, 'employmentId'>,
  lastDay: string,
): Promise<void> {
  const job = await employmentRow(s, row.employmentId);
  if (job.endDate === null) return;
  if (job.endDate !== lastDay) throw new ConflictError('errors.offboarding.endChanged');
  try {
    await reopenEmployment(orgSession(s), row.employmentId, {
      endDate: lastDay,
      endReason: EXIT_END_REASON,
    });
  } catch (error) {
    translateRefusal(error);
  }
}

export function forSettlement(row: ExitCaseRow, lastDay: string, release: Release) {
  return noticeSummary({
    reason: row.reason,
    noticeStart: row.noticeStart,
    requiredDays: row.noticeRequiredDays,
    lastDay,
    release,
    unserved: row.noticeUnserved,
  }).forSettlement;
}

/**
 * Opens the settlement with what the case knows. A refusal does not stop the approval: the case
 * keeps the code and shows it, and HR opens it again from the case once the cause is fixed. A
 * settlement payroll already opened for this employment is linked, not doubled.
 */
export async function settleFor(
  s: ScopedSession,
  row: ExitCaseRow,
  lastDay: string,
  release: Release,
): Promise<ExitCaseRow> {
  const [existing] = await trustedSession(s)
    .tx.select({ id: settlements.id, lastWorkingDay: settlements.lastWorkingDay })
    .from(settlements)
    .where(
      and(
        eq(settlements.orgId, s.actor.orgId),
        eq(settlements.employmentId, row.employmentId),
        ne(settlements.status, 'cancelled'),
      ),
    );
  if (existing && existing.lastWorkingDay === lastDay)
    return updateCase(s, row, { settlementId: existing.id, settlementProblem: null });
  const notice = forSettlement(row, lastDay, release);
  await s.tx.execute(sql`savepoint offboarding_open_settlement`);
  try {
    const opened = await openSettlement(delegated(s, ['settlements.settlement.open']), {
      personId: row.personId,
      employmentId: row.employmentId,
      lastWorkingDay: lastDay,
      reason: row.reason as SeparationReason,
      noticeServedDays: notice.noticeServedDays,
      noticeRequiredDays: notice.noticeRequiredDays,
    });
    await s.tx.execute(sql`release savepoint offboarding_open_settlement`);
    return updateCase(s, row, { settlementId: opened.id, settlementProblem: null });
  } catch (error) {
    await s.tx.execute(sql`rollback to savepoint offboarding_open_settlement`);
    const code = error instanceof DomainError ? error.code : 'errors.offboarding.settlementFailed';
    return updateCase(s, row, { settlementId: null, settlementProblem: code.slice(0, 120) });
  }
}

/** Cancels the case's draft settlement (a withdrawal or a new last working day). */
export async function cancelSettlementFor(
  s: ScopedSession,
  row: ExitCaseRow,
  why: string,
): Promise<void> {
  const settlement = await settlementOf(s, row.settlementId);
  if (!settlement || settlement.status === 'cancelled') return;
  if (settlement.status !== 'draft') throw new ConflictError('errors.offboarding.settlementMoved');
  try {
    await cancelSettlement(delegated(s, ['settlements.settlement.prepare']), {
      id: settlement.id,
      reason: why,
    });
  } catch (error) {
    translateRefusal(error);
  }
}

/** Copies the checklist in force into the case (the assets item stays live, never copied). */
export async function createChecklist(
  s: ScopedSession,
  row: ExitCaseRow,
  asOf: string,
): Promise<void> {
  const policy = await policyOn(s, asOf);
  const items = policy.checklist.filter((i) => i.key !== ASSETS_ITEM && i.signOff);
  if (items.length === 0) return;
  await trustedSession(s)
    .tx.insert(exitClearanceItems)
    .values(
      items.map((item) => ({
        orgId: s.actor.orgId,
        caseId: row.id,
        personId: row.personId,
        itemKey: item.key,
        department: item.department,
        label: item.label,
        permission: item.signOff!,
        sortOrder: item.order,
        legalEntityId: row.legalEntityId,
        departmentId: row.departmentId,
      })),
    )
    .onConflictDoNothing();
}

/** True when a locked or paid payroll run holds this person for `from` or a later day. */
export async function payrollClosed(
  s: ScopedSession,
  personId: string,
  from: string,
): Promise<boolean> {
  const [locked] = await trustedSession(s)
    .tx.select({ id: payrollRuns.id })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        eq(payrollRunPeople.personId, personId),
        inArray(payrollRuns.status, ['locked', 'paid']),
        gte(payrollRuns.periodTo, from),
      ),
    )
    .limit(1);
  return Boolean(locked);
}

/**
 * What would stop the employment end of a case being taken back or moved to `newLastDay` (null =
 * a withdrawal), read without changing anything, so the person asking is told at once: the
 * settlement is beyond a draft, payroll already locked or paid a month the change touches, the seat
 * was filled after the last working day, or the position is closed.
 */
export async function reversalProblem(
  s: ScopedSession,
  row: ExitCaseRow,
  newLastDay: string | null,
): Promise<string | null> {
  const lastDay = row.approvedLastDay!;
  const settlement = await settlementOf(s, row.settlementId);
  if (settlement && !['draft', 'cancelled'].includes(settlement.status))
    return 'errors.offboarding.settlementMoved';
  const from = newLastDay && newLastDay < lastDay ? newLastDay : lastDay;
  const t = trustedSession(s);
  if (await payrollClosed(s, row.personId, from)) return 'errors.offboarding.payrollLocked';
  // Withdrawn, or moved later: the seat must still be free after the present last working day.
  if (newLastDay === null || newLastDay > lastDay) {
    const job = await employmentRow(s, row.employmentId);
    if (job.endDate === null) return null;
    const [later] = await t.tx
      .select({ id: employments.id })
      .from(employments)
      .where(
        and(
          eq(employments.orgId, s.actor.orgId),
          eq(employments.positionId, job.positionId),
          ne(employments.id, job.id),
          gt(employments.startDate, lastDay),
        ),
      )
      .limit(1);
    if (later) return 'errors.offboarding.seatTaken';
    const [closed] = await t.tx
      .select({ id: positionVersions.id })
      .from(positionVersions)
      .where(
        and(
          eq(positionVersions.positionId, job.positionId),
          eq(positionVersions.status, 'closed'),
          sql`${positionVersions.effectiveTo} is null`,
        ),
      )
      .limit(1);
    if (closed) return 'errors.offboarding.positionClosed';
  }
  return null;
}

export function assertReversible(problem: string | null): void {
  if (problem) throw new ConflictError(problem);
}

export { ValidationError };

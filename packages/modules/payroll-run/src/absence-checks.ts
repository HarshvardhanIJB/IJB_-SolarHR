import { and, desc, eq, gte, inArray, lt, lte, ne } from '@solarhr/db/orm';
import {
  absenceCases,
  absencePayChoices,
  leaveRequests,
  payrollRunPeople,
  payrollRuns,
  periodClosePeriods,
  settlements,
  ABSENCE_CLOSED_STAGES,
  ABSENCE_LIVE_STAGES,
} from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import { dailyRecords } from '@solarhr/module-attendance';
import { lossOfPay, unrecordedDays } from '@solarhr/module-leave';
import { delegated, today } from './context';
import type { RunPersonRow, RunRow } from './gather';
import { addDays } from '@solarhr/rules';
import { addMonths, monthOf, payPeriodOf } from './pure';

/*
 * A person with an open case of absence without notice is not paid by default either way: the run is
 * blocked until a choice for the pay month is approved, to pay the days worked (every absent day
 * recorded as loss of pay) or to leave them out (paid later). Neither forfeits anything. A month
 * with no day worked can only be left out, and pay held for them is released from the hold first: a
 * held month would block their settlement.
 *
 * Days they worked in a month that was run without them stay owed however the case ends: every later
 * run names them until a run or their settlement has paid that month.
 */

export type AbsenceCheckKey =
  | 'absence_pay_choice'
  | 'absence_pay_waiting'
  | 'absence_days_undecided'
  | 'absence_leave_out'
  | 'absence_held';

export interface AbsenceFinding {
  key: AbsenceCheckKey;
  personId: string;
  caseId: string;
  /** The days with no record, where that is what blocks. */
  days?: string[];
}

export async function absenceFindings(
  s: ScopedSession,
  run: Pick<RunRow, 'periodFrom' | 'periodTo' | 'attendancePeriodId'>,
  rows: readonly RunPersonRow[],
): Promise<AbsenceFinding[]> {
  const paid = rows.filter((r) => r.state !== 'excluded' && r.mode === 'full');
  const cases = await liveCases(s, run, paid);
  if (cases.length === 0) return [];
  const choices = await s.tx
    .select()
    .from(absencePayChoices)
    .where(
      and(
        eq(absencePayChoices.orgId, s.actor.orgId),
        inArray(
          absencePayChoices.caseId,
          cases.map((c) => c.id),
        ),
        eq(absencePayChoices.month, run.periodFrom),
        inArray(absencePayChoices.status, ['pending', 'approved']),
      ),
    );
  const window = await deductedDays(s, run);
  const yesterday = addDays(await today(s), -1);
  const out: AbsenceFinding[] = [];
  for (const c of cases) {
    const row = paid.find((r) => r.personId === c.personId)!;
    const found = (key: AbsenceCheckKey, days?: string[]) =>
      out.push({ key, personId: c.personId, caseId: c.id, ...(days ? { days } : {}) });
    const mine = choices.filter((x) => x.caseId === c.id);
    const choice = mine.find((x) => x.status === 'approved')?.choice;
    if (row.state === 'held') found('absence_held');
    // A change waiting to be approved holds the run too: it must not be overtaken.
    else if (mine.some((x) => x.status === 'pending')) found('absence_pay_waiting');
    else if (c.lastAttendedOn < run.periodFrom || choice === 'leave_out')
      found('absence_leave_out');
    else if (!choice) found('absence_pay_choice');
    else {
      // The days this run takes loss of pay from, both ends, and no others.
      const from = c.absentFrom > window.from ? c.absentFrom : window.from;
      const unknown = await unrecordedDays(
        delegated(s, ['attendance.record.read']),
        c.personId,
        from,
        window.to < yesterday ? window.to : yesterday,
      );
      if (unknown.length > 0) found('absence_days_undecided', unknown);
      else if (await undecidedDays(s, c.personId, from, window.to)) found('absence_days_undecided');
    }
  }
  return out;
}

/** Asked again at lock: whatever blocked the send blocks it, however the run got this far. */
export async function assertNoAbsenceBlock(
  s: ScopedSession,
  run: Pick<RunRow, 'periodFrom' | 'periodTo' | 'kind' | 'attendancePeriodId'>,
  rows: readonly RunPersonRow[],
): Promise<void> {
  if (run.kind === 'off_cycle') return;
  if ((await absenceFindings(s, run, rows)).length > 0)
    throw new ConflictError('errors.payrollRun.absenceBlocking');
}

/**
 * What the open absence cases and approved pay choices say of each person the run pays: part of the
 * run's fingerprint, so that a case opened or a choice approved after computing makes it stale.
 */
export async function absenceMarkers(
  s: ScopedSession,
  run: Pick<RunRow, 'periodFrom' | 'periodTo' | 'kind'>,
  rows: readonly RunPersonRow[],
): Promise<Record<string, string>> {
  if (run.kind === 'off_cycle') return {};
  const paid = rows.filter((r) => r.state !== 'excluded' && r.mode === 'full');
  const cases = await liveCases(s, run, paid);
  if (cases.length === 0) return {};
  const choices = await s.tx
    .select()
    .from(absencePayChoices)
    .where(
      and(
        eq(absencePayChoices.orgId, s.actor.orgId),
        inArray(
          absencePayChoices.caseId,
          cases.map((c) => c.id),
        ),
        eq(absencePayChoices.month, run.periodFrom),
        eq(absencePayChoices.status, 'approved'),
      ),
    );
  const out: Record<string, string[]> = {};
  for (const c of cases) {
    const choice = choices.find((x) => x.caseId === c.id);
    (out[c.personId] ??= []).push(`${c.id}:${choice?.id ?? 'none'}`);
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.sort().join(',')]));
}

/** The open cases, begun by the run's end, of the people the run pays. */
async function liveCases(
  s: ScopedSession,
  run: Pick<RunRow, 'periodTo'>,
  paid: readonly RunPersonRow[],
) {
  if (paid.length === 0) return [];
  return s.tx
    .select()
    .from(absenceCases)
    .where(
      and(
        eq(absenceCases.orgId, s.actor.orgId),
        inArray(
          absenceCases.personId,
          paid.map((r) => r.personId),
        ),
        inArray(absenceCases.stage, [...ABSENCE_LIVE_STAGES]),
        lte(absenceCases.absentFrom, run.periodTo),
      ),
    );
}

export interface OwedDays {
  personId: string;
  caseId: string;
  /** First day of the month left unpaid. */
  month: string;
  days: number;
}

const WORKED: readonly string[] = ['present', 'half_day', 'on_duty', 'on_leave'];

/**
 * Months from `from` up to and before `before` (first days of months) that a locked run left the
 * person out of and that no run has paid since. Reads what is stored; the caller checks its own
 * right to ask. The reminder below and the settlement share it.
 */
export async function leftOutMonths(
  s: ScopedSession,
  input: { personId: string; from: string; before: string },
): Promise<string[]> {
  const rows = await s.tx
    .select({
      month: payrollRuns.periodFrom,
      state: payrollRunPeople.state,
      mode: payrollRunPeople.mode,
    })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        eq(payrollRunPeople.personId, input.personId),
        inArray(payrollRuns.status, ['locked', 'paid']),
        ne(payrollRuns.kind, 'off_cycle'),
        gte(payrollRuns.periodFrom, input.from),
        lt(payrollRuns.periodFrom, input.before),
      ),
    );
  const paid = new Set(
    rows.filter((r) => r.mode === 'full' && r.state !== 'excluded').map((r) => r.month),
  );
  return [...new Set(rows.filter((r) => r.state === 'excluded').map((r) => r.month))]
    .filter((month) => !paid.has(month))
    .sort();
}

/**
 * Days worked that are still owed, however the case ended: a month a run left the person out of,
 * named on every later run until a run has paid it, or a settlement approved for a later month has
 * taken it in. The month of the run itself is being paid here.
 */
export async function owedDays(
  s: ScopedSession,
  run: Pick<RunRow, 'periodFrom'>,
  rows: readonly RunPersonRow[],
): Promise<OwedDays[]> {
  if (rows.length === 0) return [];
  const cases = await s.tx
    .select()
    .from(absenceCases)
    .where(
      and(
        eq(absenceCases.orgId, s.actor.orgId),
        inArray(
          absenceCases.personId,
          rows.map((r) => r.personId),
        ),
        inArray(absenceCases.stage, [...ABSENCE_CLOSED_STAGES]),
      ),
    );
  const out: OwedDays[] = [];
  for (const c of cases) {
    const ended = c.closedOn ?? c.outcomeOn ?? c.absentFrom;
    const months = await leftOutMonths(s, {
      personId: c.personId,
      from: monthStartOf(c.lastAttendedOn),
      before: `${addMonths(monthOf(ended), 1)}-01`,
    });
    if (months.length === 0) continue;
    const [settled] = await s.tx
      .select({ lastDay: settlements.lastWorkingDay })
      .from(settlements)
      .where(
        and(
          eq(settlements.orgId, s.actor.orgId),
          eq(settlements.employmentId, c.employmentId),
          inArray(settlements.status, ['approved', 'paid']),
        ),
      )
      .orderBy(desc(settlements.lastWorkingDay))
      .limit(1);
    for (const month of months) {
      if (month === run.periodFrom) continue;
      if (settled && monthStartOf(settled.lastDay) >= month) continue;
      if (out.some((o) => o.personId === c.personId && o.month === month)) continue;
      const records = await dailyRecords(delegated(s, ['attendance.record.read']), {
        personIds: [c.personId],
        from: month,
        to: payPeriodOf(monthOf(month)).to,
      });
      const days = records.filter((r) => WORKED.includes(r.status)).length;
      if (days > 0) out.push({ personId: c.personId, caseId: c.id, month, days });
    }
  }
  return out;
}

const monthStartOf = (date: string): string => `${date.slice(0, 7)}-01`;

/**
 * The days whose loss of pay a run takes: its attendance period, which may begin in the month before
 * and end before the month does; the pay month itself where the run reads no period.
 */
async function deductedDays(
  s: ScopedSession,
  run: Pick<RunRow, 'periodFrom' | 'periodTo' | 'attendancePeriodId'>,
): Promise<{ from: string; to: string }> {
  if (run.attendancePeriodId) {
    const [period] = await s.tx
      .select({ from: periodClosePeriods.fromDate, to: periodClosePeriods.toDate })
      .from(periodClosePeriods)
      .where(
        and(
          eq(periodClosePeriods.orgId, s.actor.orgId),
          eq(periodClosePeriods.id, run.attendancePeriodId),
        ),
      );
    if (period) return period;
  }
  return { from: run.periodFrom, to: run.periodTo };
}

/** An absent day of the range with neither approved leave nor a full day of loss of pay. */
async function undecidedDays(
  s: ScopedSession,
  personId: string,
  from: string,
  to: string,
): Promise<boolean> {
  if (to < from) return false;
  const d = delegated(s, ['attendance.record.read', 'leave.export.read']);
  const records = await dailyRecords(d, { personIds: [personId], from, to });
  const absent = records.filter((r) => r.status === 'absent').map((r) => r.workDate);
  if (absent.length === 0) return false;
  const leave = await s.tx
    .select({ from: leaveRequests.fromDate, to: leaveRequests.toDate })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.orgId, s.actor.orgId),
        eq(leaveRequests.personId, personId),
        eq(leaveRequests.status, 'approved'),
        gte(leaveRequests.toDate, from),
        lte(leaveRequests.fromDate, to),
      ),
    );
  const register = await lossOfPay(d, { from, to, personIds: [personId] });
  const lost = new Map<string, number>();
  for (const x of register.days) lost.set(x.workDate, (lost.get(x.workDate) ?? 0) + x.milliDays);
  for (const x of register.reversalsOfDays)
    lost.set(x.originalWorkDate, (lost.get(x.originalWorkDate) ?? 0) - x.milliDays);
  return absent.some(
    (date) => !leave.some((l) => l.from <= date && l.to >= date) && (lost.get(date) ?? 0) < 1000,
  );
}

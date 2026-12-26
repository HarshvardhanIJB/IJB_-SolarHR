import { and, eq, gte, inArray, lte, ne } from '@solarhr/db/orm';
import {
  absenceCases,
  absencePayChoices,
  leaveRequests,
  payrollRunPeople,
  payrollRuns,
  ABSENCE_LIVE_STAGES,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { dailyRecords } from '@solarhr/module-attendance';
import { lossOfPay } from '@solarhr/module-leave';
import { delegated } from './context';
import type { RunPersonRow, RunRow } from './gather';
import { addMonths, monthOf, payPeriodOf } from './pure';

/*
 * A person with an open case of absence without notice is not paid by default either way: the run is
 * blocked until a choice for the pay month is approved, to pay the days worked (every absent day
 * recorded as loss of pay) or to leave them out (paid later). Neither forfeits anything. A month
 * with no day worked can only be left out, and pay held for them is released from the hold first: a
 * held month would block their settlement.
 *
 * Once they are back, days they worked in a month that was run without them stay owed: every later
 * run names them until a run has paid that month.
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
}

export async function absenceFindings(
  s: ScopedSession,
  run: Pick<RunRow, 'periodFrom' | 'periodTo'>,
  rows: readonly RunPersonRow[],
): Promise<AbsenceFinding[]> {
  const paid = rows.filter((r) => r.state !== 'excluded' && r.mode === 'full');
  if (paid.length === 0) return [];
  const cases = await s.tx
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
  const out: AbsenceFinding[] = [];
  for (const c of cases) {
    const row = paid.find((r) => r.personId === c.personId)!;
    const found = (key: AbsenceCheckKey) => out.push({ key, personId: c.personId, caseId: c.id });
    const mine = choices.filter((x) => x.caseId === c.id);
    const choice = mine.find((x) => x.status === 'approved')?.choice;
    if (row.state === 'held') found('absence_held');
    // A change waiting to be approved holds the run too: it must not be overtaken.
    else if (mine.some((x) => x.status === 'pending')) found('absence_pay_waiting');
    else if (c.lastAttendedOn < run.periodFrom || choice === 'leave_out')
      found('absence_leave_out');
    else if (!choice) found('absence_pay_choice');
    else if (await undecidedDays(s, c.personId, c.absentFrom, run)) found('absence_days_undecided');
  }
  return out;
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
 * Months, of people who came back, that a locked run left them out of and no run has paid since,
 * with the days attended or on leave in each. The month of the run itself is being paid here.
 */
export async function owedAfterReturn(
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
        eq(absenceCases.stage, 'returned'),
      ),
    );
  if (cases.length === 0) return [];
  const months = await s.tx
    .select({
      personId: payrollRunPeople.personId,
      month: payrollRuns.periodFrom,
      state: payrollRunPeople.state,
      mode: payrollRunPeople.mode,
    })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        inArray(
          payrollRunPeople.personId,
          cases.map((c) => c.personId),
        ),
        inArray(payrollRuns.status, ['locked', 'paid']),
        ne(payrollRuns.kind, 'off_cycle'),
        gte(payrollRuns.periodFrom, monthStartOf(cases.map((c) => c.absentFrom).sort()[0]!)),
      ),
    );
  const out: OwedDays[] = [];
  for (const c of cases) {
    const until = monthStartOf(c.outcomeOn ?? c.absentFrom);
    for (
      let month = monthStartOf(c.lastAttendedOn);
      month <= until;
      month = `${addMonths(monthOf(month), 1)}-01`
    ) {
      if (month === run.periodFrom) continue;
      const mine = months.filter((m) => m.personId === c.personId && m.month === month);
      const leftOut = mine.some((m) => m.state === 'excluded');
      if (!leftOut || mine.some((m) => m.mode === 'full' && m.state !== 'excluded')) continue;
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

/** An absent day of the month with neither approved leave nor a full day of loss of pay. */
async function undecidedDays(
  s: ScopedSession,
  personId: string,
  absentFrom: string,
  run: Pick<RunRow, 'periodFrom' | 'periodTo'>,
): Promise<boolean> {
  const from = absentFrom > run.periodFrom ? absentFrom : run.periodFrom;
  const d = delegated(s, ['attendance.record.read', 'leave.export.read']);
  const records = await dailyRecords(d, { personIds: [personId], from, to: run.periodTo });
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
        lte(leaveRequests.fromDate, run.periodTo),
      ),
    );
  const register = await lossOfPay(d, { from, to: run.periodTo, personIds: [personId] });
  const lost = new Map<string, number>();
  for (const x of register.days) lost.set(x.workDate, (lost.get(x.workDate) ?? 0) + x.milliDays);
  for (const x of register.reversalsOfDays)
    lost.set(x.originalWorkDate, (lost.get(x.originalWorkDate) ?? 0) - x.milliDays);
  return absent.some(
    (date) => !leave.some((l) => l.from <= date && l.to >= date) && (lost.get(date) ?? 0) < 1000,
  );
}

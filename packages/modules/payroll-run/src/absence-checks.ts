import { and, eq, gte, inArray, lte } from '@solarhr/db/orm';
import { absenceCases, absencePayChoices, leaveRequests, ABSENCE_LIVE_STAGES } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { dailyRecords } from '@solarhr/module-attendance';
import { lossOfPay } from '@solarhr/module-leave';
import { delegated } from './context';
import type { RunPersonRow, RunRow } from './gather';

/*
 * A person with an open case of absence without notice is not paid by default either way: the run is
 * blocked until HR has chosen, for the pay month, to pay the days worked (every absent day recorded
 * as loss of pay) or to leave them out (paid later). Neither forfeits anything. A month with no day
 * worked can only be left out, and pay held for them is released from the hold first: a held month
 * would block their settlement.
 */

export type AbsenceCheckKey =
  'absence_pay_choice' | 'absence_days_undecided' | 'absence_leave_out' | 'absence_held';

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
      ),
    );
  const out: AbsenceFinding[] = [];
  for (const c of cases) {
    const row = paid.find((r) => r.personId === c.personId)!;
    const found = (key: AbsenceCheckKey) => out.push({ key, personId: c.personId, caseId: c.id });
    const choice = choices.find((x) => x.caseId === c.id)?.choice;
    if (row.state === 'held') found('absence_held');
    else if (c.lastAttendedOn < run.periodFrom || choice === 'leave_out')
      found('absence_leave_out');
    else if (!choice) found('absence_pay_choice');
    else if (await undecidedDays(s, c.personId, c.absentFrom, run)) found('absence_days_undecided');
  }
  return out;
}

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

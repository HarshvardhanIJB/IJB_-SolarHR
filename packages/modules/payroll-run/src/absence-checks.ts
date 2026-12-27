import { and, asc, eq, gte, inArray, lte, ne } from '@solarhr/db/orm';
import {
  absenceCases,
  absencePayChoices,
  leaveRequests,
  payrollRunPeople,
  payrollRuns,
  periodClosePeriods,
  ABSENCE_CLOSED_STAGES,
  ABSENCE_LIVE_STAGES,
} from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import { dailyRecords } from '@solarhr/module-attendance';
import { lossOfPay, unrecordedDays } from '@solarhr/module-leave';
import { delegated, today } from './context';
import type { RunPersonRow, RunRow } from './gather';
import { addDays } from '@solarhr/rules';
import { monthOf, payPeriodOf } from './pure';

/*
 * A person with an open case of absence without notice is not paid by default either way: the run is
 * blocked until a choice for the pay month is approved, to pay the days worked (every absent day
 * recorded as loss of pay) or to leave them out (paid later). Neither forfeits anything. A month
 * with no day worked can only be left out, and pay held for them is released from the hold first: a
 * held month would block their settlement.
 *
 * A month their approved "leave out" named stays owed however the case ends: every later run names it
 * until a run of that month has paid it.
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

export interface OwedMonth {
  personId: string;
  caseId: string;
  /** First day of the pay month. */
  month: string;
  /** Days attended or on leave in the attendance period the month's run reads. */
  days: number;
  /** Passed working days of that period with no record: what is owed is not known. */
  unknown: number;
}

const WORKED: readonly string[] = ['present', 'half_day', 'on_duty', 'on_leave'];

/**
 * What is owed after an absence: the months the case's own approved "leave out" named, that no
 * locked run has paid the person for since. Only a pay run of the month settles one (a
 * supplementary run, once the case is closed). A month with days nothing is known of is owed as
 * unknown, never dropped. The pay run's reminder and the final settlement's block share this; the
 * caller checks its own right to ask.
 */
async function owedOfCases(
  s: ScopedSession,
  cases: readonly { id: string; personId: string; legalEntityId: string | null }[],
): Promise<OwedMonth[]> {
  if (cases.length === 0) return [];
  const leftOut = await s.tx
    .select({ caseId: absencePayChoices.caseId, month: absencePayChoices.month })
    .from(absencePayChoices)
    .where(
      and(
        eq(absencePayChoices.orgId, s.actor.orgId),
        inArray(
          absencePayChoices.caseId,
          cases.map((c) => c.id),
        ),
        eq(absencePayChoices.status, 'approved'),
        eq(absencePayChoices.choice, 'leave_out'),
      ),
    )
    .orderBy(asc(absencePayChoices.month));
  const yesterday = addDays(await today(s), -1);
  const attendance = delegated(s, ['attendance.record.read']);
  const out: OwedMonth[] = [];
  for (const choice of leftOut) {
    const c = cases.find((x) => x.id === choice.caseId)!;
    if (out.some((o) => o.personId === c.personId && o.month === choice.month)) continue;
    const [paid] = await s.tx
      .select({ id: payrollRunPeople.id })
      .from(payrollRunPeople)
      .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
      .where(
        and(
          eq(payrollRunPeople.orgId, s.actor.orgId),
          eq(payrollRunPeople.personId, c.personId),
          eq(payrollRuns.periodFrom, choice.month),
          inArray(payrollRuns.status, ['locked', 'paid']),
          eq(payrollRunPeople.mode, 'full'),
          ne(payrollRunPeople.state, 'excluded'),
        ),
      )
      .limit(1);
    if (paid) continue;
    const window = await monthWindow(s, c, choice.month);
    const to = window.to < yesterday ? window.to : yesterday;
    if (to < window.from) continue;
    const records = await dailyRecords(attendance, {
      personIds: [c.personId],
      from: window.from,
      to,
    });
    const days = records.filter((r) => WORKED.includes(r.status)).length;
    const unknown = (await unrecordedDays(attendance, c.personId, window.from, to)).length;
    if (days > 0 || unknown > 0)
      out.push({ personId: c.personId, caseId: c.id, month: choice.month, days, unknown });
  }
  return out;
}

/**
 * The attendance period the run of a month reads for the person: that of the run they are in, else
 * of any run of their company for the month, else (no run made yet) the calendar month.
 */
export async function monthWindow(
  s: ScopedSession,
  of: { personId: string; legalEntityId: string | null },
  month: string,
): Promise<{ from: string; to: string }> {
  const runs = await s.tx
    .select({
      personId: payrollRunPeople.personId,
      from: periodClosePeriods.fromDate,
      to: periodClosePeriods.toDate,
    })
    .from(payrollRuns)
    .innerJoin(periodClosePeriods, eq(periodClosePeriods.id, payrollRuns.attendancePeriodId))
    .leftJoin(
      payrollRunPeople,
      and(eq(payrollRunPeople.runId, payrollRuns.id), eq(payrollRunPeople.personId, of.personId)),
    )
    .where(
      and(
        eq(payrollRuns.orgId, s.actor.orgId),
        eq(payrollRuns.periodFrom, month),
        ne(payrollRuns.status, 'cancelled'),
        ne(payrollRuns.kind, 'off_cycle'),
        ...(of.legalEntityId ? [eq(payrollRuns.legalEntityId, of.legalEntityId)] : []),
      ),
    );
  const found = runs.find((r) => r.personId === of.personId) ?? runs[0];
  if (found) return { from: found.from, to: found.to };
  return { from: month, to: payPeriodOf(monthOf(month)).to };
}

/** Owed months of an employment before a month: what a final settlement waits for. */
export async function owedAfterAbsence(
  s: ScopedSession,
  input: { employmentId: string; before: string },
): Promise<OwedMonth[]> {
  const cases = await s.tx
    .select()
    .from(absenceCases)
    .where(
      and(eq(absenceCases.orgId, s.actor.orgId), eq(absenceCases.employmentId, input.employmentId)),
    );
  return (await owedOfCases(s, cases)).filter((o) => o.month < input.before);
}

/**
 * Owed months of the people of a run whose case is closed, however it ended: named until a run has
 * paid them. The month of this run, for someone it pays in full, is being paid here.
 */
export async function owedDays(
  s: ScopedSession,
  run: Pick<RunRow, 'periodFrom'>,
  rows: readonly RunPersonRow[],
): Promise<OwedMonth[]> {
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
  const paying = new Set(
    rows.filter((r) => r.state !== 'excluded' && r.mode === 'full').map((r) => r.personId),
  );
  return (await owedOfCases(s, cases)).filter(
    (o) => !(o.month === run.periodFrom && paying.has(o.personId)),
  );
}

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

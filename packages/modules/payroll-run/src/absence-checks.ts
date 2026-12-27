import { and, asc, desc, eq, gte, inArray, lte, ne, or } from '@solarhr/db/orm';
import {
  absenceCases,
  absencePayChoices,
  employments,
  leaveRequests,
  payrollRunPeople,
  payrollRuns,
  periodClosePeriods,
  ABSENCE_LIVE_STAGES,
  type AbsenceCaseRow,
} from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import { dailyRecords } from '@solarhr/module-attendance';
import { lossOfPay, unrecordedDays } from '@solarhr/module-leave';
import { delegated, today } from './context';
import { attendancePeriodOf, payGroupOfPerson, type RunPersonRow, type RunRow } from './gather';
import { addDays } from '@solarhr/rules';
import { monthOf, payPeriodOf } from './pure';

/*
 * A person with an open case of absence without notice is not paid by default either way: the run is
 * blocked until a choice for the pay month is approved, to pay the days worked (every absent day
 * recorded as loss of pay) or to leave them out (paid later). Neither forfeits anything. A month
 * with no day worked can only be left out, and pay held for them is released from the hold first: a
 * held month would block their settlement.
 *
 * A month of the absence that no run has paid stays owed, whatever was chosen: see `owedOfCases`.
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
  /** Days of the month or of its attendance period there is something to pay for. */
  days: number;
  /** Passed working days of either with no record: what is owed is not known. */
  unknown: number;
}

const WORKED: readonly string[] = ['present', 'half_day', 'on_duty', 'on_leave'];
const OFF: readonly string[] = ['weekly_off', 'holiday'];

/**
 * What is owed after an absence, as a fact of the records: a month of the case's span that no locked
 * run holds a full row for, unless every day of the calendar month and of the attendance period its
 * run reads is known to be without pay. A day with no record makes it not known. What HR chose, and
 * who left the person out of a run, do not enter into it. The span runs from the month of the first
 * absent day to the month the case closed (today's for an open one), and stops short of the month
 * the employment ends in, which the final settlement pays. The run's warning, the case's screens and
 * the settlement's block all ask here; the caller checks its own right to ask.
 */
export async function owedOfCases(
  s: ScopedSession,
  cases: readonly AbsenceCaseRow[],
): Promise<OwedMonth[]> {
  if (cases.length === 0) return [];
  const employmentIds = [...new Set(cases.map((c) => c.employmentId))];
  const jobs = new Map(
    (
      await s.tx
        .select({ id: employments.id, from: employments.startDate, to: employments.endDate })
        .from(employments)
        .where(and(eq(employments.orgId, s.actor.orgId), inArray(employments.id, employmentIds)))
    ).map((e) => [e.id, e]),
  );
  // Only a locked run with a full row pays a month.
  const paid = new Set(
    (
      await s.tx
        .select({ employmentId: payrollRunPeople.employmentId, month: payrollRuns.periodFrom })
        .from(payrollRunPeople)
        .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
        .where(
          and(
            eq(payrollRunPeople.orgId, s.actor.orgId),
            inArray(payrollRunPeople.employmentId, employmentIds),
            inArray(payrollRuns.status, ['locked', 'paid']),
            eq(payrollRunPeople.mode, 'full'),
            ne(payrollRunPeople.state, 'excluded'),
          ),
        )
    ).map((r) => `${r.employmentId}|${r.month}`),
  );
  const now = await today(s);
  const d = delegated(s, ['attendance.record.read', 'leave.export.read']);
  const out: OwedMonth[] = [];
  const seen = new Set<string>();
  for (const c of cases) {
    const job = jobs.get(c.employmentId);
    if (!job) continue;
    const until = c.closedOn ?? now;
    // Pay months are named by their first day.
    for (let month = `${monthOf(c.absentFrom)}-01`; month <= until;) {
      const end = payPeriodOf(monthOf(month)).to;
      const next = addDays(end, 1);
      const key = `${c.employmentId}|${month}`;
      if (job.to && month >= `${monthOf(job.to)}-01`) break;
      if (!paid.has(key) && !seen.has(key)) {
        seen.add(key);
        const cycle = await monthWindow(s, c, month);
        let from = cycle.from < month ? cycle.from : month;
        let to = cycle.to > end ? cycle.to : end;
        if (job.from > from) from = job.from;
        if (to >= now) to = addDays(now, -1);
        if (job.to && to > job.to) to = job.to;
        if (from <= to) {
          const days = await daysToPay(d, c.personId, from, to);
          const unknown = (await unrecordedDays(d, c.personId, from, to)).length;
          if (days > 0 || unknown > 0)
            out.push({ personId: c.personId, caseId: c.id, month, days, unknown });
        }
      }
      month = next;
    }
  }
  return out;
}

/** Days attended or on approved leave that are not wholly loss of pay. */
async function daysToPay(
  d: ScopedSession,
  personId: string,
  from: string,
  to: string,
): Promise<number> {
  const records = await dailyRecords(d, { personIds: [personId], from, to });
  const status = new Map(records.map((r) => [r.workDate, r.status as string]));
  const leave = await approvedLeave(d, personId, from, to);
  const lost = await lostDays(d, personId, from, to);
  let days = 0;
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const mark = status.get(date);
    const worked =
      (mark !== undefined && WORKED.includes(mark)) ||
      (!OFF.includes(mark ?? '') && leave.some((l) => l.from <= date && l.to >= date));
    if (worked && (lost.get(date) ?? 0) < 1000) days += 1;
  }
  return days;
}

async function approvedLeave(s: ScopedSession, personId: string, from: string, to: string) {
  return s.tx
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
}

/** Loss of pay standing on each date, in thousandths of a day. */
async function lostDays(
  d: ScopedSession,
  personId: string,
  from: string,
  to: string,
): Promise<Map<string, number>> {
  const register = await lossOfPay(d, { from, to, personIds: [personId] });
  const lost = new Map<string, number>();
  for (const x of register.days) lost.set(x.workDate, (lost.get(x.workDate) ?? 0) + x.milliDays);
  for (const x of register.reversalsOfDays)
    lost.set(x.originalWorkDate, (lost.get(x.originalWorkDate) ?? 0) - x.milliDays);
  return lost;
}

/**
 * The attendance period the run of a month reads for the person: that of a run they are in, else
 * that of their own pay group's cycle, else (no period yet) the calendar month.
 */
export async function monthWindow(
  s: ScopedSession,
  of: { personId: string; legalEntityId: string | null },
  month: string,
): Promise<{ from: string; to: string }> {
  const calendar = { from: month, to: payPeriodOf(monthOf(month)).to };
  const [mine] = await s.tx
    .select({ from: periodClosePeriods.fromDate, to: periodClosePeriods.toDate })
    .from(payrollRuns)
    .innerJoin(periodClosePeriods, eq(periodClosePeriods.id, payrollRuns.attendancePeriodId))
    .innerJoin(
      payrollRunPeople,
      and(eq(payrollRunPeople.runId, payrollRuns.id), eq(payrollRunPeople.personId, of.personId)),
    )
    .where(
      and(
        eq(payrollRuns.orgId, s.actor.orgId),
        eq(payrollRuns.periodFrom, month),
        ne(payrollRuns.status, 'cancelled'),
        ne(payrollRuns.kind, 'off_cycle'),
      ),
    )
    .orderBy(asc(payrollRuns.createdAt))
    .limit(1);
  if (mine) return mine;
  if (!of.legalEntityId) return calendar;
  const input = { legalEntityId: of.legalEntityId, periodFrom: month, periodTo: calendar.to };
  const payGroupId = await payGroupOfPerson(s, { ...input, personId: of.personId });
  if (!payGroupId) return calendar;
  const period = await attendancePeriodOf(s, { ...input, payGroupId });
  return period ? { from: period.fromDate, to: period.toDate } : calendar;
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
    )
    .orderBy(asc(absenceCases.absentFrom));
  return (await owedOfCases(s, cases)).filter((o) => o.month < input.before);
}

/**
 * The owed months a run warns of, up to its own month: of the people in it, and on a regular run
 * also of those of its pay group who are in no later run at all (a leaver). The month of this run,
 * for someone it pays in full, is being paid here.
 */
export async function owedDays(
  s: ScopedSession,
  run: Pick<RunRow, 'periodFrom' | 'kind' | 'legalEntityId' | 'payGroupId'>,
  rows: readonly RunPersonRow[],
): Promise<OwedMonth[]> {
  const inRun = new Set(rows.map((r) => r.personId));
  const mine = inArray(absenceCases.personId, [...inRun]);
  const who =
    run.kind === 'regular' ? or(mine, eq(absenceCases.legalEntityId, run.legalEntityId)) : mine;
  if (run.kind !== 'regular' && inRun.size === 0) return [];
  const all = await s.tx
    .select()
    .from(absenceCases)
    .where(and(eq(absenceCases.orgId, s.actor.orgId), who))
    .orderBy(asc(absenceCases.absentFrom));
  const others = [...new Set(all.map((c) => c.personId).filter((id) => !inRun.has(id)))];
  // Their pay group is that of the latest run they were in; one never in a run is warned of by all.
  const group = new Map<string, string>();
  if (others.length > 0) {
    const history = await s.tx
      .select({ personId: payrollRunPeople.personId, payGroupId: payrollRuns.payGroupId })
      .from(payrollRunPeople)
      .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
      .where(
        and(
          eq(payrollRunPeople.orgId, s.actor.orgId),
          inArray(payrollRunPeople.personId, others),
          ne(payrollRuns.status, 'cancelled'),
        ),
      )
      .orderBy(desc(payrollRuns.periodFrom));
    for (const h of history) if (!group.has(h.personId)) group.set(h.personId, h.payGroupId);
  }
  const cases = all.filter(
    (c) => inRun.has(c.personId) || (group.get(c.personId) ?? run.payGroupId) === run.payGroupId,
  );
  const paying = new Set(
    rows.filter((r) => r.state !== 'excluded' && r.mode === 'full').map((r) => r.personId),
  );
  return (await owedOfCases(s, cases)).filter(
    (o) => o.month <= run.periodFrom && !(o.month === run.periodFrom && paying.has(o.personId)),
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
  const leave = await approvedLeave(s, personId, from, to);
  const lost = await lostDays(d, personId, from, to);
  return absent.some(
    (date) => !leave.some((l) => l.from <= date && l.to >= date) && (lost.get(date) ?? 0) < 1000,
  );
}

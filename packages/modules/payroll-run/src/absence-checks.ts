import { and, asc, desc, eq, gte, inArray, lte, ne, or } from '@solarhr/db/orm';
import {
  absenceCases,
  absencePayChoices,
  employments,
  leaveRequests,
  settlements,
  payrollRunPeople,
  payrollRuns,
  periodClosePeriods,
  ABSENCE_LIVE_STAGES,
  type AbsenceCaseRow,
} from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import { dailyRecords } from '@solarhr/module-attendance';
import { lossOfPay, unrecordedDays } from '@solarhr/module-leave';
import { payableDays } from '@solarhr/module-period-close';
import { delegated, today } from './context';
import { monthsPaidBefore } from './opening-facts';
import {
  attendancePeriodOf,
  closedToLastDay,
  payGroupOfPerson,
  type RunPersonRow,
  type RunRow,
} from './gather';
import { addDays } from '@solarhr/rules';
import { monthOf, payPeriodOf } from './pure';

/*
 * A person with an open case of absence without notice is not paid by default either way: the run is
 * blocked until a choice for the pay month is approved, to pay the days worked (every absent day
 * recorded as loss of pay) or to leave them out (paid later). Neither forfeits anything. A month
 * with no day worked can only be left out, and pay held for them is released from the hold first: a
 * held month would block their settlement.
 *
 * A month of the absence stays owed until a run has paid it, whatever was chosen: see
 * `owedOfCases`.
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

/**
 * Where a month nothing has paid stands: its run is still to be locked; or it was locked without
 * them and the close record gives them days to pay; or what is due cannot be told.
 */
export type OwedState = 'not_run' | 'owed' | 'unknown';

export interface OwedMonth {
  personId: string;
  caseId: string;
  /** First day of the pay month. */
  month: string;
  state: OwedState;
  /** Paid days the close record of the month's attendance period gives them (0 when not known). */
  days: number;
  /**
   * The dates those days are counted over: the attendance period, within the employment. Where the
   * cycle is not the calendar month they are not the pay month's, so a payslip counts others.
   */
  from: string;
  to: string;
  /** Passed days of that period with no attendance record. */
  unknown: number;
  /** Which pay run covers them cannot be told: no pay group of the case's company takes them. */
  noRun: boolean;
}

/**
 * The months of an absence nothing has paid yet. A month is released only when a locked run holds a
 * full row for the person, or when its attendance period is closed and the close record gives them
 * no paid day at all. How many days are paid is the close record's figure, up to the last working
 * day (`closedToLastDay`), never counted here; what
 * HR chose, and who left the person out of a run, do not enter into it. The span runs from the month
 * of the last attended day to the month the case closed (today's for an open one). The month the
 * employment ends in is the final settlement's once there is one, and until then is named like any
 * other; nothing after it is theirs. The run's warning, the case's screens and the settlement's
 * block all ask here; the caller checks its own right to ask.
 */
export async function owedOfCases(
  s: ScopedSession,
  cases: readonly AbsenceCaseRow[],
): Promise<OwedMonth[]> {
  if (cases.length === 0) return [];
  const jobs = await serviceOf(s, [...new Set(cases.map((c) => c.employmentId))]);
  const personIds = [...new Set(cases.map((c) => c.personId))];
  // Only a locked run with a full row pays a month, and only a row of this same service: another
  // job beside it, or one before a rehire, pays its own.
  const paid = new Set(
    (
      await s.tx
        .select({
          employmentId: payrollRunPeople.employmentId,
          continuedBy: employments.continuedByEmploymentId,
          month: payrollRuns.periodFrom,
        })
        .from(payrollRunPeople)
        .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
        .innerJoin(employments, eq(employments.id, payrollRunPeople.employmentId))
        .where(
          and(
            eq(payrollRunPeople.orgId, s.actor.orgId),
            inArray(payrollRunPeople.personId, personIds),
            inArray(payrollRuns.status, ['locked', 'paid']),
            eq(payrollRunPeople.mode, 'full'),
            ne(payrollRunPeople.state, 'excluded'),
          ),
        )
    ).map((r) => `${r.continuedBy ?? r.employmentId}|${r.month}`),
  );
  const settled = new Set(
    (
      await s.tx
        .select({ employmentId: settlements.employmentId })
        .from(settlements)
        .where(
          and(
            eq(settlements.orgId, s.actor.orgId),
            inArray(
              settlements.employmentId,
              [...jobs.values()].map((j) => j.liveId),
            ),
            ne(settlements.status, 'cancelled'),
          ),
        )
    ).map((r) => r.employmentId),
  );
  const now = await today(s);
  // Months the old system paid, by the approved opening figures: no run here is owed for them.
  const before = await monthsPaidBefore(s, {
    personIds,
    from: cases.map((c) => `${monthOf(c.lastAttendedOn)}-01`).sort()[0]!,
    to: now,
  });
  const attendance = delegated(s, ['attendance.record.read']);
  const out: OwedMonth[] = [];
  const seen = new Set<string>();
  for (const c of cases) {
    const job = jobs.get(c.employmentId);
    if (!job) continue;
    const until = c.closedOn ?? now;
    const last = job.to ? `${monthOf(job.to)}-01` : null;
    // Pay months are named by their first day.
    for (let month = `${monthOf(c.lastAttendedOn)}-01`; month <= until;) {
      const next = addDays(payPeriodOf(monthOf(month)).to, 1);
      const key = `${job.liveId}|${month}`;
      if (last && (month > last || (month === last && settled.has(job.liveId)))) break;
      const broughtIn = before.has(`${c.personId}|${c.legalEntityId}|${month}`);
      if (!paid.has(key) && !seen.has(key) && !broughtIn) {
        seen.add(key);
        const record = await monthRecord(s, c, job, month);
        const from = job.from > record.from ? job.from : record.from;
        let to = record.to < now ? record.to : addDays(now, -1);
        if (job.to && job.to < to) to = job.to;
        const unknown =
          from <= to ? (await unrecordedDays(attendance, c.personId, from, to)).length : 0;
        // The close record and attendance can disagree. The record's paid days are employment
        // less loss of pay and take no account of day records; closing fills the missing ones
        // first and locks them, but skips a day with no seat or no grade policy. Where they do,
        // the unknown day wins: the month is not released, and only a pay run of it settles it.
        const nothing = record.paidDaysMilli === 0 && unknown === 0;
        if (!nothing) {
          // What cannot be told is said before "still to be locked", while it can still be put right.
          const state: OwedState =
            record.runLocked === null || unknown > 0
              ? 'unknown'
              : !record.runLocked
                ? 'not_run'
                : record.paidDaysMilli === null
                  ? 'unknown'
                  : 'owed';
          out.push({
            personId: c.personId,
            caseId: c.id,
            month,
            state,
            days: (record.paidDaysMilli ?? 0) / 1000,
            from,
            to: job.to && job.to < record.to ? job.to : record.to,
            unknown,
            noRun: record.runLocked === null,
          });
        }
      }
      month = next;
    }
  }
  return out;
}

interface Service {
  /** The employment row that carries it now (earlier seats are closed rows pointing at it). */
  liveId: string;
  /** The live row and those earlier ones. */
  ids: string[];
  from: string;
  to: string | null;
}

/**
 * The continuous service behind employment rows: a seat move keeps the live row and writes the old
 * seat as a closed row pointing at it, so the end that counts is the live row's.
 */
async function serviceOf(
  s: ScopedSession,
  employmentIds: readonly string[],
): Promise<Map<string, Service>> {
  const columns = {
    id: employments.id,
    from: employments.startDate,
    to: employments.endDate,
    continuedBy: employments.continuedByEmploymentId,
  };
  const asked = await s.tx
    .select(columns)
    .from(employments)
    .where(and(eq(employments.orgId, s.actor.orgId), inArray(employments.id, [...employmentIds])));
  const liveIds = [...new Set(asked.map((e) => e.continuedBy ?? e.id))];
  if (liveIds.length === 0) return new Map();
  const chain = await s.tx
    .select(columns)
    .from(employments)
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        or(inArray(employments.id, liveIds), inArray(employments.continuedByEmploymentId, liveIds)),
      ),
    );
  return new Map(
    asked.map((e) => {
      const liveId = e.continuedBy ?? e.id;
      const rows = chain.filter((r) => r.id === liveId || r.continuedBy === liveId);
      return [
        e.id,
        {
          liveId,
          ids: rows.map((r) => r.id),
          from: rows.map((r) => r.from).sort()[0] ?? e.from,
          to: rows.find((r) => r.id === liveId)?.to ?? null,
        },
      ];
    }),
  );
}

/**
 * What the pay side says of one person's month: the attendance period it reads, the paid days its
 * close record gives them (null: not closed, or not in it), and whether their regular run is locked.
 */
async function monthRecord(
  s: ScopedSession,
  of: { personId: string; legalEntityId: string | null },
  job: Pick<Service, 'liveId' | 'ids' | 'to'>,
  month: string,
): Promise<{
  from: string;
  to: string;
  paidDaysMilli: number | null;
  /** Null: there is no telling which pay run covers them. */
  runLocked: boolean | null;
}> {
  const calendar = { from: month, to: payPeriodOf(monthOf(month)).to };
  const columns = { status: payrollRuns.status, periodId: payrollRuns.attendancePeriodId };
  const regular = and(
    eq(payrollRuns.orgId, s.actor.orgId),
    eq(payrollRuns.periodFrom, month),
    eq(payrollRuns.kind, 'regular'),
    ne(payrollRuns.status, 'cancelled'),
  );
  // The regular run that has this employment in it, else that of its pay group.
  let runs = await s.tx
    .select(columns)
    .from(payrollRuns)
    .innerJoin(
      payrollRunPeople,
      and(
        eq(payrollRunPeople.runId, payrollRuns.id),
        inArray(payrollRunPeople.employmentId, job.ids),
      ),
    )
    .where(regular);
  const input = of.legalEntityId
    ? { legalEntityId: of.legalEntityId, periodFrom: month, periodTo: calendar.to }
    : null;
  const payGroupId =
    runs.length === 0 && input
      ? await payGroupOfPerson(s, { ...input, personId: of.personId, employmentId: job.liveId })
      : null;
  const told = runs.length > 0 || !!payGroupId;
  if (payGroupId)
    runs = await s.tx
      .select(columns)
      .from(payrollRuns)
      .where(and(regular, eq(payrollRuns.payGroupId, payGroupId)));
  const locked = runs.find((r) => r.status === 'locked' || r.status === 'paid');
  let periodId = (locked ?? runs[0])?.periodId ?? null;
  if (!periodId && input && payGroupId)
    periodId = (await attendancePeriodOf(s, { ...input, payGroupId }))?.id ?? null;
  const [period] = periodId
    ? await s.tx
        .select({
          id: periodClosePeriods.id,
          from: periodClosePeriods.fromDate,
          to: periodClosePeriods.toDate,
          status: periodClosePeriods.status,
        })
        .from(periodClosePeriods)
        .where(
          and(eq(periodClosePeriods.orgId, s.actor.orgId), eq(periodClosePeriods.id, periodId)),
        )
    : [];
  let paidDaysMilli: number | null = null;
  if (period?.status === 'closed') {
    // Up to the last working day, as the run that pays the month reads it: a record closed before
    // the end was recorded still counts the days after it.
    const record = await closedToLastDay(
      s,
      await payableDays(delegated(s, ['period.snapshot.read']), {
        periodId: period.id,
        personIds: [of.personId],
      }),
      new Map([[of.personId, job.to]]),
    );
    // A record that starts after this job ended is a later job's: it says nothing of this one.
    const mine = record.people.find((p) => !job.to || p.employedFrom <= job.to);
    paidDaysMilli = mine?.milli.paidDays ?? null;
  }
  return {
    from: period?.from ?? calendar.from,
    to: period?.to ?? calendar.to,
    paidDaysMilli,
    runLocked: told ? !!locked : null,
  };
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
 * The attendance period the run of a month reads for the person: that of a regular run they are in,
 * else that of their own pay group's cycle, else (no period yet) the calendar month.
 */
export async function monthWindow(
  s: ScopedSession,
  of: { personId: string; employmentId: string; legalEntityId: string | null },
  month: string,
): Promise<{ from: string; to: string }> {
  const job = (await serviceOf(s, [of.employmentId])).get(of.employmentId)!;
  const { from, to } = await monthRecord(s, of, job, month);
  return { from, to };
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
      and(
        eq(absenceCases.orgId, s.actor.orgId),
        // A case opened before a seat move sits on the earlier row of the same service.
        inArray(
          absenceCases.employmentId,
          s.tx
            .select({ id: employments.id })
            .from(employments)
            .where(
              or(
                eq(employments.id, input.employmentId),
                eq(employments.continuedByEmploymentId, input.employmentId),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(absenceCases.absentFrom));
  return (await owedOfCases(s, cases)).filter((o) => o.month < input.before);
}

/**
 * The owed months a run warns of, up to its own month: of the people in it; on a regular run also
 * of those of its pay group who are not in it, and of every leaver of its legal entity, whose own
 * pay group may make no more regular runs. The month of this run, for someone it pays in full, is
 * being paid here.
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
  const jobs = await serviceOf(s, [...new Set(all.map((c) => c.employmentId))]);
  const cases = all.filter(
    (c) =>
      inRun.has(c.personId) ||
      !!jobs.get(c.employmentId)?.to ||
      (group.get(c.personId) ?? run.payGroupId) === run.payGroupId,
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

import { countingDutyRequests } from '@solarhr/module-attendance';
import { overtimeClassesOn } from '@solarhr/module-people';
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, ne, gte, lte } from '@solarhr/db/orm';
import {
  approvalRequests,
  attendanceDutyRequests,
  attendanceHolidayClaims,
  people,
  periodCloseOvertime,
  periodCloseOvertimeRuns,
  periodClosePeriods,
  settlementOvertimeOwed,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  defineApprovalEntity,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import {
  loadDirectory,
  policyBook as attendanceBook,
  readGradePolicy,
  type DailyRecord,
} from '@solarhr/module-attendance';
import { personCondition } from '@solarhr/module-people';
import { AUDIT, OVERTIME_ENTITY } from './constants';
import { lockFor } from './locks';
import { now as clockNow } from './clock';
import { can, namesOf, require_, today as orgDate, trustedSession } from './context';
import { periodClosePermissions as p } from './permissions';
import { policyBook, readOvertimeLimit, readOvertimePolicy } from './policy';
import { periodRow, type PeriodRow } from './periods';
import { overtimeResource } from './resources';
import { loadPeriodPeople, loadRecords } from './state';
import { statutoryPeriod } from './statutory-overtime';
import {
  computeOvertime,
  daysWithoutShift,
  flagOvertimeLimit,
  limitWindow,
  needsOvertimeRow,
  recomputedStatus,
  type OvertimeDay,
  type OvertimePolicy,
} from './pure';
import { addDays } from './pure/dates';

/*
 * Overtime (ATT-07). The daily records say how long each person worked against what was expected;
 * the company policy (a rule pack: who is eligible by grade, the minimum, rounding, whether the
 * manager approves) says what counts. The reporting manager approves through the approval engine
 * and the maker cannot approve. The statutory limit per quarter or year is read from the
 * `working_hours` pack to flag a person who goes over; it never changes what is counted. What is
 * handed on is approved hours, never money: the payroll engine prices them with the pack's formula.
 */

export type OvertimeRow = typeof periodCloseOvertime.$inferSelect;
type Opts = { now?: Date };

export interface OvertimeView extends OvertimeRow {
  personName: string;
  payRule: OvertimePayRule;
  periodFrom: string;
  periodTo: string;
  approvalRequestId: string | null;
}

const NO_POLICY: OvertimePolicy = {
  eligible: false,
  minMinutes: 0,
  roundingMinutes: 0,
  roundingMode: 'down',
  needsApproval: false,
  versionIds: [],
};

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

export interface OvertimeRunSummary {
  people: number;
  created: number;
  updated: number;
  unchanged: number;
  submitted: number;
  autoApproved: number;
  /** People in scope with working days that have no shift: nothing can be counted for those days. */
  noShiftPeople: number;
}

/**
 * Works out overtime for the people in scope for a period and sends what needs approval to their
 * reporting managers. Safe to repeat: a row changes only when the days or the policy did, and a
 * decided row whose figures changed goes back to approval. Needs `period.overtime.compute`.
 */
export async function computePeriodOvertime(
  s: ScopedSession,
  input: { periodId: string; personIds?: readonly string[] },
  options: Opts = {},
): Promise<OvertimeRunSummary> {
  const summary = await workOutOvertime(s, input, options);
  // Remember that it was worked out, by whom and when: a run that finds nothing leaves no rows, so
  // without this "no overtime" and "not worked out yet" would look the same.
  await trustedSession(s)
    .tx.insert(periodCloseOvertimeRuns)
    .values({
      orgId: s.actor.orgId,
      periodId: input.periodId,
      ranBy: s.actor.userId,
      ranAt: options.now ?? clockNow(),
      peopleCount: summary.people,
      noShiftPeople: summary.noShiftPeople,
    });
  return summary;
}

async function workOutOvertime(
  s: ScopedSession,
  input: { periodId: string; personIds?: readonly string[] },
  options: Opts,
): Promise<OvertimeRunSummary> {
  require_(s, p['period.overtime.compute']);
  const at = options.now ?? clockNow();
  const t = trustedSession(s);
  const period = await periodRow(s, input.periodId);
  // Two people working out overtime for the same period at once must not both create its rows.
  await lockFor(t, `period_close:overtime:${period.id}`);
  if (period.status === 'closed') throw new ConflictError('errors.periodClose.periodClosed');
  const today = await orgDate(s, at);
  const { people: periodPeople } = await loadPeriodPeople(t, period, today);
  const allowed = new Set(
    (
      await s.tx
        .select({ id: people.id })
        .from(people)
        .where(await personCondition(s, p['period.overtime.compute']))
    ).map((r) => r.id),
  );
  let targets = periodPeople.filter((x) => allowed.has(x.personId));
  if (input.personIds) {
    const wanted = new Set(input.personIds);
    targets = targets.filter((x) => wanted.has(x.personId));
  }
  const summary: OvertimeRunSummary = {
    people: targets.length,
    created: 0,
    updated: 0,
    unchanged: 0,
    submitted: 0,
    autoApproved: 0,
    noShiftPeople: 0,
  };
  if (targets.length === 0) return summary;
  const ids = targets.map((x) => x.personId);
  const records = await loadRecords(t, period, ids, today, at);
  summary.noShiftPeople = targets.filter(
    (x) =>
      daysWithoutShift(
        (records.get(x.personId) ?? []).map((r) => ({
          date: r.workDate,
          dayType: r.dayType,
          noShift: r.flags.includes('no_roster'),
        })),
      ).length > 0,
  ).length;
  const book = await policyBook(s);
  const directory = await loadDirectory(t, ids, period.fromDate, period.toDate);
  // A person's class on the period's first day (a joiner's, on their joining day) decides: exempt
  // earns no overtime; eligible earns it only on days approved beforehand. Unclassed people are
  // counted by their grade's policy, as before.
  const classes = await overtimeClassesOn(t.tx, s.actor.orgId, ids, period.fromDate, {
    periodTo: period.toDate,
  });
  const approvals = await countingDutyRequests(t, ids, period.fromDate, period.toDate);
  const existing = await t.tx
    .select()
    .from(periodCloseOvertime)
    .where(
      and(
        eq(periodCloseOvertime.orgId, s.actor.orgId),
        eq(periodCloseOvertime.periodId, period.id),
        inArray(periodCloseOvertime.personId, ids),
      ),
    );
  const rowOf = new Map(existing.map((r) => [r.personId, r]));
  // What the law gives the eligible, kept beside the company's own count.
  const statutoryBook = await statutoryPeriod(
    t,
    book,
    period,
    ids.filter((id) => classes.get(id)?.overtimeClass === 'eligible'),
    records,
    new Map(targets.map((x) => [x.personId, x.employedTo])),
  );

  for (const person of targets) {
    const recs = records.get(person.personId) ?? [];
    const classed = classes.get(person.personId)?.overtimeClass ?? null;
    const days: OvertimeDay[] = [];
    let raw = 0;
    let counted = 0;
    let needsApproval = false;
    const versionIds = new Set<string>();
    let yearStartMonth: number | null = null;
    for (const r of recs) {
      const policy = readOvertimePolicy(book, r.gradeCode, r.workDate);
      const approved = approvals.get(`${person.personId}|${r.workDate}|overtime`);
      const effective =
        classed === null
          ? (policy ?? NO_POLICY)
          : classed === 'eligible' && policy && approved
            ? { ...policy, eligible: true }
            : NO_POLICY;
      if (policy) {
        policy.versionIds.forEach((v) => versionIds.add(v));
        yearStartMonth = policy.yearStartMonth;
      }
      const result = computeOvertime(
        [
          {
            date: r.workDate,
            dayType: r.dayType as 'working' | 'weekly_off' | 'holiday',
            expectedMinutes: r.expectedMinutes,
            workedMinutes: r.workedMinutes,
            approvedMinutes: classed === null ? undefined : approved?.minutes,
          },
        ],
        effective,
      );
      raw += result.rawMinutes;
      counted += result.countedMinutes;
      days.push(...result.days);
      if (result.countedMinutes > 0 && effective.needsApproval) needsApproval = true;
    }
    const before = rowOf.get(person.personId);
    const work = statutoryBook?.people.get(person.personId)?.figures ?? null;
    // Nothing is recorded for an exempt person: extra hours on a working day earn nothing.
    const needed = needsOvertimeRow({
      rawMinutes: raw,
      statutory: work,
      exempt: classed === 'exempt',
      hasRow: Boolean(before),
    });
    if (!needed) continue;

    // The statutory limit, as a flag.
    const lastDay = recs.length > 0 ? recs[recs.length - 1]!.workDate : period.toDate;
    const seat = directory.seatOf(person.personId, lastDay);
    const stateLimit = readOvertimeLimit(book, period.toDate, seat?.stateCode ?? null);
    // An eligible person is held to the lower of the state's quarterly figure and the central one.
    const central = classed === 'eligible' ? statutoryBook?.rules : undefined;
    const limit = central
      ? {
          window: 'quarter' as const,
          limitMinutes: Math.min(
            central.quarterLimitMinutes,
            (stateLimit?.window === 'quarter' ? stateLimit.limitMinutes : null) ?? Infinity,
          ),
          versionIds: [...central.versionIds, ...(stateLimit?.versionIds ?? [])],
        }
      : stateLimit;
    if (central) yearStartMonth ??= 4;
    let statutory: OvertimeRow['statutory'] = null;
    if (limit && yearStartMonth !== null && limit.window && limit.window !== 'not_seeded') {
      const window = limitWindow(period.toDate, limit.window, yearStartMonth);
      const earlier = await t.tx
        .select({
          minutes: periodCloseOvertime.countedMinutes,
          work: periodCloseOvertime.statutoryWork,
        })
        .from(periodCloseOvertime)
        .innerJoin(periodClosePeriods, eq(periodClosePeriods.id, periodCloseOvertime.periodId))
        .where(
          and(
            eq(periodCloseOvertime.orgId, s.actor.orgId),
            eq(periodCloseOvertime.personId, person.personId),
            ne(periodCloseOvertime.periodId, period.id),
            inArray(periodCloseOvertime.status, ['pending', 'approved']),
            gte(periodClosePeriods.toDate, window.from),
            lte(periodClosePeriods.toDate, window.to),
          ),
        );
      const used =
        earlier.reduce((sum, e) => sum + (e.work?.minutes ?? e.minutes), 0) +
        (work?.minutes ?? counted);
      const flag = flagOvertimeLimit({
        limitMinutes: limit.limitMinutes,
        window: limit.window,
        windowFrom: window.from,
        windowTo: window.to,
        usedMinutes: used,
      });
      statutory = { ...flag, versionIds: [...limit.versionIds] };
    } else if (limit) {
      statutory = {
        limitMinutes: limit.limitMinutes,
        window: limit.window,
        windowFrom: null,
        windowTo: null,
        usedMinutes: counted,
        over: false,
        versionIds: [...limit.versionIds],
      };
    }

    const policyVersionIds = [...versionIds].sort();
    // The statutory figures are beside the company's count, so they never send it back for approval.
    const inputHash = sha(JSON.stringify({ days, counted, raw, needsApproval, policyVersionIds }));
    const requiresApproval = counted > 0 && needsApproval;
    const values = {
      legalEntityId: period.legalEntityId,
      departmentId: null as string | null,
      requiresApproval,
      rawMinutes: raw,
      countedMinutes: counted,
      days,
      statutory,
      statutoryWork: work,
      policyVersionIds,
      inputHash,
    };
    // Statutory hours that change what is paid ask for a rejected month to be decided again.
    const binds = Boolean(work && (work.statutoryFloor || work.statutoryHours));
    const wasRejected = before?.status === 'rejected';
    const decideAgain =
      wasRejected && binds && (before?.statutoryWork?.minutes ?? 0) !== (work?.minutes ?? 0);
    if (before && before.inputHash === inputHash && !decideAgain) {
      // The figures did not move; keep the decision, only the statutory standing may have.
      if (
        JSON.stringify(before.statutory) !== JSON.stringify(statutory) ||
        JSON.stringify(before.statutoryWork) !== JSON.stringify(work)
      ) {
        await t.tx
          .update(periodCloseOvertime)
          .set({ statutory, statutoryWork: work, updatedAt: new Date() })
          .where(eq(periodCloseOvertime.id, before.id));
      }
      summary.unchanged += 1;
      continue;
    }
    const status: OvertimeRow['status'] = recomputedStatus({
      wasRejected,
      requiresApproval,
      countedMinutes: counted,
      bindingStatutoryMinutes: binds ? work!.minutes : 0,
    });
    values.requiresApproval = requiresApproval || (wasRejected && status === 'pending');
    let rowId: string;
    if (before) {
      await t.tx
        .update(periodCloseOvertime)
        .set({
          ...values,
          status,
          decidedAt: status === 'approved' ? at : status === 'rejected' ? before.decidedAt : null,
          updatedAt: new Date(),
        })
        .where(eq(periodCloseOvertime.id, before.id));
      rowId = before.id;
      summary.updated += 1;
      await s.audit({
        action: 'period_close.overtime.recomputed',
        entityType: AUDIT.overtime,
        entityId: rowId,
        before: { status: before.status, countedMinutes: before.countedMinutes },
        after: { status, countedMinutes: counted },
      });
    } else {
      const [created] = await t.tx
        .insert(periodCloseOvertime)
        .values({
          orgId: s.actor.orgId,
          periodId: period.id,
          personId: person.personId,
          status,
          decidedAt: status === 'approved' ? at : null,
          createdBy: s.actor.userId,
          updatedBy: s.actor.userId,
          ...values,
        })
        .returning({ id: periodCloseOvertime.id });
      rowId = created!.id;
      summary.created += 1;
      await s.audit({
        action: 'period_close.overtime.created',
        entityType: AUDIT.overtime,
        entityId: rowId,
        after: { status, countedMinutes: counted, periodId: period.id },
      });
    }
    if (status !== 'pending') {
      if (status === 'approved') summary.autoApproved += 1;
      continue;
    }
    // Needs the reporting manager. A request still open (sent back) is resubmitted by its maker.
    const [open] = await t.tx
      .select({ id: approvalRequests.id, status: approvalRequests.status })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.orgId, s.actor.orgId),
          eq(approvalRequests.entityType, OVERTIME_ENTITY),
          eq(approvalRequests.entityId, rowId),
          inArray(approvalRequests.status, ['pending', 'sent_back']),
        ),
      );
    if (open) continue;
    await submitForApproval(
      s,
      {
        entityType: OVERTIME_ENTITY,
        entityId: rowId,
        // The person is the maker: they cannot approve their own overtime.
        makerId: person.userId ?? s.actor.userId!,
        title: `Overtime, ${period.fromDate} to ${period.toDate}`,
        facts: {
          subjectId: person.personId,
          legalEntityId: period.legalEntityId,
        },
      },
      { now: at },
    );
    summary.submitted += 1;
  }
  return summary;
}

/** Overtime rows in scope, newest period first. Needs `period.overtime.read`. */
export async function listOvertime(
  s: ScopedSession,
  filter: {
    periodId?: string | undefined;
    personId?: string | undefined;
    status?: OvertimeRow['status'][] | undefined;
  } = {},
): Promise<OvertimeView[]> {
  const rows = await s.list(overtimeResource, {
    where: and(
      filter.periodId ? eq(periodCloseOvertime.periodId, filter.periodId) : undefined,
      filter.personId ? eq(periodCloseOvertime.personId, filter.personId) : undefined,
      filter.status ? inArray(periodCloseOvertime.status, filter.status) : undefined,
    ),
    orderBy: [desc(periodCloseOvertime.createdAt)],
    limit: 1000,
  });
  if (rows.length === 0) return [];
  const t = trustedSession(s);
  const names = await namesOf(
    t,
    rows.map((r) => r.personId),
  );
  const periods = await t.tx
    .select()
    .from(periodClosePeriods)
    .where(
      and(
        eq(periodClosePeriods.orgId, s.actor.orgId),
        inArray(periodClosePeriods.id, [...new Set(rows.map((r) => r.periodId))]),
      ),
    );
  const requests = await t.tx
    .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, OVERTIME_ENTITY),
        inArray(
          approvalRequests.entityId,
          rows.map((r) => r.id),
        ),
      ),
    )
    .orderBy(asc(approvalRequests.createdAt));
  const periodBy = new Map(periods.map((x) => [x.id, x]));
  const requestOf = new Map(requests.map((r) => [r.entityId, r.id]));
  return rows
    .map((row) => ({
      ...row,
      personName: names.get(row.personId) ?? '',
      payRule: payRuleOf(row.statutoryWork),
      periodFrom: periodBy.get(row.periodId)?.fromDate ?? '',
      periodTo: periodBy.get(row.periodId)?.toDate ?? '',
      approvalRequestId: requestOf.get(row.id) ?? null,
    }))
    .sort(
      (a, b) =>
        b.periodFrom.localeCompare(a.periodFrom) || a.personName.localeCompare(b.personName),
    );
}

export interface OvertimeStatus {
  /** Somebody has worked overtime out for this period (even if it came to nothing). */
  computed: boolean;
  ranAt: string | null;
  /** The organisation's date of the latest run. */
  ranOn: string | null;
  ranByName: string | null;
  /** People the latest run found with working days without a shift; only shown to people who may work it out. */
  noShiftPeople: number | null;
  canCompute: boolean;
}

/**
 * Whether overtime has been worked out for a period, by whom and when, and how many people had working
 * days without a shift in the latest run. Needs `period.overtime.read`.
 */
export async function overtimeStatus(
  s: ScopedSession,
  input: { periodId: string },
): Promise<OvertimeStatus> {
  require_(s, p['period.overtime.read']);
  const t = trustedSession(s);
  const [run] = await t.tx
    .select()
    .from(periodCloseOvertimeRuns)
    .where(
      and(
        eq(periodCloseOvertimeRuns.orgId, s.actor.orgId),
        eq(periodCloseOvertimeRuns.periodId, input.periodId),
      ),
    )
    .orderBy(desc(periodCloseOvertimeRuns.ranAt), desc(periodCloseOvertimeRuns.id))
    .limit(1);
  const canCompute = can(s, p['period.overtime.compute']);
  if (!run) {
    return {
      computed: false,
      ranAt: null,
      ranOn: null,
      ranByName: null,
      noShiftPeople: null,
      canCompute,
    };
  }
  let ranByName: string | null = null;
  if (run.ranBy) {
    const [who] = await t.tx
      .select({ name: people.fullName })
      .from(people)
      .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, run.ranBy)));
    ranByName = who?.name ?? null;
  }
  return {
    computed: true,
    ranAt: run.ranAt.toISOString(),
    ranOn: await orgDate(s, run.ranAt),
    ranByName,
    noShiftPeople: canCompute ? run.noShiftPeople : null,
    canCompute,
  };
}

/** What approving a month's overtime figures pays under the company's choices; rejecting pays none. */
export type OvertimePayRule = 'company' | 'floor' | 'hours' | 'both';

export function payRuleOf(work: OvertimeRow['statutoryWork']): OvertimePayRule {
  if (!work) return 'company';
  if (work.statutoryFloor && work.statutoryHours) return 'both';
  return work.statutoryFloor ? 'floor' : work.statutoryHours ? 'hours' : 'company';
}

/** What the inbox shows of a month's overtime figures, for a reader of the person's overtime. */
export async function overtimeApprovalFacts(
  s: ScopedSession,
  id: string,
): Promise<{ countedMinutes: number; payRule: OvertimePayRule } | null> {
  const [row] = await s.list(overtimeResource, { where: eq(periodCloseOvertime.id, id), limit: 1 });
  return row ? { countedMinutes: row.countedMinutes, payRule: payRuleOf(row.statutoryWork) } : null;
}

/** Declares the approval entity once, at import. */
export function registerOvertimeApproval(): void {
  const settle = async (
    trusted: ScopedSession,
    entityId: string,
    status: OvertimeRow['status'],
  ): Promise<void> => {
    const [row] = await trusted.tx
      .select()
      .from(periodCloseOvertime)
      .where(
        and(
          eq(periodCloseOvertime.orgId, trusted.actor.orgId),
          eq(periodCloseOvertime.id, entityId),
        ),
      );
    if (!row) throw new NotFoundError();
    const [period] = await trusted.tx
      .select({ status: periodClosePeriods.status })
      .from(periodClosePeriods)
      .where(eq(periodClosePeriods.id, row.periodId));
    // A closed period is frozen: the decision rolls back.
    if (period?.status === 'closed') throw new ConflictError('errors.periodClose.periodClosed');
    await trusted.update(overtimeResource, entityId, { status, decidedAt: new Date() });
  };
  defineApprovalEntity({
    entityType: OVERTIME_ENTITY,
    subject: 'person',
    readPermission: p['period.overtime.read'],
    onApproved: ({ trusted, request }) => settle(trusted, request.entityId, 'approved'),
    onRejected: ({ trusted, request }) => settle(trusted, request.entityId, 'rejected'),
    onSentBack: async () => undefined,
    onWithdrawn: ({ trusted, request }) => settle(trusted, request.entityId, 'withdrawn'),
  });
}

/**
 * An approval for extra work arrived for a day: in an open period whose overtime has been worked out,
 * the person's is worked out again, so hours approved late are neither missed nor left undecided.
 */
export async function reworkOvertimeFor(
  s: ScopedSession,
  input: { personId: string; date: string },
  options: { now: Date },
): Promise<void> {
  const periods = await s.tx
    .selectDistinct({ id: periodClosePeriods.id })
    .from(periodClosePeriods)
    .innerJoin(periodCloseOvertimeRuns, eq(periodCloseOvertimeRuns.periodId, periodClosePeriods.id))
    .where(
      and(
        eq(periodClosePeriods.orgId, s.actor.orgId),
        ne(periodClosePeriods.status, 'closed'),
        // A week that starts in one period ends in the next: that one is worked out again too.
        lte(periodClosePeriods.fromDate, addDays(input.date, 6)),
        gte(periodClosePeriods.toDate, input.date),
      ),
    );
  for (const period of periods)
    await workOutOvertime(s, { periodId: period.id, personIds: [input.personId] }, options);
}

/** Why approved extra work gave nothing. */
export type UncountedReason =
  | 'one_approver'
  | 'began_first'
  | 'no_claim'
  | 'not_worked'
  | 'not_worked_over'
  | 'below_minimum'
  | 'not_payable'
  | 'no_policy'
  | 'exempt';

export interface Uncounted {
  personId: string;
  date: string;
  kind: 'overtime' | 'off_day';
  reason: UncountedReason;
}

/**
 * Approved requests for days now past that gave nothing: an off day with no holiday-work claim, or
 * overtime that counted no minutes. Whatever the cause, including one found only after the approval
 * (the claim route missing on the night it would have been raised), it is listed with the reason.
 */
export async function approvedUncounted(
  t: ScopedSession,
  period: { fromDate: string; toDate: string },
  records: Awaited<ReturnType<typeof loadRecords>>,
  today: string,
): Promise<Uncounted[]> {
  const orgId = t.actor.orgId;
  const ids = [...records.keys()];
  if (ids.length === 0) return [];
  const approved = (
    await t.tx
      .select({
        id: attendanceDutyRequests.id,
        personId: attendanceDutyRequests.personId,
        date: attendanceDutyRequests.workDate,
        kind: attendanceDutyRequests.kind,
        late: attendanceDutyRequests.late,
      })
      .from(attendanceDutyRequests)
      .where(
        and(
          eq(attendanceDutyRequests.orgId, orgId),
          inArray(attendanceDutyRequests.personId, ids),
          eq(attendanceDutyRequests.status, 'approved'),
          gte(attendanceDutyRequests.workDate, period.fromDate),
          lte(attendanceDutyRequests.workDate, period.toDate),
        ),
      )
      .orderBy(attendanceDutyRequests.workDate)
  ).filter((r) => r.date < today);
  if (approved.length === 0) return [];
  const counting = await countingDutyRequests(t, ids, period.fromDate, period.toDate);
  const claimed = new Set(
    (
      await t.tx
        .select({
          personId: attendanceHolidayClaims.personId,
          date: attendanceHolidayClaims.workDate,
        })
        .from(attendanceHolidayClaims)
        .where(
          and(
            eq(attendanceHolidayClaims.orgId, orgId),
            inArray(attendanceHolidayClaims.personId, ids),
            gte(attendanceHolidayClaims.workDate, period.fromDate),
            lte(attendanceHolidayClaims.workDate, period.toDate),
          ),
        )
    ).map((c) => `${c.personId}|${c.date}`),
  );
  const classes = await overtimeClassesOn(t.tx, orgId, ids, period.fromDate, {
    periodTo: period.toDate,
  });
  const overtimeBook = await policyBook(t);
  const gradeBook = await attendanceBook(t);
  const found: Uncounted[] = [];
  for (const request of approved) {
    const kind = request.kind as Uncounted['kind'];
    const key = `${request.personId}|${request.date}`;
    const day = records.get(request.personId)?.find((r) => r.workDate === request.date);
    const classed = classes.get(request.personId)?.overtimeClass ?? null;
    const approval = counting.get(`${key}|${kind}`);
    const because = (): UncountedReason | null => {
      if (approval?.id !== request.id) return request.late ? 'one_approver' : 'began_first';
      if (kind === 'off_day') {
        if (claimed.has(key)) return null;
        if (!day || day.dayType === 'working' || day.workedMinutes === 0) return 'not_worked';
        const grade = readGradePolicy(gradeBook, day.gradeCode, day.workDate)?.holidayWork;
        if (!grade) return 'no_policy';
        // An exempt person earns comp off whatever the grade says.
        if (grade.outcome === 'none' && classed !== 'exempt') return 'not_payable';
        return day.workedMinutes < grade.minMinutes ? 'below_minimum' : 'no_claim';
      }
      if (!day || day.dayType !== 'working' || day.workedMinutes === 0) return 'not_worked';
      if (classed === 'exempt') return 'exempt';
      const policy = readOvertimePolicy(overtimeBook, day.gradeCode, day.workDate);
      if (!policy) return 'no_policy';
      if (day.workedMinutes <= day.expectedMinutes) return 'not_worked_over';
      if (!classed && !policy.eligible) return 'not_payable';
      const counted = computeOvertime(
        [
          {
            date: day.workDate,
            dayType: 'working',
            expectedMinutes: day.expectedMinutes,
            workedMinutes: day.workedMinutes,
            approvedMinutes: classed ? approval.minutes : undefined,
          },
        ],
        { ...policy, eligible: true },
      ).countedMinutes;
      return counted > 0 ? null : 'below_minimum';
    };
    const reason = because();
    if (reason) found.push({ personId: request.personId, date: request.date, kind, reason });
  }
  return found;
}

/** `approvedUncounted` for the overtime screen: the people the reader works out overtime for. */
export async function overtimeUncounted(
  s: ScopedSession,
  input: { periodId: string },
  options: Opts = {},
): Promise<(Uncounted & { name: string })[]> {
  require_(s, p['period.overtime.compute']);
  const at = options.now ?? clockNow();
  const t = trustedSession(s);
  const period = await periodRow(s, input.periodId);
  const today = await orgDate(s, at);
  const { people: periodPeople } = await loadPeriodPeople(t, period, today);
  const allowed = new Set(
    (
      await s.tx
        .select({ id: people.id })
        .from(people)
        .where(await personCondition(s, p['period.overtime.compute']))
    ).map((r) => r.id),
  );
  const ids = periodPeople.map((x) => x.personId).filter((id) => allowed.has(id));
  const records = await loadRecords(t, period, ids, today, at);
  const found = await approvedUncounted(t, period, records, today);
  if (found.length === 0) return [];
  const names = await namesOf(
    t,
    found.map((f) => f.personId),
  );
  return found
    .map((f) => ({ ...f, name: names.get(f.personId) ?? '' }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.date.localeCompare(b.date));
}

/**
 * The fewest minutes over that count as overtime for the caller's grade on a date, or null where no
 * policy says. For the request form: fewer planned minutes count only on a day worked that far over.
 */
export async function myOvertimeMinimum(
  s: ScopedSession,
  input: { date: string },
): Promise<{ minutes: number | null }> {
  if (!s.actor.userId) throw new AccessDeniedError();
  const t = trustedSession(s);
  const [person] = await t.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, s.actor.userId)));
  if (!person) return { minutes: null };
  const directory = await loadDirectory(t, [person.id], input.date, input.date);
  const seat = directory.seatOf(person.id, input.date);
  if (!seat) return { minutes: null };
  const policy = readOvertimePolicy(await policyBook(s), seat.gradeCode, input.date);
  return { minutes: policy?.minMinutes ?? null };
}

/**
 * People whose settlement went ahead without this month's extra work, with an approved day of time
 * over that the month's overtime does not hold (no row, a day worked after it was last worked out, or
 * worked longer since): closed like this, what they are owed for that day would be lost.
 */
export async function owedUncomputed(
  t: ScopedSession,
  state: { period: PeriodRow; records: ReadonlyMap<string, readonly DailyRecord[]> },
): Promise<{ personId: string; date: string }[]> {
  const { period } = state;
  const orgId = t.actor.orgId;
  const owed = await t.tx
    .select({ personId: settlementOvertimeOwed.personId })
    .from(settlementOvertimeOwed)
    .where(
      and(
        eq(settlementOvertimeOwed.orgId, orgId),
        eq(settlementOvertimeOwed.legalEntityId, period.legalEntityId),
        eq(settlementOvertimeOwed.periodFrom, period.fromDate),
        isNull(settlementOvertimeOwed.paidRunId),
      ),
    );
  if (owed.length === 0) return [];
  const waiting = [...new Set(owed.map((o) => o.personId))];
  const kept = new Map(
    (
      await t.tx
        .select({ personId: periodCloseOvertime.personId, days: periodCloseOvertime.days })
        .from(periodCloseOvertime)
        .where(
          and(
            eq(periodCloseOvertime.orgId, orgId),
            eq(periodCloseOvertime.periodId, period.id),
            inArray(periodCloseOvertime.personId, waiting),
          ),
        )
    ).map((r) => [r.personId, r.days]),
  );
  // Only someone eligible for the month gets a row when it is worked out: nobody else is held for.
  const classes = await overtimeClassesOn(t.tx, orgId, waiting, period.fromDate, {
    periodTo: period.toDate,
  });
  const ids = waiting.filter((id) => classes.get(id)?.overtimeClass === 'eligible');
  const approvals = await countingDutyRequests(t, ids, period.fromDate, period.toDate);
  const book = await policyBook(t);
  const found: { personId: string; date: string }[] = [];
  for (const personId of ids) {
    for (const r of state.records.get(personId) ?? []) {
      const approved = approvals.get(`${personId}|${r.workDate}|overtime`);
      const policy = readOvertimePolicy(book, r.gradeCode, r.workDate);
      if (!approved || !policy || r.dayType !== 'working') continue;
      const { rawMinutes, countedMinutes } = computeOvertime(
        [
          {
            date: r.workDate,
            dayType: 'working',
            expectedMinutes: r.expectedMinutes,
            workedMinutes: r.workedMinutes,
            approvedMinutes: approved.minutes,
          },
        ],
        { ...policy, eligible: true },
      );
      const day = kept.get(personId)?.find((d) => d.date === r.workDate);
      if (rawMinutes > 0 && (!day || day.countedMinutes < countedMinutes))
        found.push({ personId, date: r.workDate });
    }
  }
  return found;
}

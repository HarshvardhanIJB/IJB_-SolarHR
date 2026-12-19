import { and, asc, eq, inArray, sql } from '@solarhr/db/orm';
import {
  periodCloseConfirmations,
  periodCloseOvertime,
  periodClosePeriods,
  periodCloseSendBacks,
  periodCloseSignoffs,
} from '@solarhr/db';
import { ConflictError, permissionMatches, type ScopedSession } from '@solarhr/core';
import {
  dailyRecords,
  listHolidayWorkClaims,
  listRegularisations,
  recomputeDays,
  type DailyRecord,
} from '@solarhr/module-attendance';
import { leaveTaken, listLeaveRequests, listLeaveTypes, lossOfPay } from '@solarhr/module-leave';
import { loadSummaries, personCondition, peoplePermissions } from '@solarhr/module-people';
import { positionsAsOf } from '@solarhr/module-org';
import { AUDIT } from './constants';
import { fingerprintRecords } from './fingerprint';
import { now as clockNow } from './clock';
import { today as orgDate } from './context';
import { periodClosePermissions } from './permissions';
import type { PeriodRow } from './periods';
import {
  buildLine,
  eachDate,
  groupProgress,
  minDate,
  nextStatus,
  canMove,
  settleStatus,
  type GroupProgress,
  type Line,
  type LineSeat,
  type PeriodStatus,
} from './pure';

/*
 * What is true about a period right now: who is in it, who confirms whom (read live from seats),
 * each person's daily records and their fingerprints, who has been confirmed, whose confirmation
 * went stale, and what is still unresolved. Every verification screen and the pre-close checks are
 * built from this one state, so they cannot disagree. Everything here runs as the system on the
 * caller's transaction; the services check the caller's permission and scope before using it.
 */

export type MemberState = 'confirmed' | 'stale' | 'unconfirmed';

export interface PeriodPerson {
  personId: string;
  fullName: string;
  employeeCode: string | null;
  title: string | null;
  department: string | null;
  grade: string | null;
  positionId: string | null;
  userId: string | null;
  employedFrom: string;
  /** Last day of employment; null while employed. */
  employedTo: string | null;
}

export interface ConfirmationInfo {
  signoffId: string;
  fingerprint: string;
  groupKey: string;
  kind: 'manager' | 'hr' | 'hr_on_behalf';
  signedBy: string;
  signedAt: Date;
  reason: string | null;
}

export type IssueKind =
  'absence' | 'half_day' | 'regularisation' | 'leave_request' | 'holiday_work' | 'missing_punch';

export interface Issue {
  kind: IssueKind;
  personId: string;
  date: string | null;
  /** Leave request, correction or claim to open. */
  refId?: string;
  /** Flag name or request range, for the screen to word. */
  detail?: string;
}

export interface DaySummary {
  /** Days present, working from home or on duty. */
  present: number;
  halfDays: number;
  absent: number;
  weeklyOffs: number;
  holidays: number;
  /** Days on approved leave. */
  leaveDays: number;
  leaveByType: { code: string; name: string; milliDays: number }[];
  lateMarks: number;
  /** Counted overtime, from the overtime record (0 when none has been worked out). */
  overtimeMinutes: number;
  overtimeStatus: string | null;
}

export interface PeriodState {
  period: PeriodRow;
  today: string;
  /** The period has ended on the organisation's calendar. */
  ended: boolean;
  people: PeriodPerson[];
  personById: Map<string, PeriodPerson>;
  /** Names of every person seen (managers outside the period included). */
  names: Map<string, string>;
  /** Login of every person seen, or null. */
  userIds: Map<string, string | null>;
  line: Line;
  records: Map<string, DailyRecord[]>;
  fingerprints: Map<string, string>;
  confirmations: Map<string, ConfirmationInfo>;
  memberState: Map<string, MemberState>;
  progress: Map<string, GroupProgress>;
  allConfirmed: boolean;
  /** Persons sent back and not confirmed since. */
  sentBack: Set<string>;
}

const asSystem = (t: ScopedSession) => t;

/** The people employed in the period at the legal entity, and the line that confirms them. */
export async function loadPeriodPeople(
  t: ScopedSession,
  period: PeriodRow,
  today: string,
): Promise<{
  people: PeriodPerson[];
  names: Map<string, string>;
  userIds: Map<string, string | null>;
  line: Line;
}> {
  const condition = await personCondition(t, peoplePermissions['people.profile.read']);
  const summaries = await loadSummaries(t, condition);
  const names = new Map(summaries.map((x) => [x.personId, x.fullName]));
  const userOf = new Map(summaries.map((x) => [x.personId, x.userId]));
  const inPeriod = summaries.filter(
    (x) =>
      x.employmentId !== null &&
      x.startDate !== null &&
      x.legalEntityId === period.legalEntityId &&
      x.startDate <= period.toDate &&
      (x.endDate === null || x.endDate >= period.fromDate),
  );
  const people: PeriodPerson[] = inPeriod.map((x) => ({
    personId: x.personId,
    fullName: x.fullName,
    employeeCode: x.employeeCode,
    title: x.title,
    department: x.department,
    grade: x.grade,
    positionId: x.positionId,
    userId: x.userId,
    employedFrom: x.startDate!,
    employedTo: x.endDate,
  }));
  const positions = await positionsAsOf(t, { asOf: today });
  const confirmers = await mayConfirmTeams(
    t,
    positions.map((seat) => (seat.holder ? (userOf.get(seat.holder.personId) ?? null) : null)),
    today,
  );
  const seats: LineSeat[] = positions.map((seat) => {
    const userId = seat.holder ? (userOf.get(seat.holder.personId) ?? null) : null;
    return {
      positionId: seat.positionId,
      reportsToPositionId: seat.reportsToPositionId,
      holderPersonId: seat.holder?.personId ?? null,
      holderCanSignIn: userId !== null && confirmers.has(userId),
    };
  });
  const line = buildLine(
    seats,
    people.map((x) => ({ personId: x.personId, positionId: x.positionId })),
  );
  return { people, names, userIds: userOf, line };
}

/**
 * The logins among `userIds` that may confirm a team today: active, with a role effective today
 * that grants `period.verify.team` (exactly or by a wildcard). A seat holder without it is passed
 * over like a vacant seat, so nobody is made the confirmer of days they could not confirm.
 */
async function mayConfirmTeams(
  t: ScopedSession,
  userIds: readonly (string | null)[],
  today: string,
): Promise<Set<string>> {
  const ids = [...new Set(userIds.filter((id): id is string => id !== null))];
  if (ids.length === 0) return new Set();
  const rows = await t.tx.execute<{ userId: string; permission: string }>(sql`
    select distinct u.id as "userId", rp.permission
      from users u
      join role_assignments ra on ra.user_id = u.id and ra.org_id = u.org_id
      join role_permissions rp on rp.role_id = ra.role_id
     where u.org_id = ${t.actor.orgId}::uuid and u.status = 'active'
       and u.id in (${sql.join(
         ids.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
       and ra.effective_from <= ${today}::date
       and (ra.effective_to is null or ra.effective_to >= ${today}::date)`);
  const verify = periodClosePermissions['period.verify.team'];
  return new Set(
    rows.rows.filter((r) => permissionMatches(r.permission, verify)).map((r) => r.userId),
  );
}

/** Computes missing days of the period (only those without a record yet), then reads the records. */
export async function loadRecords(
  t: ScopedSession,
  period: PeriodRow,
  personIds: readonly string[],
  today: string,
  at: Date,
): Promise<Map<string, DailyRecord[]>> {
  const out = new Map<string, DailyRecord[]>();
  if (personIds.length === 0) return out;
  const upTo = minDate(period.toDate, today);
  if (upTo >= period.fromDate && period.status !== 'closed') {
    await recomputeDays(asSystem(t), {
      personIds,
      from: period.fromDate,
      to: upTo,
      now: at,
      only: 'missing',
    });
  }
  const rows = await dailyRecords(t, { personIds, from: period.fromDate, to: period.toDate });
  for (const row of rows) {
    const list = out.get(row.personId) ?? [];
    list.push(row);
    out.set(row.personId, list);
  }
  return out;
}

/** The latest confirmation of each person in the period. */
export async function loadConfirmations(
  t: ScopedSession,
  periodId: string,
): Promise<Map<string, ConfirmationInfo>> {
  const rows = await t.tx
    .select({
      personId: periodCloseConfirmations.personId,
      signoffId: periodCloseConfirmations.signoffId,
      fingerprint: periodCloseConfirmations.fingerprint,
      createdAt: periodCloseConfirmations.createdAt,
      groupKey: periodCloseSignoffs.groupKey,
      kind: periodCloseSignoffs.kind,
      signedBy: periodCloseSignoffs.signedBy,
      signedAt: periodCloseSignoffs.signedAt,
      reason: periodCloseSignoffs.reason,
    })
    .from(periodCloseConfirmations)
    .innerJoin(periodCloseSignoffs, eq(periodCloseSignoffs.id, periodCloseConfirmations.signoffId))
    .where(
      and(
        eq(periodCloseConfirmations.orgId, t.actor.orgId),
        eq(periodCloseConfirmations.periodId, periodId),
      ),
    )
    .orderBy(asc(periodCloseConfirmations.createdAt), asc(periodCloseConfirmations.id));
  const out = new Map<string, ConfirmationInfo>();
  for (const r of rows) {
    out.set(r.personId, {
      signoffId: r.signoffId,
      fingerprint: r.fingerprint,
      groupKey: r.groupKey,
      kind: r.kind as ConfirmationInfo['kind'],
      signedBy: r.signedBy,
      signedAt: r.signedAt,
      reason: r.reason,
    });
  }
  return out;
}

/** Persons sent back by a manager and not confirmed since. */
async function loadSentBack(t: ScopedSession, periodId: string): Promise<Set<string>> {
  const rows = await t.tx
    .select({
      personId: periodCloseSendBacks.personId,
      resolvedAt: periodCloseSendBacks.resolvedAt,
    })
    .from(periodCloseSendBacks)
    .where(
      and(
        eq(periodCloseSendBacks.orgId, t.actor.orgId),
        eq(periodCloseSendBacks.periodId, periodId),
      ),
    );
  return new Set(rows.filter((r) => r.resolvedAt === null).map((r) => r.personId));
}

export async function loadPeriodState(
  t: ScopedSession,
  period: PeriodRow,
  at: Date = clockNow(),
): Promise<PeriodState> {
  const today = await orgDate(t, at);
  const { people, names, userIds, line } = await loadPeriodPeople(t, period, today);
  const ids = people.map((x) => x.personId);
  const records = await loadRecords(t, period, ids, today, at);
  const days = eachDate(period.fromDate, period.toDate);
  const fingerprints = new Map<string, string>();
  for (const person of people) {
    fingerprints.set(person.personId, fingerprintRecords(days, records.get(person.personId) ?? []));
  }
  const confirmations = await loadConfirmations(t, period.id);
  const memberState = new Map<string, MemberState>();
  for (const person of people) {
    const c = confirmations.get(person.personId);
    memberState.set(
      person.personId,
      !c
        ? 'unconfirmed'
        : c.fingerprint === fingerprints.get(person.personId)
          ? 'confirmed'
          : 'stale',
    );
  }
  const progress = groupProgress(line, (id) => memberState.get(id) ?? 'unconfirmed');
  const allConfirmed = people.every((x) => memberState.get(x.personId) === 'confirmed');
  return {
    period,
    today,
    ended: today > period.toDate,
    people,
    personById: new Map(people.map((x) => [x.personId, x])),
    names,
    userIds,
    line,
    records,
    fingerprints,
    confirmations,
    memberState,
    progress,
    allConfirmed,
    sentBack: await loadSentBack(t, period.id),
  };
}

/**
 * Moves the stored status to what is now true (verification becomes ready when everyone is
 * confirmed, ready falls back when a confirmation goes stale). Audited when it changes.
 */
export async function settleStatusOf(t: ScopedSession, state: PeriodState): Promise<PeriodStatus> {
  const before = state.period.status as PeriodStatus;
  const after = settleStatus(before, state.allConfirmed);
  if (after === before) return before;
  const event = after === 'ready' ? 'all_confirmed' : 'confirmation_lost';
  // `reopened` keeps its name until ready; `ready` can fall back to verification.
  if (canMove(before, event)) nextStatus(before, event);
  await t.tx
    .update(periodClosePeriods)
    .set({ status: after, updatedAt: new Date() })
    .where(
      and(eq(periodClosePeriods.id, state.period.id), eq(periodClosePeriods.orgId, t.actor.orgId)),
    );
  await t.audit({
    action: 'period_close.period.status',
    entityType: AUDIT.period,
    entityId: state.period.id,
    before: { status: before },
    after: { status: after },
  });
  state.period = { ...state.period, status: after };
  return after;
}

// ---------------------------------------------------------------------------------------------
// Summaries and unresolved items

const PRESENT = new Set(['present', 'work_from_home', 'on_duty']);

export async function summariesFor(
  t: ScopedSession,
  state: PeriodState,
  personIds: readonly string[],
  at: Date,
): Promise<Map<string, DaySummary>> {
  const out = new Map<string, DaySummary>();
  if (personIds.length === 0) return out;
  const { period } = state;
  const taken = await leaveTaken(t, { from: period.fromDate, to: period.toDate, personIds });
  const types = await listLeaveTypes(t, { asOf: period.toDate, includeInactive: true });
  const overtime = await t.tx
    .select()
    .from(periodCloseOvertime)
    .where(
      and(
        eq(periodCloseOvertime.orgId, t.actor.orgId),
        eq(periodCloseOvertime.periodId, period.id),
        inArray(periodCloseOvertime.personId, [...personIds]),
      ),
    );
  void at;
  const nameOf = new Map(types.map((x) => [x.code, x.name]));
  const overtimeOf = new Map(overtime.map((x) => [x.personId, x]));
  for (const personId of personIds) {
    const records = state.records.get(personId) ?? [];
    const summary: DaySummary = {
      present: 0,
      halfDays: 0,
      absent: 0,
      weeklyOffs: 0,
      holidays: 0,
      leaveDays: 0,
      leaveByType: [],
      lateMarks: 0,
      overtimeMinutes: 0,
      overtimeStatus: null,
    };
    for (const r of records) {
      if (PRESENT.has(r.status)) summary.present += 1;
      else if (r.status === 'half_day') summary.halfDays += 1;
      else if (r.status === 'absent') summary.absent += 1;
      else if (r.status === 'weekly_off') summary.weeklyOffs += 1;
      else if (r.status === 'holiday') summary.holidays += 1;
      else if (r.status === 'on_leave') summary.leaveDays += 1;
      if (r.flags.includes('late')) summary.lateMarks += 1;
    }
    const perType = new Map<string, number>();
    for (const d of taken.days) {
      if (d.personId === personId)
        perType.set(d.typeCode, (perType.get(d.typeCode) ?? 0) + d.milliDays);
    }
    summary.leaveByType = [...perType.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([code, milliDays]) => ({ code, name: nameOf.get(code) ?? code, milliDays }));
    const ot = overtimeOf.get(personId);
    if (ot) {
      summary.overtimeMinutes = ot.countedMinutes;
      summary.overtimeStatus = ot.status;
    }
    out.set(personId, summary);
  }
  return out;
}

const MISSING_PUNCH_FLAGS = ['missing_out', 'out_without_in'];

/**
 * Everything unresolved for the given people in the period: absences and half days nothing explains,
 * pending corrections, pending leave requests, pending holiday-work claims and days that depend on a
 * missing punch. An absence is resolved by leave, a regularised day or loss of pay.
 */
export async function unresolvedFor(
  t: ScopedSession,
  state: PeriodState,
  personIds: readonly string[],
): Promise<Issue[]> {
  const issues: Issue[] = [];
  if (personIds.length === 0) return issues;
  const { period } = state;
  const ids = new Set(personIds);
  const lop = await lossOfPay(t, { from: period.fromDate, to: period.toDate, personIds });
  const regularisations = await listRegularisations(t, {
    status: ['pending'],
    from: period.fromDate,
    to: period.toDate,
  });
  const leaveRequests = await listLeaveRequests(t, {
    status: ['pending'],
    from: period.fromDate,
    to: period.toDate,
  });
  const claims = await listHolidayWorkClaims(t, {
    from: period.fromDate,
    to: period.toDate,
    status: ['pending'],
    personIds: [...personIds],
  });
  // Loss of pay already recorded per person and day, less corrections that took it back.
  const covered = new Map<string, number>();
  for (const d of lop.days) {
    const key = `${d.personId}|${d.workDate}`;
    covered.set(key, (covered.get(key) ?? 0) + d.milliDays);
  }
  // A correction of the day at any date makes an absence unexplained again.
  for (const r of lop.reversalsOfDays) {
    const key = `${r.personId}|${r.originalWorkDate}`;
    covered.set(key, (covered.get(key) ?? 0) - r.milliDays);
  }
  for (const personId of personIds) {
    for (const r of state.records.get(personId) ?? []) {
      const need = r.status === 'absent' ? 1000 : r.status === 'half_day' ? 500 : 0;
      if (need > 0 && (covered.get(`${personId}|${r.workDate}`) ?? 0) < need) {
        issues.push({
          kind: r.status === 'absent' ? 'absence' : 'half_day',
          personId,
          date: r.workDate,
        });
      }
      const flag = r.flags.find((f) => MISSING_PUNCH_FLAGS.includes(f));
      if (flag) issues.push({ kind: 'missing_punch', personId, date: r.workDate, detail: flag });
    }
  }
  for (const r of regularisations) {
    if (ids.has(r.personId))
      issues.push({ kind: 'regularisation', personId: r.personId, date: r.workDate, refId: r.id });
  }
  for (const r of leaveRequests) {
    if (ids.has(r.personId))
      issues.push({
        kind: 'leave_request',
        personId: r.personId,
        date: r.fromDate,
        refId: r.id,
        detail: `${r.fromDate}..${r.toDate}`,
      });
  }
  for (const c of claims) {
    issues.push({ kind: 'holiday_work', personId: c.personId, date: c.workDate, refId: c.id });
  }
  issues.sort(
    (a, b) =>
      a.personId.localeCompare(b.personId) ||
      (a.date ?? '').localeCompare(b.date ?? '') ||
      a.kind.localeCompare(b.kind),
  );
  return issues;
}

export function assertEnded(state: PeriodState): void {
  if (!state.ended) throw new ConflictError('errors.periodClose.notEnded');
}

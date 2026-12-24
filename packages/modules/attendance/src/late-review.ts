import { and, asc, eq, gte, inArray, lte, sql } from '@solarhr/db/orm';
import {
  attendanceDailyRecords,
  attendanceLateDecisions,
  attendanceRegularisations,
  people,
  users,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  businessDate,
  type ScopedSession,
} from '@solarhr/core';
import { loadSummaries, personCondition } from '@solarhr/module-people';
import { now as clockNow } from './clock';
import { loadDirectory, orgTimeZone, recomputeDays, trustedSession } from './compute';
import { AUDIT, MAX_RANGE_DAYS } from './constants';
import { addDays, eachDate } from './engine';
import { attendancePermissions as p } from './permissions';
import { can } from './person';
import { policyBook, readLatePolicy } from './policy';
import { evaluateLateness, splitDeduction, type LateArrival, type LateRule } from './pure/late';
import { assertPeriodOpen, cycleFor, isPeriodLocked, lateLedgerInUse } from './seams';

/*
 * Late arrivals against the company's rule, month by month. The product works out what each group
 * of late arrivals would cost and shows why; nothing is taken until HR or the manager confirms it,
 * and only while the period of that day is open. The leave part goes to the leave module as a
 * balance adjustment (which a second person approves there); what the balance cannot cover is loss
 * of pay through the same module's way in.
 */

export type LateDecisionRow = typeof attendanceLateDecisions.$inferSelect;

export type LateBlock = 'correction_pending' | 'period_closed' | 'lop_way_missing' | 'own';

export interface LateDeductionView {
  ordinal: number;
  date: string;
  arrivalDates: string[];
  milliDays: number;
  leaveTypeCode: string | null;
  leaveMilli: number;
  lopMilli: number;
  status: 'proposed' | 'confirmed' | 'dismissed';
  reason: string | null;
  decidedBy: string | null;
  /** Where the leave adjustment raised for it stands (pending, approved, ...). */
  leaveStatus: string | null;
  /** Why a proposal cannot be confirmed now. */
  blocked: LateBlock | null;
}

export interface LateArrivalView extends LateArrival {
  firstInAt: string | null;
  lastOutAt: string | null;
  correctionPending: boolean;
}

export interface LatePersonMonth {
  personId: string;
  personName: string;
  employeeCode: string | null;
  from: string;
  to: string;
  rule: Pick<LateRule, 'every' | 'allowance' | 'counting' | 'deductionMilli' | 'leaveTypeCode'>;
  arrivals: LateArrivalView[];
  deductions: LateDeductionView[];
  /** Confirmed deductions the arrivals no longer support (a day was corrected afterwards). */
  unsupported: LateDeductionView[];
}

export interface LateReview {
  month: string;
  today: string;
  canDecide: boolean;
  people: LatePersonMonth[];
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

/** A balance adjustment that was turned down leaves the deduction to be decided again. */
const VOID = new Set(['rejected', 'withdrawn']);

interface Options {
  now?: Date;
}

async function build(
  s: ScopedSession,
  input: { month: string; personIds: readonly string[] },
  at: Date,
): Promise<{ today: string; people: LatePersonMonth[] }> {
  const today = businessDate(await orgTimeZone(s), at);
  if (input.personIds.length === 0) return { today, people: [] };
  const t = trustedSession(s);
  const calendar = monthRange(input.month);
  const book = await policyBook(t);
  const directory = await loadDirectory(
    t,
    input.personIds,
    addDays(calendar.from, -31),
    calendar.to,
  );

  // Each person's rule and the days "a month" means for them.
  const scopes = new Map<string, { from: string; to: string; rule: LateRule }>();
  for (const personId of input.personIds) {
    let seat = directory.seatOf(personId, calendar.to);
    for (let d = calendar.to; !seat && d >= calendar.from; d = addDays(d, -1))
      seat = directory.seatOf(personId, d);
    if (!seat) continue;
    const rule = readLatePolicy(book, seat.gradeCode, seat.locationCode, calendar.to);
    if (!rule) continue;
    let range = calendar;
    if (rule.month === 'cycle') {
      // The cycle holding the first of the month ends in that month.
      const cycle = await cycleFor(t, { personId, date: calendar.from });
      if (cycle) range = { from: cycle.from, to: cycle.to };
    }
    scopes.set(personId, { ...range, rule });
  }
  const ids = [...scopes.keys()];
  if (ids.length === 0) return { today, people: [] };
  const from = [...scopes.values()].map((x) => x.from).sort()[0]!;
  const to = [...scopes.values()]
    .map((x) => x.to)
    .sort()
    .at(-1)!;
  const upTo = to < today ? to : today;
  if (upTo >= from) {
    const days = eachDate(from, upTo);
    for (let i = 0; i < days.length; i += MAX_RANGE_DAYS) {
      const chunk = days.slice(i, i + MAX_RANGE_DAYS);
      await recomputeDays(t, {
        personIds: ids,
        from: chunk[0]!,
        to: chunk.at(-1)!,
        now: at,
        only: 'missing',
      });
    }
  }
  const records = await t.tx
    .select()
    .from(attendanceDailyRecords)
    .where(
      and(
        eq(attendanceDailyRecords.orgId, s.actor.orgId),
        inArray(attendanceDailyRecords.personId, ids),
        gte(attendanceDailyRecords.workDate, from),
        lte(attendanceDailyRecords.workDate, to),
      ),
    )
    .orderBy(asc(attendanceDailyRecords.workDate));
  const pending = await t.tx
    .select({
      personId: attendanceRegularisations.personId,
      date: attendanceRegularisations.workDate,
    })
    .from(attendanceRegularisations)
    .where(
      and(
        eq(attendanceRegularisations.orgId, s.actor.orgId),
        eq(attendanceRegularisations.status, 'pending'),
        inArray(attendanceRegularisations.personId, ids),
      ),
    );
  const pendingDays = new Set(pending.map((r) => `${r.personId}|${r.date}`));
  const decisions = await t.tx
    .select()
    .from(attendanceLateDecisions)
    .where(
      and(
        eq(attendanceLateDecisions.orgId, s.actor.orgId),
        inArray(attendanceLateDecisions.personId, ids),
        inArray(attendanceLateDecisions.monthFrom, [
          ...new Set([...scopes.values()].map((x) => x.from)),
        ]),
      ),
    )
    .orderBy(asc(attendanceLateDecisions.ordinal));
  const ledger = lateLedgerInUse();
  const statuses =
    ledger && decisions.some((d) => d.leaveAdjustmentId)
      ? await ledger.debitStatuses(
          t,
          decisions.flatMap((d) => (d.leaveAdjustmentId ? [d.leaveAdjustmentId] : [])),
        )
      : new Map<string, string>();
  const deciders = [...new Set(decisions.flatMap((d) => (d.updatedBy ? [d.updatedBy] : [])))];
  const deciderNames = new Map(
    deciders.length
      ? (
          await t.tx
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, deciders)))
        ).map((u) => [u.id, u.name])
      : [],
  );
  const summaries = new Map(
    (await loadSummaries(t, inArray(people.id, ids))).map((x) => [x.personId, x]),
  );

  const out: LatePersonMonth[] = [];
  for (const [personId, scope] of scopes) {
    const mine = records.filter(
      (r) => r.personId === personId && r.workDate >= scope.from && r.workDate <= scope.to,
    );
    const result = evaluateLateness(
      mine.map((r) => ({
        date: r.workDate,
        flags: r.flags,
        lateMinutes: r.lateMinutes,
        earlyMinutes: r.earlyMinutes,
      })),
      scope.rule,
    );
    const made = decisions.filter((d) => d.personId === personId && d.monthFrom === scope.from);
    if (result.arrivals.length === 0 && made.length === 0) continue;
    const recordOf = new Map(mine.map((r) => [r.workDate, r]));
    const person = summaries.get(personId);
    let available =
      ledger && scope.rule.leaveTypeCode
        ? ((await ledger.availableMilli(t, {
            personId,
            leaveTypeCode: scope.rule.leaveTypeCode,
          })) ?? 0)
        : 0;
    const view = (d: LateDecisionRow): LateDeductionView => ({
      ordinal: d.ordinal,
      date: d.workDate,
      arrivalDates: d.arrivalDates,
      milliDays: d.milliDays,
      leaveTypeCode: d.leaveTypeCode,
      leaveMilli: d.leaveMilli,
      lopMilli: d.lopMilli,
      status: d.decision as LateDeductionView['status'],
      reason: d.reason,
      decidedBy: d.updatedBy ? (deciderNames.get(d.updatedBy) ?? null) : null,
      leaveStatus: d.leaveAdjustmentId ? (statuses.get(d.leaveAdjustmentId) ?? null) : null,
      blocked: null,
    });
    const stands = (d: LateDecisionRow) =>
      !(d.leaveAdjustmentId && VOID.has(statuses.get(d.leaveAdjustmentId) ?? ''));

    const deductions: LateDeductionView[] = [];
    for (const due of result.due) {
      const decided = made.find((d) => d.ordinal === due.ordinal && stands(d));
      if (decided) {
        deductions.push(view(decided));
        continue;
      }
      const split = splitDeduction(due.milliDays, available);
      // Two proposals never count on the same half day of leave.
      available -= split.leaveMilli;
      let blocked: LateBlock | null = null;
      if (due.arrivalDates.some((date) => pendingDays.has(`${personId}|${date}`)))
        blocked = 'correction_pending';
      else if (await isPeriodLocked(t, { personId, date: due.date })) blocked = 'period_closed';
      else if (split.lopMilli > 0 && !ledger?.recordLossOfPay) blocked = 'lop_way_missing';
      else if (s.actor.userId && person?.userId === s.actor.userId) blocked = 'own';
      deductions.push({
        ordinal: due.ordinal,
        date: due.date,
        arrivalDates: due.arrivalDates,
        milliDays: due.milliDays,
        leaveTypeCode: scope.rule.leaveTypeCode,
        ...split,
        status: 'proposed',
        reason: null,
        decidedBy: null,
        leaveStatus: null,
        blocked,
      });
    }
    out.push({
      personId,
      personName: person?.fullName ?? '',
      employeeCode: person?.employeeCode ?? null,
      from: scope.from,
      to: scope.to,
      rule: {
        every: scope.rule.every,
        allowance: scope.rule.allowance,
        counting: scope.rule.counting,
        deductionMilli: scope.rule.deductionMilli,
        leaveTypeCode: scope.rule.leaveTypeCode,
      },
      arrivals: result.arrivals.map((a) => {
        const record = recordOf.get(a.date);
        return {
          ...a,
          firstInAt: record?.firstInAt?.toISOString() ?? null,
          lastOutAt: record?.lastOutAt?.toISOString() ?? null,
          correctionPending: pendingDays.has(`${personId}|${a.date}`),
        };
      }),
      deductions,
      unsupported: made
        .filter(
          (d) =>
            d.decision === 'confirmed' &&
            stands(d) &&
            !result.due.some((x) => x.ordinal === d.ordinal),
        )
        .map(view),
    });
  }
  out.sort((a, b) => a.personName.localeCompare(b.personName));
  return { today, people: out };
}

async function peopleInScope(
  s: ScopedSession,
  permission: string,
  personId?: string,
): Promise<string[]> {
  const condition = await personCondition(s, permission);
  const rows = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(condition, personId ? eq(people.id, personId) : undefined));
  return rows.map((r) => r.id);
}

/** Late arrivals of a month for the people in scope. Needs `attendance.late.read`. */
export async function lateReview(
  s: ScopedSession,
  input: { month: string; personId?: string | undefined },
  options: Options = {},
): Promise<LateReview> {
  if (!can(s, p['attendance.late.read'])) throw new AccessDeniedError();
  if (!MONTH.test(input.month)) throw new ValidationError('errors.attendance.badDate');
  const ids = await peopleInScope(s, p['attendance.late.read'], input.personId);
  const built = await build(s, { month: input.month, personIds: ids }, options.now ?? clockNow());
  return {
    month: input.month,
    today: built.today,
    canDecide: can(s, p['attendance.late.decide']),
    people: built.people,
  };
}

interface DecisionInput {
  personId: string;
  month: string;
  ordinal: number;
}

/** The proposal to decide, after checking the right, the scope and that it is still open. */
async function open(
  s: ScopedSession,
  input: DecisionInput,
  at: Date,
): Promise<{ person: LatePersonMonth; due: LateDeductionView }> {
  if (!can(s, p['attendance.late.decide'])) throw new AccessDeniedError();
  if (!MONTH.test(input.month)) throw new ValidationError('errors.attendance.badDate');
  const [visible] = await peopleInScope(s, p['attendance.late.decide'], input.personId);
  if (!visible) throw new NotFoundError();
  // Two people deciding the same deduction: the second waits, then finds it decided.
  await s.tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`attendance:late:${s.actor.orgId}:${input.personId}:${input.month}`}))`,
  );
  const [own] = await s.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, input.personId)));
  if (s.actor.userId && own?.userId === s.actor.userId)
    throw new ConflictError('errors.attendance.lateOwn');
  const built = await build(s, { month: input.month, personIds: [input.personId] }, at);
  const person = built.people[0];
  const due = person?.deductions.find((d) => d.ordinal === input.ordinal);
  if (!person || !due) throw new ConflictError('errors.attendance.lateNotDue');
  if (due.status !== 'proposed') throw new ConflictError('errors.attendance.lateDecided');
  return { person, due };
}

async function store(
  s: ScopedSession,
  input: DecisionInput,
  found: { person: LatePersonMonth; due: LateDeductionView },
  decision: {
    decision: 'confirmed' | 'dismissed';
    reason: string | null;
    leaveAdjustmentId: string | null;
    lossOfPayId: string | null;
  },
): Promise<void> {
  const t = trustedSession(s);
  const { person, due } = found;
  const directory = await loadDirectory(t, [input.personId], due.date, due.date);
  const seat = directory.seatOf(input.personId, due.date);
  const rule = readLatePolicy(
    await policyBook(t),
    seat?.gradeCode ?? null,
    seat?.locationCode ?? null,
    due.date,
  );
  const confirmed = decision.decision === 'confirmed';
  const values = {
    orgId: s.actor.orgId,
    personId: input.personId,
    monthFrom: person.from,
    ordinal: due.ordinal,
    workDate: due.date,
    arrivalDates: due.arrivalDates,
    milliDays: due.milliDays,
    leaveTypeCode: due.leaveTypeCode,
    leaveMilli: confirmed ? due.leaveMilli : 0,
    lopMilli: confirmed ? due.lopMilli : 0,
    ...decision,
    versionIds: rule?.versionIds ?? [],
    legalEntityId: seat?.legalEntityId ?? null,
    departmentId: seat?.departmentId ?? null,
    createdBy: s.actor.userId,
    updatedBy: s.actor.userId,
    updatedAt: new Date(),
  };
  const [row] = await t.tx
    .insert(attendanceLateDecisions)
    .values(values)
    .onConflictDoUpdate({
      target: [
        attendanceLateDecisions.orgId,
        attendanceLateDecisions.personId,
        attendanceLateDecisions.monthFrom,
        attendanceLateDecisions.ordinal,
      ],
      set: values,
    })
    .returning({ id: attendanceLateDecisions.id });
  await s.audit({
    action: `attendance.late_deduction.${decision.decision}`,
    entityType: AUDIT.late,
    entityId: row!.id,
    after: {
      personId: input.personId,
      workDate: due.date,
      ordinal: due.ordinal,
      leaveMilli: values.leaveMilli,
      lopMilli: values.lopMilli,
    },
  });
}

/** Applies a proposed deduction. Needs `attendance.late.decide` for the person. */
export async function confirmLateDeduction(
  s: ScopedSession,
  input: DecisionInput,
  options: Options = {},
): Promise<void> {
  const found = await open(s, input, options.now ?? clockNow());
  const { due } = found;
  if (due.blocked === 'correction_pending')
    throw new ConflictError('errors.attendance.lateCorrectionPending');
  const t = trustedSession(s);
  await assertPeriodOpen(t, { personId: input.personId, date: due.date });
  const ledger = lateLedgerInUse();
  if (due.lopMilli > 0 && !ledger?.recordLossOfPay)
    throw new ConflictError('errors.attendance.lateLopWayMissing');
  if (due.leaveMilli > 0 && !ledger) throw new ConflictError('errors.attendance.lateLopWayMissing');
  const reason = `Late arrivals: ${due.arrivalDates.join(', ')}`;
  let leaveAdjustmentId: string | null = null;
  let lossOfPayId: string | null = null;
  if (due.leaveMilli > 0) {
    leaveAdjustmentId = (
      await ledger!.debitLeave(s, {
        personId: input.personId,
        leaveTypeCode: due.leaveTypeCode!,
        milliDays: due.leaveMilli,
        reason,
      })
    ).id;
  }
  if (due.lopMilli > 0) {
    lossOfPayId = (
      await ledger!.recordLossOfPay!(s, {
        personId: input.personId,
        date: due.date,
        milliDays: due.lopMilli,
        reason,
      })
    ).id;
  }
  await store(s, input, found, {
    decision: 'confirmed',
    reason: null,
    leaveAdjustmentId,
    lossOfPayId,
  });
}

/** Sets a proposed deduction aside, with the reason. Needs `attendance.late.decide`. */
export async function dismissLateDeduction(
  s: ScopedSession,
  input: DecisionInput & { reason: string },
  options: Options = {},
): Promise<void> {
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 500)
    throw new ValidationError('errors.attendance.reasonLength');
  const found = await open(s, input, options.now ?? clockNow());
  await store(s, input, found, {
    decision: 'dismissed',
    reason,
    leaveAdjustmentId: null,
    lossOfPayId: null,
  });
}

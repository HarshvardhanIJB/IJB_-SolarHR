import { and, asc, eq, gt, gte, inArray, isNotNull, isNull, lte, sql } from '@solarhr/db/orm';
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
  DomainError,
  NotFoundError,
  ValidationError,
  ScopedSession,
  businessDate,
  getFieldCipher,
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
 * Late arrivals against the company's rule, month by month. Each arrival is judged by the rule in
 * force on its date. The product works out what each group of late arrivals would cost and shows
 * why; nothing is taken until HR or the manager confirms it, and only while the period of that day is
 * open. The leave part goes to the leave module as a balance adjustment (which a second person
 * approves there); what the balance cannot cover is loss of pay through the same module's way in.
 *
 * Until it is decided a deduction is worked out afresh each time. A decision keeps its evidence and
 * is never recalculated: when the records or the rule later say something else it is marked for
 * review, and HR can give it back through the same ways in.
 */

export type LateDecisionRow = typeof attendanceLateDecisions.$inferSelect;

export type LateBlock = 'correction_pending' | 'period_closed' | 'lop_way_missing' | 'own';

export type LateChangeKind =
  | 'no_longer_due'
  | 'arrivals_changed'
  | 'amount_changed'
  | 'policy_changed'
  | 'day_corrected'
  | 'rule_off'
  | 'give_back_refused';

export interface LateChange {
  kind: LateChangeKind;
  /** The days it is about, where it is about days. */
  dates: string[];
}

export interface LateDeductionView {
  ordinal: number;
  date: string;
  arrivalDates: string[];
  allowanceDates: string[];
  milliDays: number;
  leaveTypeCode: string | null;
  leaveMilli: number;
  lopMilli: number;
  status: 'proposed' | 'confirmed' | 'dismissed' | 'reversed';
  reason: string | null;
  decidedBy: string | null;
  /** Where the leave adjustment raised for it stands (pending, approved, ...). */
  leaveStatus: string | null;
  /** Where the adjustment that gives it back stands. */
  giveBackStatus: string | null;
  /** What has changed since it was decided; empty: it still stands as decided. */
  needsReview: LateChange[];
  /** False while the loss-of-pay part waits for the leave part's approval. */
  lopRecorded: boolean;
  /** The error code the loss-of-pay part was last refused with, while it stays unrecorded. */
  lopRefusal: string | null;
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
  /** The rule in force at the end of the month; null when it has been switched off since. */
  rule: Pick<
    LateRule,
    'every' | 'allowance' | 'counting' | 'deductionMilli' | 'leaveTypeCode'
  > | null;
  /** The rule changed inside the month: each arrival is judged by the one of its day. */
  ruleChanged: boolean;
  arrivals: LateArrivalView[];
  deductions: LateDeductionView[];
}

export interface LateReview {
  month: string;
  today: string;
  canDecide: boolean;
  canReverse: boolean;
  people: LatePersonMonth[];
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

/** A balance adjustment that was turned down counts as never made. */
const VOID = new Set(['rejected', 'withdrawn']);

interface Options {
  now?: Date;
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** What a stored decision still amounts to, given where its leave adjustments stand. */
function standingOf(d: LateDecisionRow, statuses: ReadonlyMap<string, string>) {
  const leaveStatus = d.leaveAdjustmentId ? (statuses.get(d.leaveAdjustmentId) ?? null) : null;
  const giveBackStatus = d.reversalAdjustmentId
    ? (statuses.get(d.reversalAdjustmentId) ?? null)
    : null;
  if (d.decision === 'void') return null;
  // The deduction itself was turned down: it was never taken, and is to be decided again.
  if (d.decision === 'confirmed' && leaveStatus && VOID.has(leaveStatus)) return null;
  const refused = d.decision === 'reversed' && !!giveBackStatus && VOID.has(giveBackStatus);
  const status = (refused ? 'confirmed' : d.decision) as 'confirmed' | 'dismissed' | 'reversed';
  return {
    status,
    refused,
    leaveStatus,
    giveBackStatus,
    /** Given back and done with: its arrivals are free again. */
    finished: status === 'reversed' && (giveBackStatus === null || giveBackStatus === 'approved'),
  };
}

async function debitStatusesOf(
  t: ScopedSession,
  decisions: readonly LateDecisionRow[],
): Promise<Map<string, string>> {
  const ledger = lateLedgerInUse();
  const raised = decisions.flatMap((d) =>
    [d.leaveAdjustmentId, d.reversalAdjustmentId]
      .filter((x): x is string => x !== null)
      .map((adjustmentId) => ({ id: adjustmentId, personId: d.personId })),
  );
  return ledger && raised.length ? ledger.debitStatuses(t, raised) : new Map<string, string>();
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

  type Rule = ReturnType<typeof readLatePolicy>;
  const cache = new Map<string, Rule>();
  const ruleOf = (personId: string) => (date: string) => {
    const seat = directory.seatOf(personId, date);
    if (!seat) return null;
    const key = `${seat.gradeCode ?? ''}|${seat.locationCode ?? ''}|${date}`;
    if (!cache.has(key))
      cache.set(key, readLatePolicy(book, seat.gradeCode, seat.locationCode, date));
    return cache.get(key)!;
  };

  const decisions = await t.tx
    .select()
    .from(attendanceLateDecisions)
    .where(
      and(
        eq(attendanceLateDecisions.orgId, s.actor.orgId),
        inArray(attendanceLateDecisions.personId, [...input.personIds]),
        // Also those of neighbouring months, whose days must not be charged a second time.
        gte(attendanceLateDecisions.workDate, addDays(calendar.from, -93)),
      ),
    )
    .orderBy(asc(attendanceLateDecisions.ordinal), asc(attendanceLateDecisions.createdAt));

  // Each person's latest rule of the month, and the days "a month" means for them. A month with a
  // decision is shown even when the rule has since been switched off.
  type Range = { from: string; to: string };
  const scopes = new Map<string, Range & { rule: Rule }>();
  for (const personId of input.personIds) {
    const on = ruleOf(personId);
    const latest = (range: Range): Rule => {
      for (let d = range.to; d >= range.from; d = addDays(d, -1)) {
        const rule = on(d);
        if (rule) return rule;
      }
      return null;
    };
    let rule = latest(calendar);
    let range: Range = calendar;
    // Asking for the cycle costs queries, so only where it could matter: a rule near these days
    // counts by cycle (the cycle holding the first of the month starts at most 31 days before it),
    // or a decision of a cycle that started then is still to be shown.
    const before = addDays(calendar.from, -31);
    const byCycle = rule
      ? rule.month === 'cycle'
      : latest({ from: before, to: calendar.to })?.month === 'cycle' ||
        decisions.some(
          (d) => d.personId === personId && d.monthFrom >= before && d.monthFrom < calendar.from,
        );
    if (byCycle) {
      // The cycle holding the first of the month ends in that month. Its own dates are looked at:
      // someone who left or joined inside it may have none, or only some, in the calendar month.
      const cycle = await cycleFor(t, { personId, date: calendar.from });
      if (cycle) {
        const inCycle = latest(cycle);
        if (inCycle?.month === 'cycle') rule = inCycle;
        if (rule?.month === 'cycle') range = { from: cycle.from, to: cycle.to };
        else if (!rule) {
          const kept = decisions.some(
            (d) => d.personId === personId && d.monthFrom === cycle.from && d.decision !== 'void',
          );
          if (kept) scopes.set(personId, { from: cycle.from, to: cycle.to, rule: null });
        }
      }
    }
    const kept = decisions.some(
      (d) => d.personId === personId && d.monthFrom === calendar.from && d.decision !== 'void',
    );
    if (rule || kept) scopes.set(personId, { from: range.from, to: range.to, rule });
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
  const statuses = await debitStatusesOf(t, decisions);
  const ledger = lateLedgerInUse();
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
    const ruleOn = ruleOf(personId);
    const days = mine.map((r) => ({
      date: r.workDate,
      flags: r.flags,
      lateMinutes: r.lateMinutes,
      earlyMinutes: r.earlyMinutes,
    }));
    const rows = decisions.filter((d) => d.personId === personId);
    // A day already charged in another month (the meaning of "a month" changed, say) is not again.
    const charged = rows
      .filter((d) => d.monthFrom !== scope.from)
      .filter((d) => {
        const standing = standingOf(d, statuses);
        return standing && !standing.finished && standing.status !== 'dismissed';
      })
      .flatMap((d) => d.arrivalDates);
    // The newest row of each number speaks for it; older ones are history.
    const newest = new Map(
      rows
        .filter((d) => d.monthFrom === scope.from && d.decision !== 'void')
        .map((d) => [d.ordinal, d]),
    );
    const made = [...newest.values()].flatMap((row) => {
      const standing = standingOf(row, statuses);
      return standing ? [{ row, standing }] : [];
    });
    const held = made.filter((x) => !x.standing.finished);
    const spentBy = (list: typeof held) => [...charged, ...list.flatMap((x) => x.row.arrivalDates)];
    // What is still to be decided: groups of the arrivals no decision holds.
    const open = evaluateLateness(days, ruleOn, spentBy(held));
    if (open.arrivals.length === 0 && made.length === 0) continue;
    const recordOf = new Map(mine.map((r) => [r.workDate, r]));
    const person = summaries.get(personId);
    const versionsOn = (dates: readonly string[]) =>
      [...new Set(dates.flatMap((d) => ruleOn(d)?.versionIds ?? []))].sort();
    const balances = new Map<string, number>();
    const available = async (code: string | null): Promise<number> => {
      if (!ledger || !code) return 0;
      if (!balances.has(code))
        balances.set(
          code,
          (await ledger.availableMilli(t, { personId, leaveTypeCode: code })) ?? 0,
        );
      return balances.get(code)!;
    };

    /** A stored decision as it stands now, with what has changed since it was made. */
    const view = (made_: (typeof made)[number]): LateDeductionView => {
      const { row: d, standing } = made_;
      const { status, refused } = standing;
      const changes: LateChange[] = [];
      if (status !== 'reversed') {
        const corrected = [...d.allowanceDates, ...d.arrivalDates].filter((date) =>
          recordOf.get(date)?.flags.includes('regularised'),
        );
        if (corrected.length) changes.push({ kind: 'day_corrected', dates: corrected });
        if (!ruleOn(d.workDate)) changes.push({ kind: 'rule_off', dates: [] });
        else {
          // Would it still stand, with the other decisions as they are?
          const due = evaluateLateness(days, ruleOn, spentBy(held.filter((x) => x !== made_))).due;
          const same = due.find((x) => sameList(x.arrivalDates, d.arrivalDates));
          if (!same) {
            const instead =
              due.find((x) => x.arrivalDates.some((date) => d.arrivalDates.includes(date))) ??
              due[0];
            changes.push(
              instead
                ? { kind: 'arrivals_changed', dates: instead.arrivalDates }
                : { kind: 'no_longer_due', dates: [] },
            );
          } else if (same.milliDays !== d.milliDays)
            changes.push({ kind: 'amount_changed', dates: [] });
          if (!sameList(versionsOn([...d.allowanceDates, ...d.arrivalDates]), d.versionIds))
            changes.push({ kind: 'policy_changed', dates: [] });
        }
        if (refused) changes.push({ kind: 'give_back_refused', dates: [] });
      }
      const by = status === 'reversed' ? d.reversedBy : d.updatedBy;
      return {
        ordinal: d.ordinal,
        date: d.workDate,
        arrivalDates: d.arrivalDates,
        allowanceDates: d.allowanceDates,
        milliDays: d.milliDays,
        leaveTypeCode: d.leaveTypeCode,
        leaveMilli: d.leaveMilli,
        lopMilli: d.lopMilli,
        status,
        reason: status === 'reversed' ? d.reversalReason : d.reason,
        decidedBy: by ? (deciderNames.get(by) ?? null) : null,
        leaveStatus: standing.leaveStatus,
        giveBackStatus: standing.giveBackStatus,
        needsReview: changes,
        lopRecorded: d.lossOfPayId !== null,
        lopRefusal: d.lossOfPayId === null ? d.lossOfPayRefusal : null,
        blocked: null,
      };
    };

    // Numbers for what is proposed. One given back and unchanged keeps its number and is not
    // proposed again; the rest take the lowest numbers no decision holds.
    const taken = new Set(held.map((x) => x.row.ordinal));
    const numbers = new Map<number, number>();
    const givenBack = made.filter((x) => x.standing.finished);
    const unchanged = new Set<number>();
    for (const due of open.due) {
      const same = givenBack.find(
        ({ row }) =>
          !taken.has(row.ordinal) &&
          sameList(due.arrivalDates, row.arrivalDates) &&
          due.milliDays === row.milliDays &&
          sameList(versionsOn([...due.allowanceDates, ...due.arrivalDates]), row.versionIds),
      );
      if (!same) continue;
      numbers.set(due.ordinal, same.row.ordinal);
      taken.add(same.row.ordinal);
      unchanged.add(due.ordinal);
    }
    let next = 1;
    for (const due of open.due) {
      if (unchanged.has(due.ordinal)) continue;
      while (taken.has(next)) next += 1;
      numbers.set(due.ordinal, next);
      taken.add(next);
    }
    const deductions: LateDeductionView[] = made.map(view);
    for (const due of open.due) {
      if (unchanged.has(due.ordinal)) continue;
      const split = splitDeduction(due.milliDays, await available(due.leaveTypeCode));
      // Two proposals never count on the same half day of leave.
      if (due.leaveTypeCode)
        balances.set(due.leaveTypeCode, (await available(due.leaveTypeCode)) - split.leaveMilli);
      let blocked: LateBlock | null = null;
      if (due.arrivalDates.some((date) => pendingDays.has(`${personId}|${date}`)))
        blocked = 'correction_pending';
      else if (await isPeriodLocked(t, { personId, date: due.date })) blocked = 'period_closed';
      else if (split.lopMilli > 0 && !ledger?.recordLossOfPay) blocked = 'lop_way_missing';
      else if (s.actor.userId && person?.userId === s.actor.userId) blocked = 'own';
      deductions.push({
        ordinal: numbers.get(due.ordinal)!,
        date: due.date,
        arrivalDates: due.arrivalDates,
        allowanceDates: due.allowanceDates,
        milliDays: due.milliDays,
        leaveTypeCode: due.leaveTypeCode,
        ...split,
        status: 'proposed',
        reason: null,
        decidedBy: null,
        leaveStatus: null,
        giveBackStatus: null,
        needsReview: [],
        lopRecorded: false,
        lopRefusal: null,
        blocked,
      });
    }
    deductions.sort((a, b) => a.ordinal - b.ordinal);

    // Arrivals a decision of this month holds are shown as counted in it.
    const arrivals = open.arrivals.map((a) => ({
      ...a,
      deduction: a.deduction === null ? null : numbers.get(a.deduction)!,
    }));
    const claimed = new Set<(typeof arrivals)[number]>();
    for (const { row } of held) {
      for (const date of row.arrivalDates) {
        const found = arrivals.find(
          (a) => a.date === date && a.reason === 'already_deducted' && !claimed.has(a),
        );
        if (!found) continue;
        claimed.add(found);
        found.state = 'counted';
        found.reason = null;
      }
      const last = arrivals.filter((a) => a.date === row.workDate).at(-1);
      if (last) {
        last.state = 'triggered';
        last.reason = null;
        last.deduction = row.ordinal;
      }
    }
    out.push({
      personId,
      personName: person?.fullName ?? '',
      employeeCode: person?.employeeCode ?? null,
      from: scope.from,
      to: scope.to,
      rule: scope.rule && {
        every: scope.rule.every,
        allowance: scope.rule.allowance,
        counting: scope.rule.counting,
        deductionMilli: scope.rule.deductionMilli,
        leaveTypeCode: scope.rule.leaveTypeCode,
      },
      ruleChanged: new Set(arrivals.map((a) => versionsOn([a.date]).join())).size > 1,
      arrivals: arrivals.map((a) => {
        const record = recordOf.get(a.date);
        return {
          ...a,
          firstInAt: record?.firstInAt?.toISOString() ?? null,
          lastOutAt: record?.lastOutAt?.toISOString() ?? null,
          correctionPending: pendingDays.has(`${personId}|${a.date}`),
        };
      }),
      deductions,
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
    canReverse: can(s, p['attendance.late.reverse']),
    people: built.people,
  };
}

interface DecisionInput {
  personId: string;
  month: string;
  ordinal: number;
}

/**
 * The person's month after checking the right, the scope and that nobody decides about themselves.
 * Two people deciding at once: the second waits here, then finds it decided.
 */
async function lockMonth(
  s: ScopedSession,
  permission: string,
  input: DecisionInput,
  at: Date,
): Promise<LatePersonMonth | undefined> {
  if (!can(s, permission)) throw new AccessDeniedError();
  if (!MONTH.test(input.month)) throw new ValidationError('errors.attendance.badDate');
  const [visible] = await peopleInScope(s, permission, input.personId);
  if (!visible) throw new NotFoundError();
  await s.tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`attendance:late:${s.actor.orgId}:${input.personId}`}))`,
  );
  const [own] = await s.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, input.personId)));
  if (s.actor.userId && own?.userId === s.actor.userId)
    throw new ConflictError('errors.attendance.lateOwn');
  return (await build(s, { month: input.month, personIds: [input.personId] }, at)).people[0];
}

const decisionsOf = (t: ScopedSession, input: DecisionInput, monthFrom: string) =>
  t.tx
    .select()
    .from(attendanceLateDecisions)
    .where(
      and(
        eq(attendanceLateDecisions.orgId, t.actor.orgId),
        eq(attendanceLateDecisions.personId, input.personId),
        eq(attendanceLateDecisions.monthFrom, monthFrom),
        eq(attendanceLateDecisions.ordinal, input.ordinal),
      ),
    )
    .orderBy(asc(attendanceLateDecisions.createdAt));

async function open(
  s: ScopedSession,
  input: DecisionInput,
  at: Date,
): Promise<{ person: LatePersonMonth; due: LateDeductionView }> {
  const person = await lockMonth(s, p['attendance.late.decide'], input, at);
  const mine = person?.deductions.filter((d) => d.ordinal === input.ordinal) ?? [];
  const due = mine.find((d) => d.status === 'proposed');
  if (!person || !due)
    throw new ConflictError(
      mine.length ? 'errors.attendance.lateDecided' : 'errors.attendance.lateNotDue',
    );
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
): Promise<string> {
  const t = trustedSession(s);
  const { person, due } = found;
  const directory = await loadDirectory(t, [input.personId], person.from, person.to);
  const book = await policyBook(t);
  const versionIds = [
    ...new Set(
      [...due.allowanceDates, ...due.arrivalDates].flatMap((date) => {
        const seat = directory.seatOf(input.personId, date);
        return seat
          ? (readLatePolicy(book, seat.gradeCode, seat.locationCode, date)?.versionIds ?? [])
          : [];
      }),
    ),
  ].sort();
  const seat = directory.seatOf(input.personId, due.date);
  const confirmed = decision.decision === 'confirmed';
  // A row whose deduction was turned down makes way for this decision, and stays as history.
  await t.tx
    .update(attendanceLateDecisions)
    .set({ decision: 'void', updatedAt: new Date() })
    .where(
      and(
        eq(attendanceLateDecisions.orgId, s.actor.orgId),
        eq(attendanceLateDecisions.personId, input.personId),
        eq(attendanceLateDecisions.monthFrom, person.from),
        eq(attendanceLateDecisions.ordinal, due.ordinal),
        inArray(attendanceLateDecisions.decision, ['confirmed', 'dismissed']),
      ),
    );
  const values = {
    orgId: s.actor.orgId,
    personId: input.personId,
    monthFrom: person.from,
    ordinal: due.ordinal,
    workDate: due.date,
    arrivalDates: due.arrivalDates,
    allowanceDates: due.allowanceDates,
    milliDays: due.milliDays,
    leaveTypeCode: due.leaveTypeCode,
    leaveMilli: confirmed ? due.leaveMilli : 0,
    lopMilli: confirmed ? due.lopMilli : 0,
    ...decision,
    versionIds,
    legalEntityId: seat?.legalEntityId ?? null,
    departmentId: seat?.departmentId ?? null,
    createdBy: s.actor.userId,
    updatedBy: s.actor.userId,
  };
  const [row] = await t.tx
    .insert(attendanceLateDecisions)
    .values(values)
    .returning({ id: attendanceLateDecisions.id });
  await s.audit({
    action: `attendance.late_deduction.${decision.decision}`,
    entityType: AUDIT.late,
    entityId: row!.id,
    after: {
      personId: input.personId,
      workDate: due.date,
      ordinal: due.ordinal,
      arrivalDates: due.arrivalDates,
      leaveMilli: values.leaveMilli,
      lopMilli: values.lopMilli,
      versionIds,
    },
  });
  return row!.id;
}

/**
 * Records the loss-of-pay part of one decision and notes it on the row. The reference is the
 * decision's own, so a repeat adds nothing.
 */
async function recordLoss(
  s: ScopedSession,
  decision: { id: string; personId: string; date: string; milliDays: number; dates: string[] },
): Promise<void> {
  const t = trustedSession(s);
  const made = await lateLedgerInUse()!.recordLossOfPay!(s, {
    personId: decision.personId,
    date: decision.date,
    milliDays: decision.milliDays,
    reason: `Late arrivals: ${decision.dates.join(', ')}`,
    ref: `attendance.late:${decision.id}`,
  });
  await t.tx
    .update(attendanceLateDecisions)
    .set({ lossOfPayId: made.id, lossOfPayRefusal: null, updatedAt: new Date() })
    .where(
      and(
        eq(attendanceLateDecisions.orgId, s.actor.orgId),
        eq(attendanceLateDecisions.id, decision.id),
      ),
    );
}

/**
 * Records the loss of pay of confirmed decisions whose leave part has since been approved. One the
 * leave module refuses keeps the reason on its row, for the review screen; it is tried again on the
 * next run and does not stop the rest. Takes a trusted session.
 */
export async function settleLateLossOfPay(
  s: ScopedSession,
): Promise<{ recorded: number; refused: number }> {
  const result = { recorded: 0, refused: 0 };
  if (!lateLedgerInUse()?.recordLossOfPay) return result;
  const waiting = () =>
    and(
      eq(attendanceLateDecisions.orgId, s.actor.orgId),
      inArray(attendanceLateDecisions.decision, ['confirmed', 'reversed']),
      gt(attendanceLateDecisions.lopMilli, 0),
      isNull(attendanceLateDecisions.lossOfPayId),
      isNotNull(attendanceLateDecisions.leaveAdjustmentId),
    );
  const found = await s.tx
    .select({ id: attendanceLateDecisions.id, personId: attendanceLateDecisions.personId })
    .from(attendanceLateDecisions)
    .where(waiting())
    .orderBy(asc(attendanceLateDecisions.personId), asc(attendanceLateDecisions.createdAt));
  for (const { id: decisionId, personId } of found) {
    await s.tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`attendance:late:${s.actor.orgId}:${personId}`}))`,
    );
    const [row] = await s.tx
      .select()
      .from(attendanceLateDecisions)
      .where(and(waiting(), eq(attendanceLateDecisions.id, decisionId)));
    if (!row) continue;
    const standing = standingOf(row, await debitStatusesOf(s, [row]));
    if (standing?.status !== 'confirmed' || standing.leaveStatus !== 'approved') continue;
    try {
      await s.tx.transaction(async (tx) => {
        const step = new ScopedSession(tx, s.actor, getFieldCipher());
        await recordLoss(step, {
          id: row.id,
          personId,
          date: row.workDate,
          milliDays: row.lopMilli,
          dates: row.arrivalDates,
        });
        await step.audit({
          action: 'attendance.late_deduction.loss_of_pay_recorded',
          entityType: AUDIT.late,
          entityId: row.id,
          after: { personId, workDate: row.workDate, lopMilli: row.lopMilli },
        });
      });
      result.recorded += 1;
    } catch (error) {
      result.refused += 1;
      console.error('[attendance] late loss of pay not recorded', row.id, (error as Error).name);
      const why = error instanceof DomainError ? error.code : 'errors.attendance.lateLopFailed';
      await s.tx
        .update(attendanceLateDecisions)
        .set({ lossOfPayRefusal: why, updatedAt: new Date() })
        .where(
          and(
            eq(attendanceLateDecisions.orgId, s.actor.orgId),
            eq(attendanceLateDecisions.id, row.id),
          ),
        );
    }
  }
  return result;
}

/** Takes a proposed deduction through the leave module's ways in and keeps the decision. */
async function take(
  s: ScopedSession,
  input: DecisionInput,
  found: { person: LatePersonMonth; due: LateDeductionView },
): Promise<void> {
  const { due } = found;
  if (due.blocked === 'correction_pending')
    throw new ConflictError('errors.attendance.lateCorrectionPending');
  const t = trustedSession(s);
  await assertPeriodOpen(t, { personId: input.personId, date: due.date });
  const ledger = lateLedgerInUse();
  if (due.lopMilli > 0 && !ledger?.recordLossOfPay)
    throw new ConflictError('errors.attendance.lateLopWayMissing');
  if (due.leaveMilli > 0 && !ledger) throw new ConflictError('errors.attendance.lateLopWayMissing');
  let leaveAdjustmentId: string | null = null;
  if (due.leaveMilli > 0) {
    leaveAdjustmentId = (
      await ledger!.debitLeave(s, {
        personId: input.personId,
        leaveTypeCode: due.leaveTypeCode!,
        milliDays: due.leaveMilli,
        reason: `Late arrivals: ${due.arrivalDates.join(', ')}`,
      })
    ).id;
  }
  const decisionId = await store(s, input, found, {
    decision: 'confirmed',
    reason: null,
    leaveAdjustmentId,
    lossOfPayId: null,
  });
  // With no leave part there is no approval to wait for.
  if (due.lopMilli > 0 && !leaveAdjustmentId)
    await recordLoss(s, {
      id: decisionId,
      personId: input.personId,
      date: due.date,
      milliDays: due.lopMilli,
      dates: due.arrivalDates,
    });
}

/** Applies a proposed deduction. Needs `attendance.late.decide` for the person. */
export async function confirmLateDeduction(
  s: ScopedSession,
  input: DecisionInput,
  options: Options = {},
): Promise<void> {
  await take(s, input, await open(s, input, options.now ?? clockNow()));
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

/**
 * Gives back a confirmed deduction, the way it was taken: a leave adjustment the other way (which a
 * second person approves) and a reversal of the loss of pay. Needs `attendance.late.reverse`.
 */
export async function reverseLateDeduction(
  s: ScopedSession,
  input: DecisionInput & { reason: string },
  options: Options = {},
): Promise<void> {
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 500)
    throw new ValidationError('errors.attendance.reasonLength');
  const person = await lockMonth(s, p['attendance.late.reverse'], input, options.now ?? clockNow());
  const shown = person?.deductions.find(
    (d) => d.ordinal === input.ordinal && d.status === 'confirmed',
  );
  if (!person || !shown) throw new ConflictError('errors.attendance.lateNotConfirmed');
  // A deduction still waiting for its approval is turned down there, not given back.
  if (shown.leaveStatus === 'pending')
    throw new ConflictError('errors.attendance.lateDebitPending');
  const t = trustedSession(s);
  const row = (await decisionsOf(t, input, person.from))
    .filter((d) => d.decision !== 'void')
    .at(-1)!;
  const ledger = lateLedgerInUse();
  const why = `Late-arrival deduction given back: ${reason}`;
  let reversalAdjustmentId: string | null = null;
  let reversalLossOfPayId = row.reversalLossOfPayId;
  if (row.leaveMilli > 0) {
    if (!ledger) throw new ConflictError('errors.attendance.lateLopWayMissing');
    reversalAdjustmentId = (
      await ledger.creditLeave(s, {
        personId: input.personId,
        leaveTypeCode: row.leaveTypeCode!,
        milliDays: row.leaveMilli,
        reason: why,
      })
    ).id;
  }
  if (row.lopMilli > 0 && row.lossOfPayId && !reversalLossOfPayId) {
    if (!ledger?.reverseLossOfPay) throw new ConflictError('errors.attendance.lateLopWayMissing');
    reversalLossOfPayId = (await ledger.reverseLossOfPay(s, { id: row.lossOfPayId, reason: why }))
      .id;
  }
  await t.tx
    .update(attendanceLateDecisions)
    .set({
      decision: 'reversed',
      reversalReason: reason,
      reversedBy: s.actor.userId,
      reversedAt: new Date(),
      reversalAdjustmentId,
      reversalLossOfPayId,
      updatedAt: new Date(),
    })
    .where(
      and(eq(attendanceLateDecisions.orgId, s.actor.orgId), eq(attendanceLateDecisions.id, row.id)),
    );
  await s.audit({
    action: 'attendance.late_deduction.reversed',
    entityType: AUDIT.late,
    entityId: row.id,
    after: { personId: input.personId, leaveMilli: row.leaveMilli, lopMilli: row.lopMilli, reason },
  });
}

export interface OpenLateDeduction {
  personId: string;
  date: string;
  ordinal: number;
  /**
   * Not decided yet, decided with its leave adjustment still waiting for approval, or approved
   * with its loss of pay not recorded yet.
   */
  kind: 'undecided' | 'awaiting_approval' | 'awaiting_loss_of_pay';
}

/**
 * Late-arrival deductions of the given people, due on a day between two dates, that would be lost if
 * the period closed now: for period close to show as open items. Takes a trusted session.
 */
export async function openLateDeductions(
  s: ScopedSession,
  input: { from: string; to: string; personIds: readonly string[] },
  options: Options = {},
): Promise<OpenLateDeduction[]> {
  const out = new Map<string, OpenLateDeduction>();
  for (let month = input.from.slice(0, 7); month <= input.to.slice(0, 7);) {
    const built = await build(s, { month, personIds: input.personIds }, options.now ?? clockNow());
    for (const person of built.people) {
      for (const d of person.deductions) {
        if (d.date < input.from || d.date > input.to) continue;
        const kind =
          d.status === 'proposed'
            ? 'undecided'
            : d.status !== 'confirmed'
              ? null
              : d.leaveStatus === 'pending'
                ? 'awaiting_approval'
                : d.lopMilli > 0 && !d.lopRecorded
                  ? 'awaiting_loss_of_pay'
                  : null;
        if (kind)
          out.set(`${person.personId}|${d.date}|${d.ordinal}`, {
            personId: person.personId,
            date: d.date,
            ordinal: d.ordinal,
            kind,
          });
      }
    }
    month = addDays(monthRange(month).to, 1).slice(0, 7);
  }
  return [...out.values()];
}

export type LateChoice = DecisionInput &
  ({ choice: 'confirm' } | { choice: 'dismiss'; reason: string });

export interface LateOutcome extends DecisionInput {
  /** The error code of why this one was left as it was; null when it was decided. */
  refused: string | null;
}

/**
 * Decides many deductions in one call: the month is worked out once for everyone in it, not once a
 * person. One that cannot be decided is reported and left; the others still go through. Needs
 * `attendance.late.decide` for every person named.
 */
export async function decideLateDeductions(
  s: ScopedSession,
  input: { decisions: readonly LateChoice[] },
  options: Options = {},
): Promise<LateOutcome[]> {
  const right = p['attendance.late.decide'];
  if (!can(s, right)) throw new AccessDeniedError();
  if (input.decisions.some((d) => !MONTH.test(d.month)))
    throw new ValidationError('errors.attendance.badDate');
  if (
    input.decisions.some((d) => {
      if (d.choice !== 'dismiss') return false;
      const length = d.reason.trim().length;
      return length < 5 || length > 500;
    })
  )
    throw new ValidationError('errors.attendance.reasonLength');
  const at = options.now ?? clockNow();
  const ids = [...new Set(input.decisions.map((d) => d.personId))].sort();
  if (ids.length === 0) return [];
  const condition = await personCondition(s, right);
  const visible = await s.tx
    .select({ id: people.id, userId: people.userId })
    .from(people)
    .where(and(condition, inArray(people.id, ids)));
  if (visible.length !== ids.length) throw new NotFoundError();
  // The same locks as a single decision, in one order, so two batches cannot block each other.
  for (const id of ids)
    await s.tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`attendance:late:${s.actor.orgId}:${id}`}))`,
    );
  const own = new Set(
    visible.filter((x) => s.actor.userId && x.userId === s.actor.userId).map((x) => x.id),
  );
  const out: LateOutcome[] = [];
  for (const month of [...new Set(input.decisions.map((d) => d.month))].sort()) {
    const mine = input.decisions.filter((d) => d.month === month);
    const built = await build(
      s,
      { month, personIds: [...new Set(mine.map((d) => d.personId))] },
      at,
    );
    const byPerson = new Map(built.people.map((x) => [x.personId, x]));
    const changed = new Set<string>();
    for (const d of mine) {
      const target = { personId: d.personId, month: d.month, ordinal: d.ordinal };
      const refuse = (code: string) =>
        out.push({ ...target, refused: `errors.attendance.${code}` });
      if (own.has(d.personId)) {
        refuse('lateOwn');
        continue;
      }
      // After one of a person's deductions is decided, the split of the next is worked out again.
      const person = changed.has(d.personId)
        ? (await build(s, { month, personIds: [d.personId] }, at)).people[0]
        : byPerson.get(d.personId);
      const due = person?.deductions.find(
        (x) => x.ordinal === d.ordinal && x.status === 'proposed',
      );
      if (!person || !due) {
        refuse('lateNotDue');
        continue;
      }
      try {
        // A savepoint: one that fails leaves nothing of itself and does not stop the rest.
        await s.tx.transaction(async (tx) => {
          const step = new ScopedSession(tx, s.actor, getFieldCipher());
          if (d.choice === 'confirm') await take(step, target, { person, due });
          else
            await store(
              step,
              target,
              { person, due },
              {
                decision: 'dismissed',
                reason: d.reason.trim(),
                leaveAdjustmentId: null,
                lossOfPayId: null,
              },
            );
        });
        changed.add(d.personId);
        out.push({ ...target, refused: null });
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        out.push({ ...target, refused: error.code });
      }
    }
  }
  return out;
}

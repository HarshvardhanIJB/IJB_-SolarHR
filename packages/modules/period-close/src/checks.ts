import { and, eq, gt, gte, inArray, isNotNull, isNull, lte, or } from '@solarhr/db/orm';
import {
  attendanceDutyRequests,
  employments,
  people,
  periodCloseOvertime,
  periodClosePeriods,
  periodCloseSnapshots,
  settlementOvertimeOwed,
  settlements,
} from '@solarhr/db';
import { closedPersonMonth, holdsMore, paysExtra, personMonthAsOf } from './closed-months';
import { ConflictError, overtimeRulesOn, type ScopedSession } from '@solarhr/core';
import { recomputeDays, restDaysOwedTo } from '@solarhr/module-attendance';
import { convertAbsenceToLossOfPay } from '@solarhr/module-leave';
import { withCloseItems } from './close-items';
import { approvedUncounted, uncomputedOvertime } from './overtime';
import { registerWaits } from './overtime-register';
import { earlierHolidayWorkOpen } from './snapshot';
import { require_, trustedSession } from './context';
import { now as clockNow } from './clock';
import { periodClosePermissions as p } from './permissions';
import { periodRow } from './periods';
import {
  loadPeriodState,
  settleStatusOf,
  unresolvedFor,
  type Issue,
  type PeriodState,
} from './state';
import type { PeriodStatus } from './pure';

/*
 * Pre-close checks (ATT-09), listed plainly. Blocking items must be cleared before the close can
 * be prepared and are checked again when it is approved; information items are shown so nothing
 * surprises the approver.
 */

export type CheckKey =
  | 'not_ended'
  | 'levels_unsigned'
  | 'stale_signoffs'
  | 'absences_unresolved'
  | 'requests_pending'
  | 'overtime_pending'
  | 'claim_missing'
  | 'approved_uncounted'
  | 'duty_waiting'
  | 'register_unverified'
  | 'rest_day_overdue'
  | 'earlier_period_open'
  | 'leaver_extra_owed'
  | 'overtime_uncomputed'
  | 'proposal_unanswered'
  | 'missing_punches'
  | 'joined_or_left';

export interface CheckItem {
  personId: string;
  personName: string;
  date: string | null;
  /** Issue kind, group key or what changed. */
  kind: string;
  refId?: string | undefined;
  /** A day of the month whose run is waited for, where the kind's words name it. */
  month?: string | undefined;
}

export interface Check {
  /** One of `CheckKey`, or the key of a registered close item source. */
  key: CheckKey | (string & {});
  /** Set by a registered source: where the check's words are. */
  messageKey?: string;
  blocking: boolean;
  count: number;
  items: CheckItem[];
}

export interface CloseChecks {
  periodId: string;
  status: PeriodStatus;
  today: string;
  ended: boolean;
  people: number;
  /** Blocking items that remain. */
  blocking: number;
  canPrepare: boolean;
  checks: Check[];
}

const MAX_ITEMS = 200;

export function evaluateChecks(
  state: PeriodState,
  issues: readonly Issue[],
  pendingOvertime: readonly { personId: string }[],
  uncounted: readonly { personId: string; date: string; reason: string }[] = [],
  waiting: readonly { personId: string; date: string; id: string; status: string }[] = [],
  /** What overtime holds the close with, only where the company has chosen that it does. */
  overtime: {
    unverified: readonly string[];
    overdueRest: readonly { personId: string; workedOn: string }[];
    unanswered: readonly { personId: string; date: string }[];
    earlierOpen: readonly { personId: string; date: string }[];
    leaversOwed: readonly {
      personId: string;
      personName: string;
      date: string;
      rehired: boolean;
      more: boolean;
      lastDay: string;
    }[];
    uncomputed: readonly { personId: string; date: string }[];
  } = {
    unverified: [],
    overdueRest: [],
    unanswered: [],
    earlierOpen: [],
    leaversOwed: [],
    uncomputed: [],
  },
): CloseChecks {
  const { period } = state;
  const name = (id: string) => state.names.get(id) ?? '';
  const checks: Check[] = [];
  const add = (key: CheckKey, blocking: boolean, items: CheckItem[]): void => {
    checks.push({ key, blocking, count: items.length, items: items.slice(0, MAX_ITEMS) });
  };
  if (!state.ended) {
    add('not_ended', true, [
      { personId: '', personName: '', date: period.toDate, kind: 'not_ended' },
    ]);
  }
  add(
    'levels_unsigned',
    true,
    state.people
      .filter((x) => state.memberState.get(x.personId) === 'unconfirmed')
      .map((x) => ({
        personId: x.personId,
        personName: x.fullName,
        date: null,
        kind: state.line.groupOf[x.personId] ?? 'hr',
      })),
  );
  add(
    'stale_signoffs',
    true,
    state.people
      .filter((x) => state.memberState.get(x.personId) === 'stale')
      .map((x) => ({
        personId: x.personId,
        personName: x.fullName,
        date: null,
        kind: state.line.groupOf[x.personId] ?? 'hr',
      })),
  );
  const of = (kinds: string[]) =>
    issues
      .filter((i) => kinds.includes(i.kind))
      .map((i) => ({
        personId: i.personId,
        personName: name(i.personId),
        date: i.date,
        kind: i.kind,
        refId: i.refId,
      }));
  add('absences_unresolved', true, of(['absence', 'half_day']));
  add('requests_pending', true, of(['regularisation', 'leave_request', 'holiday_work']));
  add(
    'overtime_pending',
    true,
    pendingOvertime.map((o) => ({
      personId: o.personId,
      personName: name(o.personId),
      date: null,
      kind: 'overtime',
    })),
  );
  // A closed month refuses its approval, so a request still waiting would be lost.
  add(
    'duty_waiting',
    true,
    waiting.map((w) => ({
      personId: w.personId,
      personName: name(w.personId),
      date: w.date,
      kind: w.status === 'sent_back' ? 'duty_sent_back' : 'duty_pending',
      refId: w.id,
    })),
  );
  // Listed only where the company has chosen that they hold the close, and something does.
  if (overtime.unverified.length > 0)
    add(
      'register_unverified',
      true,
      overtime.unverified.map((id) => ({
        personId: id,
        personName: name(id),
        date: null,
        kind: 'register_unverified',
      })),
    );
  if (overtime.overdueRest.length > 0)
    add(
      'rest_day_overdue',
      true,
      overtime.overdueRest.map((o) => ({
        personId: o.personId,
        personName: name(o.personId),
        date: o.workedOn,
        kind: 'rest_day_overdue',
      })),
    );
  // Holiday pay of an open month stands against this month's overtime: that month closes first.
  if (overtime.earlierOpen.length > 0)
    add(
      'earlier_period_open',
      true,
      overtime.earlierOpen.map((o) => ({
        personId: o.personId,
        personName: name(o.personId),
        date: o.date,
        kind: 'earlier_period_open',
      })),
    );
  // Approved days of time over that no row holds: a close now would leave them unpaid.
  if (overtime.uncomputed.length > 0)
    add(
      'overtime_uncomputed',
      true,
      overtime.uncomputed.map((o) => ({
        personId: o.personId,
        personName: name(o.personId),
        date: o.date,
        kind: 'overtime_uncomputed',
      })),
    );
  // Listed on every month's close until paid: it must not be forgotten, and holds nothing up.
  if (overtime.leaversOwed.length > 0)
    add(
      'leaver_extra_owed',
      false,
      overtime.leaversOwed.map((o) => ({
        personId: o.personId,
        personName: o.personName,
        date: o.date,
        month: o.lastDay,
        kind: o.more
          ? 'leaver_owed_difference'
          : o.rehired
            ? 'leaver_rehired_owed'
            : 'leaver_extra_owed',
      })),
    );
  // Listed, never holding the close: they lapse with it.
  if (overtime.unanswered.length > 0)
    add(
      'proposal_unanswered',
      false,
      overtime.unanswered.map((u) => ({
        personId: u.personId,
        personName: name(u.personId),
        date: u.date,
        kind: 'proposal_unanswered',
      })),
    );
  const gaveNothing = (missing: boolean) =>
    uncounted
      .filter((u) => (u.reason === 'no_claim') === missing)
      .map((u) => ({
        personId: u.personId,
        personName: name(u.personId),
        date: u.date,
        kind: u.reason,
      }));
  // Comp off with no claim would be lost once the month is used; the rest is for HR to see.
  add('claim_missing', true, gaveNothing(true));
  add('approved_uncounted', false, gaveNothing(false));
  add('missing_punches', false, of(['missing_punch']));
  add(
    'joined_or_left',
    false,
    state.people.flatMap((x): CheckItem[] => {
      const items: CheckItem[] = [];
      if (x.employedFrom > period.fromDate)
        items.push({
          personId: x.personId,
          personName: x.fullName,
          date: x.employedFrom,
          kind: 'joined',
        });
      if (x.employedTo !== null && x.employedTo < period.toDate)
        items.push({
          personId: x.personId,
          personName: x.fullName,
          date: x.employedTo,
          kind: 'left',
        });
      return items;
    }),
  );
  const shown = checks.filter((c) => c.count > 0 || c.blocking);
  const blocking = checks.filter((c) => c.blocking).reduce((n, c) => n + c.count, 0);
  return {
    periodId: period.id,
    status: period.status as PeriodStatus,
    today: state.today,
    ended: state.ended,
    people: state.people.length,
    blocking,
    canPrepare: blocking === 0 && period.status === 'ready',
    checks: shown,
  };
}

/** Extra-work requests dated in the period that nobody has decided yet (waiting or sent back). */
async function waitingDutyOf(t: ScopedSession, state: PeriodState) {
  const ids = state.people.map((x) => x.personId);
  if (ids.length === 0) return [];
  return t.tx
    .select({
      personId: attendanceDutyRequests.personId,
      date: attendanceDutyRequests.workDate,
      id: attendanceDutyRequests.id,
      status: attendanceDutyRequests.status,
    })
    .from(attendanceDutyRequests)
    .where(
      and(
        eq(attendanceDutyRequests.orgId, t.actor.orgId),
        inArray(attendanceDutyRequests.personId, ids),
        inArray(attendanceDutyRequests.status, ['pending', 'sent_back']),
        gte(attendanceDutyRequests.workDate, state.period.fromDate),
        lte(attendanceDutyRequests.workDate, state.period.toDate),
      ),
    )
    .orderBy(attendanceDutyRequests.workDate);
}

async function pendingOvertimeOf(t: ScopedSession, periodId: string) {
  return t.tx
    .select({ personId: periodCloseOvertime.personId })
    .from(periodCloseOvertime)
    .where(
      and(
        eq(periodCloseOvertime.orgId, t.actor.orgId),
        eq(periodCloseOvertime.periodId, periodId),
        eq(periodCloseOvertime.status, 'pending'),
      ),
    );
}

/** Leavers of the company whose extra work, left out of a settlement, is not paid yet. */
async function leaversOwed(t: ScopedSession, legalEntityId: string) {
  const rows = await t.tx
    .select({
      personId: settlementOvertimeOwed.personId,
      personName: people.fullName,
      date: settlementOvertimeOwed.periodFrom,
      lastDay: settlements.lastWorkingDay,
      paidAt: settlementOvertimeOwed.paidAt,
    })
    .from(settlementOvertimeOwed)
    .innerJoin(settlements, eq(settlements.id, settlementOvertimeOwed.settlementId))
    .innerJoin(people, eq(people.id, settlementOvertimeOwed.personId))
    .leftJoin(
      periodClosePeriods,
      and(
        eq(periodClosePeriods.orgId, settlementOvertimeOwed.orgId),
        eq(periodClosePeriods.legalEntityId, settlementOvertimeOwed.legalEntityId),
        eq(periodClosePeriods.fromDate, settlementOvertimeOwed.periodFrom),
      ),
    )
    .leftJoin(
      periodCloseSnapshots,
      and(
        eq(periodCloseSnapshots.periodId, periodClosePeriods.id),
        eq(periodCloseSnapshots.version, periodClosePeriods.currentVersion),
      ),
    )
    .where(
      and(
        eq(settlementOvertimeOwed.orgId, t.actor.orgId),
        eq(settlementOvertimeOwed.legalEntityId, legalEntityId),
        // Every row still open; of the paid ones only those whose month was closed again after, so
        // the list does not grow with what is long paid. One closed by hand is on no list.
        or(
          isNull(settlementOvertimeOwed.paidAt),
          and(
            isNotNull(settlementOvertimeOwed.paidRunId),
            gt(periodCloseSnapshots.createdAt, settlementOvertimeOwed.paidAt),
          ),
        ),
      ),
    )
    .orderBy(people.fullName, settlementOvertimeOwed.periodFrom);
  const owed: ((typeof rows)[number] & { rehired: boolean; more: boolean })[] = [];
  for (const row of rows) {
    // A month closed with nothing to pay owes nothing.
    const month = await closedPersonMonth(t, {
      personId: row.personId,
      legalEntityId,
      periodFrom: row.date,
    });
    // Paid: listed again only where the month was closed again since, holding more than was paid.
    const paid = row.paidAt
      ? await personMonthAsOf(t, {
          personId: row.personId,
          legalEntityId,
          periodFrom: row.date,
          at: row.paidAt,
        })
      : null;
    const more = Boolean(month && paid && holdsMore(month, paid));
    if (row.paidAt ? !more : month && !paysExtra(month)) continue;
    // Taken on again, they cannot be paid as a former employee: HR must see that.
    const [again] = await t.tx
      .select({ id: employments.id })
      .from(employments)
      .where(
        and(
          eq(employments.orgId, t.actor.orgId),
          eq(employments.personId, row.personId),
          gt(employments.startDate, row.lastDay),
        ),
      )
      .limit(1);
    owed.push({ ...row, rehired: Boolean(again), more });
  }
  return owed;
}

/** The register not yet verified and rest days overdue, where the company has made either bind. */
async function overtimeHolds(t: ScopedSession, state: PeriodState) {
  const binds = (await overtimeRulesOn(t.tx, t.actor.orgId, state.period.fromDate)).restDayBinds;
  const owed = binds
    ? await restDaysOwedTo(
        t,
        state.people.map((x) => x.personId),
        { now: clockNow() },
      )
    : [];
  const ids = state.people.map((x) => x.personId);
  const unanswered =
    ids.length === 0
      ? []
      : await t.tx
          .select({
            personId: attendanceDutyRequests.personId,
            date: attendanceDutyRequests.workDate,
          })
          .from(attendanceDutyRequests)
          .where(
            and(
              eq(attendanceDutyRequests.orgId, t.actor.orgId),
              eq(attendanceDutyRequests.status, 'proposed'),
              inArray(attendanceDutyRequests.personId, ids),
              gte(attendanceDutyRequests.workDate, state.period.fromDate),
              lte(attendanceDutyRequests.workDate, state.period.toDate),
            ),
          );
  return {
    unverified: await registerWaits(t, state.period, state.today, clockNow()),
    overdueRest: owed.filter((o) => o.overdue),
    unanswered,
    earlierOpen: await earlierHolidayWorkOpen(t, state),
    leaversOwed: await leaversOwed(t, state.period.legalEntityId),
    uncomputed: await uncomputedOvertime(t, state),
  };
}

/** Checks on a loaded state (used by the close decision, which re-runs them). */
export async function runChecks(
  t: ScopedSession,
  state: PeriodState,
  reader: ScopedSession = t,
): Promise<CloseChecks> {
  // A claim that could not be raised when its day was worked out is tried again here, before the
  // checks are judged: a day already worked out is not otherwise computed again.
  let uncounted = await approvedUncounted(t, state.period, state.records, state.today);
  const missing = uncounted.filter((u) => u.reason === 'no_claim');
  if (missing.length > 0 && state.period.status !== 'closed') {
    for (const { personId, date } of missing)
      await recomputeDays(t, { personIds: [personId], from: date, to: date, now: clockNow() });
    uncounted = await approvedUncounted(t, state.period, state.records, state.today);
  }
  const issues = await unresolvedFor(
    t,
    state,
    state.people.map((x) => x.personId),
  );
  const own = evaluateChecks(
    state,
    issues,
    await pendingOvertimeOf(t, state.period.id),
    uncounted,
    await waitingDutyOf(t, state),
    await overtimeHolds(t, state),
  );
  return withCloseItems(t, state, own, reader);
}

/** The pre-close checks of a period, in plain terms. Needs `period.period.read`. */
export async function preCloseChecks(
  s: ScopedSession,
  input: { periodId: string },
  options: { now?: Date } = {},
): Promise<CloseChecks> {
  require_(s, p['period.period.read']);
  const t = trustedSession(s);
  const period = await periodRow(s, input.periodId);
  const state = await loadPeriodState(t, period, options.now ?? clockNow());
  if (period.status !== 'closed') await settleStatusOf(t, state);
  return runChecks(t, state, s);
}

export interface ConversionResult {
  converted: number;
  failed: number;
}

/**
 * Turns every unexplained absence and half day of the period into loss of pay in one action,
 * through leave's conversion (one entry per day, audited). Days that already have loss of pay, leave
 * or a regularised punch are not unexplained and are left alone. Needs `period.close.prepare` and,
 * because leave decides, `leave.lop.manage`.
 */
export async function convertRemainingAbsences(
  s: ScopedSession,
  input: { periodId: string; reason: string },
  options: { now?: Date } = {},
): Promise<ConversionResult> {
  require_(s, p['period.close.prepare']);
  const at = options.now ?? clockNow();
  const t = trustedSession(s);
  const period = await periodRow(s, input.periodId);
  if (period.status === 'closed') throw new ConflictError('errors.periodClose.periodClosed');
  const state = await loadPeriodState(t, period, at);
  const issues = (
    await unresolvedFor(
      t,
      state,
      state.people.map((x) => x.personId),
    )
  ).filter((i) => (i.kind === 'absence' || i.kind === 'half_day') && i.date);
  const result: ConversionResult = { converted: 0, failed: 0 };
  for (const issue of issues) {
    try {
      await convertAbsenceToLossOfPay(
        s,
        { personId: issue.personId, date: issue.date!, reason: input.reason },
        { now: at },
      );
      result.converted += 1;
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      result.failed += 1;
    }
  }
  return result;
}

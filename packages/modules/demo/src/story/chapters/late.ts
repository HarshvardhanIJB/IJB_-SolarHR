import { and, eq, inArray, isNotNull } from '@solarhr/db/orm';
import { attendanceLateDecisions, people } from '@solarhr/db';
import {
  decideLateDeductions,
  lateReview,
  settleLateLossOfPay,
  type LateChoice,
} from '@solarhr/module-attendance';
import { ADJUSTMENT_ENTITY, balancesFor, requestAdjustment } from '@solarhr/module-leave';
import { preCloseChecks } from '@solarhr/module-period-close';
import { LATE_CLOSE_ITEMS, registerLateCloseItems } from '@solarhr/module-statutory';
import type { StoryContext, Tally } from '../context';
import { HR, HR_CHECKER } from './shared';

/*
 * The late-arrival rule at work in the demo, on a handful of planned cases: one confirmed against
 * casual leave, one whose person has no casual leave left (so it would be loss of pay), one waived,
 * and one that stays within the allowance. The period close holds for late deductions as it does on
 * the site, and the demo's HR decides them all in one call before each close.
 */

const CONFIRMED = 'Rajesh Demo-Gupta';
const NO_LEAVE_LEFT = 'Sneha Demo-Kulkarni';
const WAIVED = 'Arjun Demo-Desai';
const WITHIN = 'Pooja Demo-Nair';

/** Late mornings of a month of the story (its index), from the third of the month. */
export const LATE_CASES = [
  { name: CONFIRMED, month: 1, days: 4 },
  { name: WAIVED, month: 2, days: 4 },
  { name: NO_LEAVE_LEFT, month: 2, days: 4 },
  { name: WITHIN, month: 2, days: 2 },
];
export const LATE_NAMES = new Set(LATE_CASES.map((x) => x.name));

/** Takes a person's casual leave to nothing, so that their deduction has none to come from. */
async function useUpCasualLeave(ctx: StoryContext, personId: string, at: Date): Promise<void> {
  const balance = (await ctx.as(HR, (s) => balancesFor(s, { personId, asOf: ctx.today }))).find(
    (b) => b.code === 'CL',
  );
  const left = balance ? balance.availableMilli - balance.pendingMilli : 0;
  if (!balance || left <= 0) return;
  const row = await ctx.as(HR, (s) =>
    requestAdjustment(
      s,
      {
        personId,
        leaveTypeId: balance.leaveTypeId,
        milliDays: -left,
        reason: 'Casual leave already used, carried over from the earlier records.',
      },
      { now: at },
    ),
  );
  await ctx.approveAll(ADJUSTMENT_ENTITY, row.id, [HR_CHECKER, 'admin'], at);
}

export async function decideLateArrivals(
  ctx: StoryContext,
  tally: Tally,
  periodId: string,
  at: Date,
): Promise<void> {
  registerLateCloseItems();
  const checks = await ctx.as(HR, (s) => preCloseChecks(s, { periodId }, { now: at }));
  const open = (checks.checks.find((c) => c.key === LATE_CLOSE_ITEMS)?.items ?? []).flatMap(
    (item) => {
      const ordinal = Number((item.refId ?? '').split(':')[1]);
      // The demo's rule counts calendar months.
      return item.date && ordinal
        ? [{ personId: item.personId, month: item.date.slice(0, 7), ordinal }]
        : [];
    },
  );
  if (open.length === 0) return;
  const names = new Map(
    (
      await ctx.db
        .select({ id: people.id, name: people.fullName })
        .from(people)
        .where(
          inArray(
            people.id,
            open.map((x) => x.personId),
          ),
        )
    ).map((x) => [x.id, x.name]),
  );
  for (const item of open)
    if (names.get(item.personId) === NO_LEAVE_LEFT) await useUpCasualLeave(ctx, item.personId, at);

  const decisions: LateChoice[] = [];
  for (const item of open) {
    const review = await ctx.as(HR, (s) =>
      lateReview(s, { month: item.month, personId: item.personId }, { now: at }),
    );
    const due = review.people[0]?.deductions.find(
      (d) => d.ordinal === item.ordinal && d.status === 'proposed',
    );
    // A correction still waiting holds the close by itself.
    if (!due || due.blocked === 'correction_pending') continue;
    const name = names.get(item.personId);
    const reason =
      due.blocked === 'lop_way_missing'
        ? 'Waived: no casual leave is left, so this would be loss of pay.'
        : name === CONFIRMED || name === NO_LEAVE_LEFT
          ? null
          : 'Waived: the site bus ran late on those days.';
    decisions.push(
      reason === null ? { ...item, choice: 'confirm' } : { ...item, choice: 'dismiss', reason },
    );
  }
  let outcome = await ctx.as(HR, (s) => decideLateDeductions(s, { decisions }, { now: at }));
  // Nobody decides their own: the second HR person takes those.
  const own = outcome.filter((x) => x.refused === 'errors.attendance.lateOwn');
  if (own.length > 0) {
    const again = decisions.filter((d) =>
      own.some((x) => x.personId === d.personId && x.ordinal === d.ordinal && x.month === d.month),
    );
    outcome = [
      ...outcome.filter((x) => x.refused === null),
      ...(await ctx.as(HR_CHECKER, (s) =>
        decideLateDeductions(s, { decisions: again }, { now: at }),
      )),
    ];
  }
  for (const done of outcome.filter((x) => x.refused === null)) {
    const made = decisions.find(
      (d) => d.personId === done.personId && d.ordinal === done.ordinal && d.month === done.month,
    )!;
    tally.add(made.choice === 'confirm' ? 'late deductions confirmed' : 'late deductions waived');
  }
  // The second HR person approves the leave each confirmed one takes.
  for (const row of await ctx.db
    .select({ id: attendanceLateDecisions.leaveAdjustmentId })
    .from(attendanceLateDecisions)
    .where(
      and(
        eq(attendanceLateDecisions.orgId, ctx.orgId),
        eq(attendanceLateDecisions.decision, 'confirmed'),
        isNotNull(attendanceLateDecisions.leaveAdjustmentId),
        inArray(
          attendanceLateDecisions.personId,
          open.map((x) => x.personId),
        ),
      ),
    ))
    await ctx.approveAll(ADJUSTMENT_ENTITY, row.id!, [HR_CHECKER, HR, 'admin'], at);
  // Loss of pay that waited for that approval: the worker's step, run here.
  await ctx.asSystem(settleLateLossOfPay);
}

import { and, desc, eq } from '@solarhr/db/orm';
import { attendanceLateDecisions } from '@solarhr/db';
import {
  confirmLateDeduction,
  dismissLateDeduction,
  lateReview,
} from '@solarhr/module-attendance';
import { ADJUSTMENT_ENTITY } from '@solarhr/module-leave';
import { preCloseChecks } from '@solarhr/module-period-close';
import { LATE_CLOSE_ITEMS, registerLateCloseItems } from '@solarhr/module-statutory';
import type { StoryContext, Tally } from '../context';
import { HR, HR_CHECKER } from './shared';

/*
 * The late-arrival rule at work in the demo: the period close holds for late deductions as it does on
 * the site, and before each close the demo's HR decides every one. Most are confirmed, and the second
 * HR person approves the casual leave taken; a second deduction of a month, and one with no leave to
 * take it from, is waived with the reason.
 */
export async function decideLateArrivals(
  ctx: StoryContext,
  tally: Tally,
  periodId: string,
  at: Date,
): Promise<void> {
  registerLateCloseItems();
  const checks = await ctx.as(HR, (s) => preCloseChecks(s, { periodId }, { now: at }));
  const open = checks.checks.find((c) => c.key === LATE_CLOSE_ITEMS)?.items ?? [];
  for (const item of open) {
    const [personId, ordinalText] = (item.refId ?? '').split(':');
    if (!personId || !ordinalText || !item.date) continue;
    // The demo's rule counts calendar months.
    const input = { personId, month: item.date.slice(0, 7), ordinal: Number(ordinalText) };
    const view = async (login: string) =>
      (
        await ctx.as(login, (s) =>
          lateReview(s, { month: input.month, personId }, { now: at }),
        )
      ).people[0]?.deductions.find((d) => d.ordinal === input.ordinal);
    let by = HR;
    let due = await view(by);
    // Nobody decides their own: HR's late arrivals go to the second HR person.
    if (due?.blocked === 'own') {
      by = HR_CHECKER;
      due = await view(by);
    }
    if (!due) continue;
    if (due.status === 'proposed') {
      // A correction still waiting holds the close by itself.
      if (due.blocked === 'correction_pending') continue;
      if (due.ordinal > 1 || due.lopMilli > 0) {
        const reason =
          due.lopMilli > 0
            ? 'Waived: there was no casual leave left to take it from.'
            : 'Waived: the site bus ran late on those days.';
        await ctx.as(by, (s) => dismissLateDeduction(s, { ...input, reason }, { now: at }));
        tally.add('late deductions waived');
        continue;
      }
      await ctx.as(by, (s) => confirmLateDeduction(s, input, { now: at }));
      tally.add('late deductions confirmed');
    }
    const [made] = await ctx.db
      .select({ adjustmentId: attendanceLateDecisions.leaveAdjustmentId })
      .from(attendanceLateDecisions)
      .where(
        and(
          eq(attendanceLateDecisions.orgId, ctx.orgId),
          eq(attendanceLateDecisions.personId, personId),
          eq(attendanceLateDecisions.ordinal, input.ordinal),
          eq(attendanceLateDecisions.decision, 'confirmed'),
        ),
      )
      .orderBy(desc(attendanceLateDecisions.createdAt))
      .limit(1);
    if (made?.adjustmentId)
      await ctx.approveAll(ADJUSTMENT_ENTITY, made.adjustmentId, [HR_CHECKER, HR, 'admin'], at);
  }
}

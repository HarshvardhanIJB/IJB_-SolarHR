import { and, eq, gt, inArray, ne } from '@solarhr/db/orm';
import { employments, settlementOvertimeOwed, settlements } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { closedPersonMonth, paysExtra } from './closed-months';

/**
 * How the extra work a settlement left out of a month's pay reaches the person: paid after exit, or,
 * for someone taken on again later, whom no payment after exit pays, by an adjustment HR still owes
 * or has settled.
 */
export type LeftOutOfPay = 'after_exit' | 'owed_by_adjustment' | 'settled_by_adjustment';

/**
 * Whose extra work of a month a settlement left out of that month's pay: the register and the
 * comparison say so of them. Not the dead, whom payroll pays nothing; not someone taken on again
 * within the month, whose new job's run pays it; not a month closed with nothing to pay.
 */
export async function paidAfterExitPeople(
  t: ScopedSession,
  period: { legalEntityId: string; fromDate: string; toDate: string },
): Promise<Map<string, LeftOutOfPay>> {
  const orgId = t.actor.orgId;
  const rows = await t.tx
    .select({
      personId: settlementOvertimeOwed.personId,
      employmentId: settlements.employmentId,
      lastDay: settlements.lastWorkingDay,
      adjustedAt: settlementOvertimeOwed.adjustedAt,
      paidRunId: settlementOvertimeOwed.paidRunId,
    })
    .from(settlementOvertimeOwed)
    .innerJoin(settlements, eq(settlements.id, settlementOvertimeOwed.settlementId))
    .where(
      and(
        eq(settlementOvertimeOwed.orgId, orgId),
        eq(settlementOvertimeOwed.legalEntityId, period.legalEntityId),
        eq(settlementOvertimeOwed.periodFrom, period.fromDate),
        inArray(settlements.status, ['approved', 'paid']),
        ne(settlements.reason, 'death'),
      ),
    );
  const out = new Map<string, LeftOutOfPay>();
  for (const row of rows) {
    // Settled by hand: said as such whatever else holds, never as paid after exit.
    if (row.adjustedAt) {
      out.set(row.personId, 'settled_by_adjustment');
      continue;
    }
    const [again] = await t.tx
      .select({ startDate: employments.startDate })
      .from(employments)
      .where(
        and(
          eq(employments.orgId, orgId),
          eq(employments.personId, row.personId),
          ne(employments.id, row.employmentId),
          gt(employments.startDate, row.lastDay),
        ),
      )
      .orderBy(employments.startDate)
      .limit(1);
    if (again && again.startDate <= period.toDate) continue;
    const month = await closedPersonMonth(t, {
      personId: row.personId,
      legalEntityId: period.legalEntityId,
      periodFrom: period.fromDate,
    });
    if (month && !paysExtra(month)) continue;
    out.set(row.personId, !again || row.paidRunId ? 'after_exit' : 'owed_by_adjustment');
  }
  return out;
}

import { and, eq, gt, inArray, lte, ne } from '@solarhr/db/orm';
import { employments, settlementOvertimeOwed, settlements } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { closedPersonMonth, paysExtra } from './closed-months';

/**
 * Whose extra work of a month a settlement left out of that month's pay, to be paid after exit: the
 * register and the comparison say so of them. Not the dead, whom payroll pays nothing; not someone
 * taken on again within the month, whose new job's run pays it; not a month closed with nothing to pay.
 */
export async function paidAfterExitPeople(
  t: ScopedSession,
  period: { legalEntityId: string; fromDate: string; toDate: string },
): Promise<Set<string>> {
  const orgId = t.actor.orgId;
  const rows = await t.tx
    .select({
      personId: settlementOvertimeOwed.personId,
      employmentId: settlements.employmentId,
      lastDay: settlements.lastWorkingDay,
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
  const out = new Set<string>();
  for (const row of rows) {
    const [again] = await t.tx
      .select({ id: employments.id })
      .from(employments)
      .where(
        and(
          eq(employments.orgId, orgId),
          eq(employments.personId, row.personId),
          ne(employments.id, row.employmentId),
          gt(employments.startDate, row.lastDay),
          lte(employments.startDate, period.toDate),
        ),
      )
      .limit(1);
    if (again) continue;
    const month = await closedPersonMonth(t, {
      personId: row.personId,
      legalEntityId: period.legalEntityId,
      periodFrom: period.fromDate,
    });
    if (month && !paysExtra(month)) continue;
    out.add(row.personId);
  }
  return out;
}

import { and, eq, isNull } from '@solarhr/db/orm';
import { payrollRuns, periodClosePeriods, settlementOvertimeOwed } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { closedPersonMonth, paysExtra } from './closed-months';

/**
 * Owed rows that hold no hours go once a run has read their closed month and found nothing to pay:
 * the month can then no longer be reopened, so nothing can arrive for it. Audited as removed.
 */
export async function removeEmptyOwedReadBy(t: ScopedSession, runId: string): Promise<void> {
  const [period] = await t.tx
    .select({
      legalEntityId: periodClosePeriods.legalEntityId,
      fromDate: periodClosePeriods.fromDate,
    })
    .from(payrollRuns)
    .innerJoin(periodClosePeriods, eq(periodClosePeriods.id, payrollRuns.attendancePeriodId))
    .where(and(eq(payrollRuns.orgId, t.actor.orgId), eq(payrollRuns.id, runId)));
  if (!period) return;
  const rows = await t.tx
    .select()
    .from(settlementOvertimeOwed)
    .where(
      and(
        eq(settlementOvertimeOwed.orgId, t.actor.orgId),
        eq(settlementOvertimeOwed.legalEntityId, period.legalEntityId),
        eq(settlementOvertimeOwed.periodFrom, period.fromDate),
        eq(settlementOvertimeOwed.minutes, 0),
        isNull(settlementOvertimeOwed.paidAt),
      ),
    );
  for (const row of rows) {
    const month = await closedPersonMonth(t, {
      personId: row.personId,
      legalEntityId: period.legalEntityId,
      periodFrom: period.fromDate,
    });
    if (month && paysExtra(month)) continue;
    await t.tx.delete(settlementOvertimeOwed).where(eq(settlementOvertimeOwed.id, row.id));
    await t.audit({
      action: 'settlements.overtime_owed.removed',
      entityType: 'settlements.settlement',
      entityId: row.settlementId,
      metadata: { personId: row.personId, periodFrom: row.periodFrom },
    });
  }
}

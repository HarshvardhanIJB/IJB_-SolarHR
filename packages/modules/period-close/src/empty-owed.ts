import { and, eq, isNull } from '@solarhr/db/orm';
import { settlementOvertimeOwed } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { closedPersonMonth, paysExtra } from './closed-months';

/**
 * Owed rows that hold no hours go once their month has closed with nothing to pay, so they neither
 * pile up nor stand for work later. Called after the month is marked closed. Audited as removed.
 */
export async function removeEmptyOwed(
  t: ScopedSession,
  period: { legalEntityId: string; fromDate: string },
): Promise<void> {
  const rows = await t.tx
    .select()
    .from(settlementOvertimeOwed)
    .where(
      and(
        eq(settlementOvertimeOwed.orgId, t.actor.orgId),
        eq(settlementOvertimeOwed.legalEntityId, period.legalEntityId),
        eq(settlementOvertimeOwed.periodFrom, period.fromDate),
        eq(settlementOvertimeOwed.minutes, 0),
        isNull(settlementOvertimeOwed.paidRunId),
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

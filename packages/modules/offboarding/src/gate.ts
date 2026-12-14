import { and, eq, inArray } from '@solarhr/db/orm';
import { exitCases } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import type { SettlementBlock } from '@solarhr/module-settlements';
import { clearanceOf } from './clearance';
import { trustedSession } from './context';

/*
 * Rule 7, where it binds: the final settlement of a person with an approved exit goes no further
 * than a draft until every clearance item is cleared or the override is recorded on the case.
 */
export async function clearanceBlocks(
  s: ScopedSession,
  settlement: { employmentId: string },
): Promise<SettlementBlock[]> {
  const rows = await trustedSession(s)
    .tx.select()
    .from(exitCases)
    .where(
      and(
        eq(exitCases.orgId, s.actor.orgId),
        eq(exitCases.employmentId, settlement.employmentId),
        inArray(exitCases.stage, ['approved', 'left']),
      ),
    );
  for (const row of rows) {
    if (row.clearanceOverrideAt) continue;
    if ((await clearanceOf(s, row)).state.complete) continue;
    return [{ code: 'CLEARANCE_PENDING', href: `/staff/people/exits/${row.id}` }];
  }
  return [];
}

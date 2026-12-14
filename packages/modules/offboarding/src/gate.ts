import { and, eq, inArray } from '@solarhr/db/orm';
import { exitCases } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import type { SettlementBlock } from '@solarhr/module-settlements';
import { clearanceOf } from './clearance';
import { trustedSession } from './context';
import { levelOf } from './read';

/*
 * Rule 7, where it binds: the final settlement of a person with an approved exit goes no further
 * than a draft until every clearance item is cleared or the override is recorded on the case.
 *
 * Lock order: see the LOCK ORDER comment in settlements/src/gates.ts. Asked on the way forward the
 * gate holds the settlement row and takes the case `for share`; a sign-off takes the case `for
 * update` then its item, so an item cannot be taken back between the gate's answer and the approval
 * it allowed; a withdrawal or a new last day takes the settlement row before the case (changes.ts).
 * The asset register's own records are read, not locked: they are that module's.
 */
export async function clearanceBlocks(
  s: ScopedSession,
  settlement: { employmentId: string },
  options: { lock?: boolean } = {},
): Promise<SettlementBlock[]> {
  const query = trustedSession(s)
    .tx.select()
    .from(exitCases)
    .where(
      and(
        eq(exitCases.orgId, s.actor.orgId),
        eq(exitCases.employmentId, settlement.employmentId),
        inArray(exitCases.stage, ['approved', 'left']),
      ),
    );
  for (const row of options.lock ? await query.for('share') : await query) {
    if (row.clearanceOverrideAt) continue;
    if ((await clearanceOf(s, row)).state.complete) continue;
    // The link is only for someone who can open the case (a sign-off desk has its queue, not the
    // case's page); others are told whom to ask.
    const level = await levelOf(s, row);
    const href = level === 'full' || level === 'review' ? `/staff/people/exits/${row.id}` : null;
    return [{ code: 'CLEARANCE_PENDING', href }];
  }
  return [];
}

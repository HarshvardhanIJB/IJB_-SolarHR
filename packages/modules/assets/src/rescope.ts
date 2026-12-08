import { and, eq, inArray } from '@solarhr/db/orm';
import {
  assetClearances,
  assetHandovers,
  assetHoldings,
  assetReports,
  assets,
  assetWriteOffs,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { orgToday, seatOfPerson, trustedSession } from './context';
import { recordAssetEvent } from './register';

/**
 * After a person moves department or legal entity, what they hold follows them, and so do the
 * papers about them (handovers, reports, clearances, a waiting write-off): the new department's
 * asset staff see them and the old one's no longer do. Call from a trusted path (an applied
 * movement).
 */
export async function rescopeHeldAssets(
  s: ScopedSession,
  personId: string,
  asOf?: string,
): Promise<number> {
  const t = trustedSession(s);
  const on = asOf ?? (await orgToday(t.tx, s.actor.orgId));
  const seat = await seatOfPerson(t, personId, on);
  const held = await t.tx
    .select()
    .from(assetHoldings)
    .where(and(eq(assetHoldings.personId, personId), eq(assetHoldings.outcome, 'held')));
  const scope = { legalEntityId: seat.legalEntityId, departmentId: seat.departmentId };
  await t.tx.update(assetHandovers).set(scope).where(eq(assetHandovers.personId, personId));
  await t.tx.update(assetReports).set(scope).where(eq(assetReports.personId, personId));
  await t.tx.update(assetClearances).set(scope).where(eq(assetClearances.personId, personId));
  const heldAssets = held.flatMap((h) => (h.assetId ? [h.assetId] : []));
  if (heldAssets.length > 0)
    await t.tx.update(assetWriteOffs).set(scope).where(inArray(assetWriteOffs.assetId, heldAssets));
  let moved = 0;
  for (const holding of held) {
    if (
      holding.departmentId === scope.departmentId &&
      holding.legalEntityId === scope.legalEntityId
    )
      continue;
    await t.tx.update(assetHoldings).set(scope).where(eq(assetHoldings.id, holding.id));
    if (holding.assetId) {
      await t.tx.update(assets).set(scope).where(eq(assets.id, holding.assetId));
      await recordAssetEvent(t, {
        assetId: holding.assetId,
        kind: 'moved_with_holder',
        onDate: on,
        personId,
      });
    }
    moved += 1;
  }
  return moved;
}

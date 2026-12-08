import { and, eq } from '@solarhr/db/orm';
import { assetHoldings, assets } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { orgToday, seatOfPerson, trustedSession } from './context';
import { recordAssetEvent } from './register';

/**
 * After a person moves department or legal entity, what they hold follows them, so the new
 * department's asset staff see it. Call from a trusted path (an applied movement).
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

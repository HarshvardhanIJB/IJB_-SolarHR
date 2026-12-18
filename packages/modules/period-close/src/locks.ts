import { sql } from '@solarhr/db/orm';
import type { ScopedSession } from '@solarhr/core';

/**
 * Takes a transaction-scoped advisory lock for `key` (released at commit or rollback). A second
 * transaction asking for the same key waits until the first has finished, then sees what it wrote.
 * Used where a service reads "is there one yet?" and then inserts: the unique index stays the last
 * line of defence, the lock keeps two requests from racing to it.
 *
 * Locks are held until the transaction ends, so a caller that takes several must take them in one
 * fixed order (sort legal entities by id) or two requests could wait on each other.
 */
export async function lockFor(t: ScopedSession, key: string): Promise<void> {
  await t.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

export const periodsLock = (orgId: string, legalEntityId: string): string =>
  `period_close:periods:${orgId}:${legalEntityId}`;

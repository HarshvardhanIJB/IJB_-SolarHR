import { and, eq, inArray, sql } from '@solarhr/db/orm';
import { approvalActions } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';

/**
 * Which of these requests staff closed by hand (a resignation HR closed after it was sent back).
 * Such a request is "withdrawn" in the engine, but its maker did not take it back: the person's
 * lists say "Closed by HR", as the request's own page does (its trail names who closed it).
 */
export async function closedByHr(
  s: ScopedSession,
  requests: readonly { id: string; status: string }[],
): Promise<Set<string>> {
  const ids = requests.filter((r) => r.status === 'withdrawn').map((r) => r.id);
  if (ids.length === 0) return new Set();
  const rows = await s.tx
    .select({ requestId: approvalActions.requestId })
    .from(approvalActions)
    .where(
      and(
        eq(approvalActions.orgId, s.actor.orgId),
        inArray(approvalActions.requestId, ids),
        eq(approvalActions.action, 'withdraw'),
        sql`${approvalActions.metadata} ->> 'closedBy' = 'hr'`,
      ),
    );
  return new Set(rows.map((r) => r.requestId));
}

import { approveRequest, DomainError, withScope, type Actor } from '@solarhr/core';
import type { Database } from '@solarhr/db';
import { inboxView } from './inbox';
import { isBulkSafe } from './pure';

export interface BulkResult {
  id: string;
  ok: boolean;
  status?: string;
  error?: string;
}

/**
 * Approves several waiting requests at once, only of the kinds the inbox marks as safe in bulk
 * (routine, no effect on pay: see `pure/kinds.ts`). Anything else, or anything not in the caller's
 * inbox, is refused per item and left untouched: it has to be opened. Each item is decided in its
 * own transaction by the engine, which still refuses the maker; the result says what happened to each.
 */
export async function bulkApprove(
  db: Database,
  actor: Actor,
  input: { ids: readonly string[]; comment?: string | undefined },
  options: { now?: Date } = {},
): Promise<BulkResult[]> {
  const waiting = await withScope(db, actor, (s) =>
    inboxView(s, options.now ? { now: options.now } : {}),
  );
  const typeOf = new Map(waiting.rows.map((row) => [row.requestId, row.entityType]));
  const results: BulkResult[] = [];
  for (const requestId of [...new Set(input.ids)]) {
    const type = typeOf.get(requestId);
    if (!type || !isBulkSafe(type)) {
      results.push({ id: requestId, ok: false, error: 'errors.home.notBulkSafe' });
      continue;
    }
    try {
      const request = await withScope(db, actor, (s) =>
        approveRequest(s, requestId, { comment: input.comment || null }),
      );
      results.push({ id: requestId, ok: true, status: request.status });
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      results.push({ id: requestId, ok: false, error: error.code });
    }
  }
  return results;
}

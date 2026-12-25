import { and, eq, inArray } from '@solarhr/db/orm';
import { leaveCancellations, type leaveRequests } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { addDays } from './pure';

/*
 * Requests as they stood at a moment, for a sheet made again after its cycle closed: approvals,
 * cancellations and early ends recorded later have not happened yet. An approval is timed by the
 * request's decision, an early end by its own; leave cancelled before it started has only the time
 * the request was last changed, which nothing does after a cancellation.
 */

type Request = typeof leaveRequests.$inferSelect;

export async function requestsAsRecorded(
  t: ScopedSession,
  rows: readonly Request[],
  upTo: Date,
): Promise<Request[]> {
  const made = rows.filter((r) => r.createdAt <= upTo);
  if (made.length === 0) return [];
  const ends = await t.tx
    .select()
    .from(leaveCancellations)
    .where(
      and(
        eq(leaveCancellations.orgId, t.actor.orgId),
        eq(leaveCancellations.status, 'approved'),
        inArray(
          leaveCancellations.requestId,
          made.map((r) => r.id),
        ),
      ),
    );
  return made.map((r) => {
    const mine = ends.filter((e) => e.requestId === r.id);
    const by = mine.filter((e) => (e.decidedAt ?? e.createdAt) <= upTo);
    const cuts = by.filter((e) => e.cancelFrom > r.fromDate).map((e) => e.cancelFrom);
    return {
      ...r,
      status: statusThen(r, mine, upTo),
      effectiveTo: cuts.length > 0 ? addDays(cuts.sort()[0]!, -1) : null,
    };
  });
}

function statusThen(
  r: Request,
  ends: readonly (typeof leaveCancellations.$inferSelect)[],
  upTo: Date,
): string {
  if (r.status === 'pending' || r.status === 'sent_back') return 'pending';
  if ((r.decidedAt ?? r.createdAt) > upTo) return 'pending';
  if (r.status !== 'cancelled') return r.status;
  const whole = ends.find((e) => e.cancelFrom <= r.fromDate);
  const cancelledAt = whole ? (whole.decidedAt ?? whole.createdAt) : r.updatedAt;
  return cancelledAt <= upTo ? 'cancelled' : 'approved';
}

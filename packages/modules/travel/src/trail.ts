import { and, eq, sql } from '@solarhr/db/orm';
import { people, travelEvents, users, type travelTrips } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';

/*
 * The trail of a trip: one append-only row per step, written in the transaction of the step. It is
 * what the traveller reads. Details are plain facts (a leg number, amounts as digit strings); never
 * personal data.
 */

export type TripRow = typeof travelTrips.$inferSelect;

/** Why finance takes a step for the traveller: they have left, or their advance is stale. */
export interface Behalf {
  why: 'left' | 'stale';
  /** Close without the bills they never handed in. */
  leaveOutBills?: boolean | undefined;
}

export async function actorName(s: ScopedSession): Promise<string> {
  if (!s.actor.userId) return 'System';
  const [row] = await s.tx
    .select({ name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, s.actor.userId)));
  if (row) return row.name;
  // A login with no person record (finance, HR) is named by the account.
  const [account] = await s.tx
    .select({ name: users.name })
    .from(users)
    .where(and(eq(users.orgId, s.actor.orgId), eq(users.id, s.actor.userId)));
  return account?.name ?? 'Staff';
}

export async function recordEvent(
  s: ScopedSession,
  trip: Pick<TripRow, 'id' | 'personId' | 'status'>,
  event: {
    action: string;
    toStatus?: string | null;
    note?: string | null;
    detail?: Record<string, string | number | boolean | null>;
    actorLabel?: string;
  },
): Promise<void> {
  await s.tx.insert(travelEvents).values({
    orgId: s.actor.orgId,
    tripId: trip.id,
    personId: trip.personId,
    action: event.action,
    fromStatus: trip.status,
    toStatus: event.toStatus ?? trip.status,
    actorUserId: s.actor.userId,
    actorName: event.actorLabel ?? (await actorName(s)),
    note: event.note ?? null,
    detail: event.detail ?? {},
    // The clock of the statement, not of the transaction: steps taken together keep their order.
    at: sql`clock_timestamp()`,
  });
}

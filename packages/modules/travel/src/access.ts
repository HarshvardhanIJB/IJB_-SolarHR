import { and, eq } from '@solarhr/db/orm';
import { travelTrips } from '@solarhr/db';
import { NotFoundError, type ScopedSession } from '@solarhr/core';
import { travelPermissions as p } from './permissions';
import { tripsResource } from './resources';
import type { TripRow } from './trail';

/** A trip by id for its traveller (never through read scope: the person decides about their own trip). */
export async function ownTrip(s: ScopedSession, id: string, lock = true): Promise<TripRow> {
  const query = s.tx
    .select()
    .from(travelTrips)
    .where(and(eq(travelTrips.orgId, s.actor.orgId), eq(travelTrips.id, id)))
    .limit(1);
  const [row] = await (lock ? query.for('update') : query);
  const me = s.actor.userId;
  if (!row || !me || row.claimantUserId !== me) throw new NotFoundError();
  return row;
}

/** A trip the caller may read under `permission`, with a lock when it is going to change. */
export async function readableTrip(
  s: ScopedSession,
  id: string,
  permission: string = p['travel.trip.read'],
  lock = false,
): Promise<TripRow> {
  const scope = await s.where(tripsResource, permission);
  const query = s.tx
    .select()
    .from(travelTrips)
    .where(and(scope, eq(travelTrips.id, id)))
    .limit(1);
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw new NotFoundError();
  return row;
}

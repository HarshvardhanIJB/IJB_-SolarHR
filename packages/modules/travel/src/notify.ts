import { notify, type ScopedSession } from '@solarhr/core';
import { tripEvents, type TripStage } from './events';
import type { TripRow } from './trail';

/** Tells the traveller a trip reached a stage. The words belong to the stage's notification event; only the reference travels. */
export async function tellTraveller(
  s: ScopedSession,
  trip: Pick<TripRow, 'id' | 'serial' | 'claimantUserId'>,
  stage: TripStage,
): Promise<void> {
  if (!trip.claimantUserId || !trip.serial) return;
  await notify(s, {
    event: tripEvents[stage],
    recipients: [trip.claimantUserId],
    vars: { serial: trip.serial },
    link: { path: `/staff/me/trips/${trip.id}` },
  });
}

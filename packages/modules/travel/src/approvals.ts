import { and, eq } from '@solarhr/db/orm';
import { travelTrips } from '@solarhr/db';
import { ConflictError, defineApprovalEntity, type ScopedSession } from '@solarhr/core';
import { orgToday } from '@solarhr/module-expenses';
import { ACTUALS_ENTITY, AUDIT, TRIP_ENTITY } from './constants';
import { now as clockNow } from './clock';
import type { TripStage } from './events';
import { tellTraveller } from './notify';
import { travelPermissions as p } from './permissions';
import { recordEvent, type TripRow } from './trail';

/** What the engine hands a decision handler (the part this module reads). */
type ApprovalHandlerInput = Parameters<
  NonNullable<Parameters<typeof defineApprovalEntity>[0]['onApproved']>
>[0];

/*
 * The approval of a trip goes through the approval engine; the workflow (the reporting manager, then
 * HR when a choice is above the entitlement) is data. The engine refuses the traveller as an approver;
 * the database refuses them again when the trip moves to approved.
 */

async function lock(s: ScopedSession, id: string): Promise<TripRow> {
  const [row] = await s.tx
    .select()
    .from(travelTrips)
    .where(and(eq(travelTrips.orgId, s.actor.orgId), eq(travelTrips.id, id)))
    .for('update');
  if (!row) throw new ConflictError('errors.travel.notFound');
  return row;
}

async function change(
  s: ScopedSession,
  trip: TripRow,
  status: 'rejected' | 'sent_back' | 'cancelled',
  comment: string | null,
  stage: TripStage,
): Promise<void> {
  if (trip.status !== 'submitted') throw new ConflictError('errors.travel.notDecidable');
  const today = await orgToday(s, clockNow());
  await s.tx
    .update(travelTrips)
    .set({
      status,
      ...(status === 'cancelled' ? { cancelledOn: today } : {}),
      updatedBy: s.actor.userId,
    })
    .where(eq(travelTrips.id, trip.id));
  await s.audit({
    action: `travel.trip.${status}`,
    entityType: AUDIT.trip,
    entityId: trip.id,
  });
  await recordEvent(s, trip, { action: status, toStatus: status, note: comment });
  await tellTraveller(s, trip, stage);
}

/** Actuals the manager agreed to, or did not: sent back or refused, the traveller hands them in again. */
async function actualsDecided(
  s: ScopedSession,
  tripId: string,
  agreed: boolean,
  comment: string | null,
): Promise<void> {
  const trip = await lock(s, tripId);
  if (trip.settledOn) throw new ConflictError('errors.travel.notDecidable');
  await s.tx
    .update(travelTrips)
    .set(
      agreed
        ? { actualsApprovedOn: await orgToday(s, clockNow()), updatedBy: s.actor.userId }
        : {
            actualsSubmittedOn: null,
            actualsApprovedOn: null,
            actualsReview: [],
            updatedBy: s.actor.userId,
          },
    )
    .where(eq(travelTrips.id, trip.id));
  const action = agreed ? 'actuals_approved' : 'actuals_sent_back';
  await s.audit({ action: `travel.actuals.${action}`, entityType: AUDIT.trip, entityId: trip.id });
  await recordEvent(s, trip, { action, note: comment });
  await tellTraveller(s, trip, action);
}

export function registerTripApprovals(): void {
  defineApprovalEntity({
    entityType: ACTUALS_ENTITY,
    subject: 'person',
    readPermission: p['travel.trip.read'],
    onApproved: async ({ session, request, comment }: ApprovalHandlerInput) => {
      await actualsDecided(session, request.entityId, true, comment ?? null);
    },
    onRejected: async ({ session, request, comment }: ApprovalHandlerInput) => {
      await actualsDecided(session, request.entityId, false, comment ?? null);
    },
    onSentBack: async ({ session, request, comment }: ApprovalHandlerInput) => {
      await actualsDecided(session, request.entityId, false, comment ?? null);
    },
    // Finance handing in for a traveller closes a request sent back to them (see `handIn`).
    systemWithdrawable: true,
    onWithdrawn: async ({ session, request }: ApprovalHandlerInput) => {
      // Closing a request already sent back decides nothing: the actuals are with the traveller.
      if ((await lock(session, request.entityId)).actualsSubmittedOn === null) return;
      await actualsDecided(session, request.entityId, false, null);
    },
  });
  defineApprovalEntity({
    entityType: TRIP_ENTITY,
    subject: 'person',
    readPermission: p['travel.trip.read'],
    onApproved: async ({ session, request }: ApprovalHandlerInput) => {
      const trip = await lock(session, request.entityId);
      if (trip.status !== 'submitted') throw new ConflictError('errors.travel.notDecidable');
      await session.tx
        .update(travelTrips)
        .set({
          status: 'approved',
          approverId: session.actor.userId,
          approvedAt: clockNow(),
          updatedBy: session.actor.userId,
        })
        .where(eq(travelTrips.id, trip.id));
      await session.audit({
        action: 'travel.trip.approve',
        entityType: AUDIT.trip,
        entityId: trip.id,
        after: { estimate: trip.estimatePaise.toString(), exception: trip.hasException },
      });
      await recordEvent(session, trip, {
        action: 'approved',
        toStatus: 'approved',
        detail: { estimate: trip.estimatePaise.toString(), exception: trip.hasException },
      });
      await tellTraveller(session, trip, 'approved');
    },
    onRejected: async ({ session, request, comment }: ApprovalHandlerInput) => {
      await change(
        session,
        await lock(session, request.entityId),
        'rejected',
        comment ?? null,
        'rejected',
      );
    },
    onSentBack: async ({ session, request, comment }: ApprovalHandlerInput) => {
      await change(
        session,
        await lock(session, request.entityId),
        'sent_back',
        comment ?? null,
        'sent_back',
      );
    },
    onWithdrawn: async ({ session, request, comment }: ApprovalHandlerInput) => {
      await change(
        session,
        await lock(session, request.entityId),
        'cancelled',
        comment ?? null,
        'cancelled',
      );
    },
  });
}

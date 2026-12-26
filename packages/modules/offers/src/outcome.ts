import { and, desc, eq, inArray, ne } from '@solarhr/db/orm';
import { appointmentLetters, offerEvents, offers } from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import { requirePermission, requireStaff, sessionToday, userNames } from './context';
import { closeExtensions } from './extensions';
import { AUDIT, offersPermissions as p } from './permissions';
import { nextState, type OfferState } from './state';
import { addEvent, loadOfferByApplication } from './views';

/*
 * The accepted offer whose person did not turn up. Joining records it (`markDidNotJoin`) and undoes
 * a mistake; the offer follows here, keeping the signed letter and its history. An offer holds no
 * seat, so there is none to free: the position stays vacant and the requisition can offer it again.
 */

/** Appointment letters asked for and not yet printed: they are never printed now. */
export async function cancelQueuedAppointments(s: ScopedSession, offerId: string): Promise<number> {
  const rows = await s.tx
    .update(appointmentLetters)
    .set({ status: 'cancelled' })
    .where(
      and(
        eq(appointmentLetters.orgId, s.actor.orgId),
        eq(appointmentLetters.offerId, offerId),
        inArray(appointmentLetters.status, ['queued', 'failed']),
      ),
    )
    .returning({ id: appointmentLetters.id });
  return rows.length;
}

/** For joining, after it has checked who may say so. A withdrawn offer is left as it is. */
export async function recordDidNotJoin(
  s: ScopedSession,
  applicationId: string,
  input: { reason: string },
): Promise<{ offerId: string | null; appointmentsCancelled: number }> {
  const userId = requireStaff(s);
  requirePermission(s, p['offers.offer.manage']);
  const offer = await loadOfferByApplication(s, applicationId, p['offers.offer.manage'], {
    lock: true,
  });
  if (!offer || offer.state === 'withdrawn') return { offerId: null, appointmentsCancelled: 0 };
  if (offer.state === 'withdrawal_pending')
    throw new ConflictError('errors.offers.withdrawalPending');
  const to = nextState(offer.state as OfferState, 'mark_did_not_join');
  if (!to) throw new ConflictError('errors.offers.badTransition');
  const today = await sessionToday(s);
  await s.tx
    .update(offers)
    .set({
      state: to,
      didNotJoinOn: today,
      didNotJoinBy: userId,
      didNotJoinReason: input.reason,
      updatedBy: userId,
    })
    .where(eq(offers.id, offer.id));
  const appointmentsCancelled = await cancelQueuedAppointments(s, offer.id);
  await closeExtensions(s, offer.id);
  await addEvent(s, {
    offerId: offer.id,
    versionId: offer.acceptedVersionId,
    kind: 'did_not_join',
    note: input.reason,
    detail: { on: today, appointmentsCancelled },
  });
  await s.audit({
    action: 'offers.offer.did_not_join',
    entityType: AUDIT.offer,
    entityId: offer.id,
    before: { state: offer.state },
    after: { state: to },
    metadata: { on: today, appointmentsCancelled },
  });
  return { offerId: offer.id, appointmentsCancelled };
}

/**
 * Puts a mistaken "did not join" back to accepted. Never by the person who marked it, and not when
 * another offer for the same seat has been accepted since. Both names are audited and what was
 * reopened is written on the offer's history.
 */
export async function undoDidNotJoin(
  s: ScopedSession,
  applicationId: string,
  input: { reason: string; reopened: string[] },
): Promise<void> {
  const userId = requireStaff(s);
  requirePermission(s, p['offers.offer.manage']);
  const offer = await loadOfferByApplication(s, applicationId, p['offers.offer.manage'], {
    lock: true,
  });
  // Nothing was recorded on the offer (it had been withdrawn): there is nothing to put back.
  if (!offer || offer.state !== 'did_not_join') return;
  if (offer.didNotJoinBy === userId) throw new ConflictError('errors.offers.sameUser');
  const [taken] = await s.tx
    .select({ state: offers.state })
    .from(offers)
    .where(
      and(
        eq(offers.orgId, s.actor.orgId),
        eq(offers.positionId, offer.positionId),
        ne(offers.id, offer.id),
        // Any that is or can still be sent to someone else: two live offers for one seat otherwise.
        inArray(offers.state, [
          'pending_approval',
          'approved',
          'sent',
          'revision_requested',
          'accepted',
          'withdrawal_pending',
        ]),
      ),
    )
    .limit(1);
  // The message names what the other offer is doing, so HR knows what to close first.
  if (taken) throw new ConflictError(`errors.offers.seatTaken.${taken.state}`);
  const to = nextState(offer.state, 'undo_did_not_join')!;
  await s.tx
    .update(offers)
    .set({
      state: to,
      didNotJoinOn: null,
      didNotJoinBy: null,
      didNotJoinReason: null,
      updatedBy: userId,
    })
    .where(eq(offers.id, offer.id));
  const reopened = [...input.reopened, 'the accepted offer'];
  const names = await userNames(s.tx, s.actor.orgId, [offer.didNotJoinBy, userId]);
  const markedByName = (offer.didNotJoinBy && names.get(offer.didNotJoinBy)) || null;
  const [mark] = await s.tx
    .select({ detail: offerEvents.detail })
    .from(offerEvents)
    .where(and(eq(offerEvents.offerId, offer.id), eq(offerEvents.kind, 'did_not_join')))
    .orderBy(desc(offerEvents.createdAt))
    .limit(1);
  const lettersLeft = Number(
    (mark?.detail as { appointmentsCancelled?: number } | undefined)?.appointmentsCancelled ?? 0,
  );
  await addEvent(s, {
    offerId: offer.id,
    versionId: offer.acceptedVersionId,
    kind: 'did_not_join_undone',
    note: `${input.reason} Reopened: ${reopened.join(', ')}.${
      lettersLeft > 0
        ? ' The appointment letter cancelled then stays cancelled: issue it again.'
        : ''
    }`,
    detail: { reopened, markedBy: markedByName },
  });
  await s.audit({
    action: 'offers.offer.did_not_join_undo',
    entityType: AUDIT.offer,
    entityId: offer.id,
    before: { state: offer.state },
    after: { state: to },
    metadata: {
      markedBy: offer.didNotJoinBy,
      markedByName,
      undoneBy: userId,
      undoneByName: names.get(userId) ?? null,
      reopened,
    },
  });
}

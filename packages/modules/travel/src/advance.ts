import { eq } from '@solarhr/db/orm';
import { travelPayments, travelTrips } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  hasPermission,
  type ScopedSession,
} from '@solarhr/core';
import { isDate, orgToday } from '@solarhr/module-expenses';
import { AUDIT, PAYMENT_MODES, type PaymentMode } from './constants';
import { now as clockNow } from './clock';
import { readableTrip } from './access';
import { tellTraveller } from './notify';
import { travelPermissions as p } from './permissions';
import { recordEvent, type TripRow } from './trail';

/*
 * The advance (EXP-05). Once the trip is approved, someone other than the traveller and the approver
 * records the advance as paid: the amount in paise (never more than was asked for, which was never
 * more than the estimate allows), when, how and under which reference. A trip has one advance.
 */

export interface AdvanceInput {
  amountPaise: bigint;
  paidOn: string;
  mode: PaymentMode;
  reference: string;
}

/** Why `actor` may not record money moving on a trip: never the traveller, never the person who approved it. */
export function refusePayer(actor: string, trip: Pick<TripRow, 'claimantUserId' | 'approverId'>) {
  if (trip.claimantUserId && actor === trip.claimantUserId) return 'errors.travel.own.pay';
  if (trip.approverId && actor === trip.approverId) return 'errors.travel.approverPays';
  return null;
}

/** Validates the parts every payment shares and returns the clean reference. */
export function cleanPayment(
  input: { paidOn: string; mode: string; reference: string },
  today: string,
): string {
  if (!isDate(input.paidOn) || input.paidOn > today)
    throw new ValidationError('errors.travel.badPaidOn');
  if (!(PAYMENT_MODES as readonly string[]).includes(input.mode))
    throw new ValidationError('errors.travel.badMode');
  const reference = input.reference.trim();
  if (reference.length < 3 || reference.length > 60)
    throw new ValidationError('errors.travel.referenceLength');
  return reference;
}

/** Records the advance of an approved trip as paid. */
export async function recordAdvance(
  s: ScopedSession,
  tripId: string,
  input: AdvanceInput,
  options: { now?: Date } = {},
): Promise<TripRow> {
  if (!hasPermission(s.actor, p['travel.payment.record']) || !s.actor.userId)
    throw new AccessDeniedError();
  const at = options.now ?? clockNow();
  const trip = await readableTrip(s, tripId, p['travel.payment.record'], true);
  const refused = refusePayer(s.actor.userId, trip);
  if (refused) throw new AccessDeniedError(refused);
  if (trip.status !== 'approved') throw new ConflictError('errors.travel.notApproved');
  if (trip.advanceRequestedPaise <= 0n) throw new ConflictError('errors.travel.noAdvance');
  const today = await orgToday(s, at);
  const reference = cleanPayment(input, today);
  if (trip.submittedOn && input.paidOn < trip.submittedOn)
    throw new ValidationError('errors.travel.badPaidOn');
  if (input.amountPaise <= 0n || input.amountPaise > trip.advanceRequestedPaise)
    throw new ValidationError('errors.travel.advanceAmount');
  await s.tx.insert(travelPayments).values({
    orgId: s.actor.orgId,
    tripId: trip.id,
    personId: trip.personId,
    legalEntityId: trip.legalEntityId,
    departmentId: trip.departmentId,
    kind: 'advance',
    mode: input.mode,
    reference,
    paidOn: input.paidOn,
    amountPaise: input.amountPaise,
    recordedBy: s.actor.userId,
  });
  const [row] = await s.tx
    .update(travelTrips)
    .set({
      status: 'advance_paid',
      advancePaidPaise: input.amountPaise,
      advancePaidOn: input.paidOn,
      updatedBy: s.actor.userId,
    })
    .where(eq(travelTrips.id, trip.id))
    .returning();
  await s.audit({
    action: 'travel.advance.pay',
    entityType: AUDIT.payment,
    entityId: trip.id,
    after: { amount: input.amountPaise.toString(), mode: input.mode, paidOn: input.paidOn },
  });
  await recordEvent(s, trip, {
    action: 'advance_paid',
    toStatus: 'advance_paid',
    detail: {
      amount: input.amountPaise.toString(),
      mode: input.mode,
      reference,
      paidOn: input.paidOn,
    },
  });
  await tellTraveller(s, trip, 'advance_paid');
  return row!;
}

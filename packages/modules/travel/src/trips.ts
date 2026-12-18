import { asc, eq } from '@solarhr/db/orm';
import { travelLegs, travelSettlements, travelTrips } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  hasPermission,
  nextNumber,
  resubmitRequest,
  submitForApproval,
  withdrawRequest,
  type ScopedSession,
} from '@solarhr/core';
import { isDate, orgToday } from '@solarhr/module-expenses';
import { daysBetween } from '@solarhr/module-expenses/pure';
import { AUDIT, MAX_DAYS, REASON_MAX, REASON_MIN, SEQUENCE_KIND, TRIP_ENTITY } from './constants';
import { now as clockNow } from './clock';
import { ownTrip } from './access';
import {
  computeTrip,
  travellerContext,
  validateInput,
  type Computed,
  type LegInput,
  type TripInput,
} from './compute';
import { travelPermissions as p } from './permissions';
import { policyBook, requirePolicy } from './policy';
import { recordEvent, type Behalf, type TripRow } from './trail';

/*
 * The request (EXP-05). A traveller drafts a trip (route, advance), is shown the entitlement of their
 * grade beside each choice, and submits. A choice above the entitlement is allowed only as an exception
 * with a reason, and then the approval workflow adds one more step (data: the `hasException` fact). The
 * reporting manager approves; the engine and the database refuse the traveller as their own approver.
 */

export type { TripRow };
export type LegRow = typeof travelLegs.$inferSelect;

const EDITABLE = ['draft', 'sent_back'] as const;
const isEditable = (status: string): boolean => (EDITABLE as readonly string[]).includes(status);

function assertTraveller(s: ScopedSession): void {
  if (!hasPermission(s.actor, p['travel.trip.create']) || !s.actor.userId)
    throw new AccessDeniedError();
}

export function legInputsOf(rows: readonly LegRow[]): LegInput[] {
  return [...rows]
    .sort((a, b) => a.legNo - b.legNo)
    .map((l) => ({
      fromCity: l.fromCity,
      toCity: l.toCity,
      departOn: l.departOn,
      mode: l.mode,
      travelClass: l.travelClass,
      isReturn: l.isReturn,
      fareEstimatePaise: l.fareEstimatePaise,
      hotelPerNightPaise: l.hotelPerNightPaise,
    }));
}

function assertFits(c: Computed): void {
  if (c.issues.length > 0) throw new ValidationError('errors.travel.badRoute');
  if (c.advance.requestedPaise > c.advance.limitPaise)
    throw new ValidationError('errors.travel.advanceTooHigh');
}

const flagRows = (c: Computed) =>
  c.flags.map((f) => ({
    code: f.code,
    ...(f.legNo !== undefined ? { legNo: f.legNo } : {}),
    ...(f.overPaise !== undefined ? { overPaise: f.overPaise.toString() } : {}),
  }));

const reasonOf = (text: string | null | undefined): string | null => {
  const reason = text?.trim() ?? '';
  return reason.length === 0 ? null : reason;
};

/** Saves a trip as a draft (or edits a draft or a trip sent back): the whole route and the advance asked for. */
export async function saveTrip(
  s: ScopedSession,
  id: string | null,
  input: TripInput,
): Promise<TripRow> {
  assertTraveller(s);
  validateInput(input);
  const reason = reasonOf(input.exceptionReason);
  if (reason && reason.length > REASON_MAX) throw new ValidationError('errors.travel.reasonLength');
  const { own, today, seat } = await travellerContext(s);
  let trip: TripRow | null = null;
  if (id) {
    trip = await ownTrip(s, id);
    if (!isEditable(trip.status)) throw new ConflictError('errors.travel.notEditable');
  } else if (!seat?.legalEntityId) {
    throw new ValidationError('errors.travel.noSeat');
  }
  const grade = trip ? trip.gradeCode : (seat?.gradeCode ?? null);
  const c = await computeTrip(s, trip?.personId ?? own.personId, input, today, grade);
  assertFits(c);
  const values = {
    purpose: input.purpose.trim(),
    visitKind: input.visitKind,
    startsOn: c.startsOn,
    endsOn: c.endsOn,
    estimatePaise: c.estimate.totalPaise,
    advanceRequestedPaise: input.advanceRequestedPaise,
    flags: flagRows(c),
    hasException: c.flags.length > 0,
    exceptionReason: c.flags.length > 0 ? reason : null,
    policyVersionIds: c.versionIds,
    updatedBy: s.actor.userId,
  };
  let row: TripRow;
  if (trip) {
    const [updated] = await s.tx
      .update(travelTrips)
      .set(values)
      .where(eq(travelTrips.id, trip.id))
      .returning();
    row = updated!;
    await s.tx.delete(travelLegs).where(eq(travelLegs.tripId, trip.id));
  } else {
    const [inserted] = await s.tx
      .insert(travelTrips)
      .values({
        ...values,
        orgId: s.actor.orgId,
        personId: own.personId,
        claimantUserId: s.actor.userId,
        legalEntityId: seat!.legalEntityId!,
        departmentId: seat!.departmentId,
        gradeCode: seat!.gradeCode,
        status: 'draft',
        createdBy: s.actor.userId,
      })
      .returning();
    row = inserted!;
  }
  await s.tx.insert(travelLegs).values(
    c.legs.map((leg) => ({
      orgId: s.actor.orgId,
      tripId: row.id,
      personId: row.personId,
      legalEntityId: row.legalEntityId,
      departmentId: row.departmentId,
      legNo: leg.legNo,
      fromCity: leg.fromCity,
      toCity: leg.toCity,
      departOn: leg.departOn,
      mode: leg.mode,
      travelClass: leg.travelClass,
      isReturn: leg.isReturn,
      fareEstimatePaise: leg.fareEstimatePaise,
      hotelPerNightPaise: leg.hotelPerNightPaise,
      cityClass: leg.cityClass,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })),
  );
  await s.audit({
    action: trip ? 'travel.trip.update' : 'travel.trip.create',
    entityType: AUDIT.trip,
    entityId: row.id,
    after: { legs: c.legs.length, estimate: c.estimate.totalPaise.toString() },
  });
  if (!trip) {
    await recordEvent(s, { ...row, status: 'draft' }, { action: 'created', toStatus: 'draft' });
  }
  return row!;
}

/** Submits a draft (or a trip sent back): checks again as of today, numbers it, and starts the approval. */
export async function submitTrip(
  s: ScopedSession,
  id: string,
  options: { now?: Date } = {},
): Promise<TripRow> {
  assertTraveller(s);
  const at = options.now ?? clockNow();
  const trip = await ownTrip(s, id);
  if (!isEditable(trip.status)) throw new ConflictError('errors.travel.notEditable');
  const legRows = await s.tx
    .select()
    .from(travelLegs)
    .where(eq(travelLegs.tripId, trip.id))
    .orderBy(asc(travelLegs.legNo));
  const input: TripInput = {
    purpose: trip.purpose,
    visitKind: trip.visitKind,
    legs: legInputsOf(legRows),
    advanceRequestedPaise: trip.advanceRequestedPaise,
    exceptionReason: trip.exceptionReason,
  };
  const today = await orgToday(s, at);
  const c = await computeTrip(s, trip.personId, input, today, trip.gradeCode);
  requirePolicy(await policyBook(s), c.date);
  assertFits(c);
  if (!c.startsOn || c.startsOn < today) throw new ValidationError('errors.travel.pastTrip');
  const reason = reasonOf(trip.exceptionReason);
  if (c.flags.length > 0 && (reason === null || reason.length < REASON_MIN))
    throw new ValidationError('errors.travel.reasonRequired');
  let serial = trip.serial;
  if (!serial) {
    serial = (
      await nextNumber(s.tx, {
        orgId: s.actor.orgId,
        kind: SEQUENCE_KIND,
        legalEntityId: trip.legalEntityId,
        onDate: today,
      })
    ).formatted;
  }
  const [row] = await s.tx
    .update(travelTrips)
    .set({
      status: 'submitted',
      serial,
      startsOn: c.startsOn,
      endsOn: c.endsOn,
      estimatePaise: c.estimate.totalPaise,
      flags: flagRows(c),
      hasException: c.flags.length > 0,
      exceptionReason: c.flags.length > 0 ? reason : null,
      policyVersionIds: c.versionIds,
      submittedAt: at,
      submittedOn: today,
      updatedBy: s.actor.userId,
    })
    .where(eq(travelTrips.id, trip.id))
    .returning();
  const facts = {
    subjectId: trip.personId,
    legalEntityId: trip.legalEntityId,
    ...(trip.departmentId ? { departmentId: trip.departmentId } : {}),
    amountPaise: c.estimate.totalPaise,
    hasException: c.flags.length > 0,
  };
  const title = `Trip ${serial}`;
  let requestId = trip.approvalRequestId;
  if (requestId) {
    await resubmitRequest(s, requestId, { facts, title }, { now: at });
  } else {
    const request = await submitForApproval(
      s,
      {
        entityType: TRIP_ENTITY,
        entityId: trip.id,
        makerId: trip.claimantUserId ?? s.actor.userId!,
        title,
        facts,
      },
      { now: at },
    );
    requestId = request.id;
    await s.tx
      .update(travelTrips)
      .set({ approvalRequestId: requestId })
      .where(eq(travelTrips.id, trip.id));
  }
  await s.audit({
    action: 'travel.trip.submit',
    entityType: AUDIT.trip,
    entityId: trip.id,
    after: {
      serial,
      estimate: c.estimate.totalPaise.toString(),
      advance: trip.advanceRequestedPaise.toString(),
      exception: c.flags.length > 0,
    },
  });
  await recordEvent(s, trip, {
    action: 'submitted',
    toStatus: 'submitted',
    detail: {
      estimate: c.estimate.totalPaise.toString(),
      advance: trip.advanceRequestedPaise.toString(),
      exception: c.flags.length > 0,
    },
  });
  return { ...row!, approvalRequestId: requestId };
}

/** The traveller cancels a trip. A cancelled trip whose advance was paid is settled like any other. */
export async function cancelTrip(
  s: ScopedSession,
  id: string,
  input: { reason?: string | null | undefined } = {},
  options: { now?: Date } = {},
): Promise<TripRow> {
  assertTraveller(s);
  const at = options.now ?? clockNow();
  const trip = await ownTrip(s, id);
  if (!['draft', 'sent_back', 'submitted', 'approved', 'advance_paid'].includes(trip.status))
    throw new ConflictError('errors.travel.cannotCancel');
  const reason = input.reason?.trim() ?? '';
  if (trip.status !== 'draft' && reason.length < 3)
    throw new ValidationError('errors.travel.cancelReasonRequired');
  if (reason.length > REASON_MAX) throw new ValidationError('errors.travel.reasonLength');
  if (trip.status === 'submitted' && trip.approvalRequestId) {
    // The request is open with the approvers: withdrawing it ends the trip through the engine's handler.
    await s.tx
      .update(travelTrips)
      .set({ cancelReason: reason || null, updatedBy: s.actor.userId })
      .where(eq(travelTrips.id, trip.id));
    await withdrawRequest(s, trip.approvalRequestId, { comment: reason || null });
    const [fresh] = await s.tx.select().from(travelTrips).where(eq(travelTrips.id, trip.id));
    await s.audit({ action: 'travel.trip.cancel', entityType: AUDIT.trip, entityId: trip.id });
    return fresh!;
  }
  return endAsCancelled(s, trip, reason, at);
}

/** Cancels a trip nobody is deciding; `behalf` says finance does it for the traveller. */
export async function endAsCancelled(
  s: ScopedSession,
  trip: TripRow,
  reason: string,
  at: Date,
  behalf?: Behalf,
): Promise<TripRow> {
  const today = await orgToday(s, at);
  const [row] = await s.tx
    .update(travelTrips)
    .set({
      status: 'cancelled',
      cancelledOn: today,
      cancelReason: reason || null,
      updatedBy: s.actor.userId,
    })
    .where(eq(travelTrips.id, trip.id))
    .returning();
  await s.audit({
    action: 'travel.trip.cancel',
    entityType: AUDIT.trip,
    entityId: trip.id,
    ...(behalf ? { metadata: { onBehalf: true, why: behalf.why, reason } } : {}),
  });
  await recordEvent(s, trip, {
    action: 'cancelled',
    toStatus: 'cancelled',
    note: reason || null,
    detail: {
      advance: trip.advancePaidPaise === null ? null : trip.advancePaidPaise.toString(),
      ...(behalf ? { onBehalf: true } : {}),
    },
  });
  return row!;
}

/** The traveller says they went and came back (the days actually travelled), which opens the settlement. */
export async function markTravelled(
  s: ScopedSession,
  id: string,
  input: { startOn: string; returnOn: string; reason?: string | null | undefined },
  options: { now?: Date } = {},
): Promise<TripRow> {
  assertTraveller(s);
  const at = options.now ?? clockNow();
  return travelled(s, await ownTrip(s, id), input, at);
}

/** Records the days a locked trip was travelled; `behalf` says finance says them for the traveller. */
export async function travelled(
  s: ScopedSession,
  trip: TripRow,
  input: { startOn: string; returnOn: string; reason?: string | null | undefined },
  at: Date,
  behalf?: Behalf,
): Promise<TripRow> {
  // Said again only while the actuals are still with the traveller (not handed in, or sent back).
  const again = trip.status === 'travelled' && trip.actualsSubmittedOn === null;
  if (!['approved', 'advance_paid'].includes(trip.status) && !again)
    throw new ConflictError('errors.travel.notTravelable');
  // Once finance has confirmed the figures the days are fixed with them.
  if (again) {
    const [confirmed] = await s.tx
      .select({ id: travelSettlements.id })
      .from(travelSettlements)
      .where(eq(travelSettlements.tripId, trip.id));
    if (confirmed) throw new ConflictError('errors.travel.settlementClosed');
  }
  if (trip.advanceRequestedPaise > 0n && trip.advancePaidPaise === null)
    throw new ConflictError('errors.travel.advanceNotPaid');
  const today = await orgToday(s, at);
  if (
    !isDate(input.startOn) ||
    !isDate(input.returnOn) ||
    input.startOn > input.returnOn ||
    input.returnOn > today ||
    daysBetween(input.startOn, input.returnOn) > MAX_DAYS
  )
    throw new ValidationError('errors.travel.badDates');
  // Days outside what was approved need a reason now; the manager sees it with the actuals.
  const outside =
    (trip.startsOn !== null && input.startOn < trip.startsOn) ||
    (trip.endsOn !== null && input.returnOn > trip.endsOn);
  const reason = reasonOf(input.reason);
  if (outside && (reason === null || reason.length < REASON_MIN))
    throw new ValidationError('errors.travel.actualsReasonRequired');
  if (reason && reason.length > REASON_MAX) throw new ValidationError('errors.travel.reasonLength');
  const [row] = await s.tx
    .update(travelTrips)
    .set({
      status: 'travelled',
      actualStartOn: input.startOn,
      actualReturnOn: input.returnOn,
      actualsReason: reason,
      updatedBy: s.actor.userId,
    })
    .where(eq(travelTrips.id, trip.id))
    .returning();
  await s.audit({
    action: 'travel.trip.travelled',
    entityType: AUDIT.trip,
    entityId: trip.id,
    after: { startOn: input.startOn, returnOn: input.returnOn },
    ...(behalf ? { metadata: { onBehalf: true, why: behalf.why, reason } } : {}),
  });
  await recordEvent(s, trip, {
    action: 'travelled',
    toStatus: 'travelled',
    detail: {
      startOn: input.startOn,
      returnOn: input.returnOn,
      ...(behalf ? { onBehalf: true } : {}),
    },
    ...(behalf ? { note: reason } : {}),
  });
  return row!;
}

import { and, asc, eq, inArray, ne, sql } from '@solarhr/db/orm';
import {
  expenseBills,
  approvalRequests,
  employments,
  expenseClaims,
  payrollRunPeople,
  payrollRuns,
  travelBillFacts,
  travelEvents,
  travelLegs,
  travelPayments,
  travelPayrollLinks,
  travelSettlementLines,
  travelSettlements,
  travelTrips,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  hasPermission,
  resubmitRequest,
  submitForApproval,
  withdrawRequestAsSystem,
  type ScopedSession,
} from '@solarhr/core';
import {
  addBill,
  createClaim,
  dimensionNames,
  isDate,
  orgToday,
  removeBill,
  seatOn,
  submitClaim,
  trustedSession,
  updateBill,
  withdrawClaim,
  type BillInput,
} from '@solarhr/module-expenses';
import { daysBetween } from '@solarhr/module-expenses/pure';
import {
  ACTUALS_ENTITY,
  AUDIT,
  MAX_DAYS,
  MODES,
  PURPOSE_MAX,
  REASON_MIN,
  TRAVEL_MODES,
  type ActualsTrigger,
  type BillKind,
  type LineResult,
  type PaymentMode,
  type RecoveryRoute,
  type TravelMode,
} from './constants';
import { now as clockNow } from './clock';
import { ownTrip, readableTrip } from './access';
import { cleanPayment } from './advance';
import { refusePayer, tripApprovers } from './approvers';
import { legInputsOf } from './trips';
import { tellTraveller } from './notify';
import { userNames } from './names';
import { travelPermissions as p } from './permissions';
import {
  kindOfCategory,
  policyBook,
  readCityClass,
  readEntitlement,
  readTolerance,
  requirePolicy,
  resolvePolicy,
} from './policy';
import {
  actualsTriggers,
  nightsBetween,
  nightsIn,
  positionOf,
  refusePayment,
  settle,
  stays,
  type ActualBill,
  type BillFacts,
  type Leg,
  type Settlement,
  type TripFlag,
} from './pure';
import { recordEvent, type Behalf, type TripRow } from './trail';
import { voucherNumber } from './vouchers';

/*
 * The settlement (EXP-06). The actuals are ordinary expense bills on a claim linked to the trip; the
 * claim is verified and approved by the expense workflow like any other. The settlement counts each
 * approved bill at no more than the entitlement allows, adds the daily allowance from the dates, and
 * sets that against the advance: a positive balance is paid to the traveller, a negative one is
 * recovered from them (a repayment, or a payroll deduction through the input-source seam). The trip
 * is settled only when what was paid and recovered brings the balance to exactly zero.
 */

type ClaimRow = typeof expenseClaims.$inferSelect;
type BillRow = typeof expenseBills.$inferSelect;
type FactsRow = typeof travelBillFacts.$inferSelect;

export interface FactsInput {
  kind: BillKind;
  mode?: string | null | undefined;
  travelClass?: string | null | undefined;
  city?: string | null | undefined;
  checkIn?: string | null | undefined;
  checkOut?: string | null | undefined;
}

/** A trip whose actuals may be entered and settled: travelled, or cancelled after an advance was paid. */
export function settlementOpen(trip: Pick<TripRow, 'status' | 'advancePaidPaise' | 'settledOn'>) {
  if (trip.settledOn) return false;
  return (
    trip.status === 'travelled' || (trip.status === 'cancelled' && trip.advancePaidPaise !== null)
  );
}

/**
 * Actuals are entered only while the settlement is not confirmed: after that the figures are fixed, so a
 * bill added later would be approved and never paid. Every path that enters or hands them in asks here.
 */
export async function assertActualsOpen(s: ScopedSession, trip: TripRow): Promise<void> {
  if (!settlementOpen(trip)) throw new ConflictError('errors.travel.settlementClosed');
  const [done] = await s.tx
    .select({ id: travelSettlements.id })
    .from(travelSettlements)
    .where(eq(travelSettlements.tripId, trip.id));
  if (done) throw new ConflictError('errors.travel.settlementClosed');
}

export async function claimOfTrip(s: ScopedSession, tripId: string): Promise<ClaimRow | null> {
  const [row] = await s.tx
    .select()
    .from(expenseClaims)
    .where(and(eq(expenseClaims.orgId, s.actor.orgId), eq(expenseClaims.tripId, tripId)));
  return row ?? null;
}

// ---------------------------------------------------------------------------------------------
// Entering the actuals

/** The actuals claim of a trip, made when the traveller first needs it (one per trip). */
export async function startActuals(s: ScopedSession, tripId: string): Promise<ClaimRow> {
  const trip = await ownTrip(s, tripId);
  await assertActualsOpen(s, trip);
  const existing = await claimOfTrip(s, trip.id);
  if (existing) return existing;
  const purpose = `Trip ${trip.serial ?? ''}: ${trip.purpose}`.slice(0, PURPOSE_MAX);
  const claim = await createClaim(s, { purpose, tripId: trip.id });
  await recordEvent(s, trip, { action: 'actuals_started', detail: { claim: claim.id } });
  return claim;
}

async function categoryKindOn(
  s: ScopedSession,
  trip: TripRow,
  categoryCode: string,
): Promise<BillKind> {
  const book = await policyBook(s);
  const resolution = requirePolicy(book, trip.startsOn ?? (await orgToday(s, clockNow())));
  return kindOfCategory(resolution, categoryCode);
}

/** The facts a bill must carry for its category (a fare or a hotel stay is checked against the entitlement, the rest is not). */
function checkFacts(kind: BillKind, facts: FactsInput): FactsInput {
  if (facts.kind !== kind) throw new ValidationError('errors.travel.factsKind');
  if (kind === 'fare') {
    const mode = facts.mode ?? '';
    const cls = facts.travelClass ?? '';
    if (
      !(MODES as readonly string[]).includes(mode) ||
      !(TRAVEL_MODES[mode as TravelMode] as readonly string[]).includes(cls)
    )
      throw new ValidationError('errors.travel.badClass');
    return { kind, mode, travelClass: cls };
  }
  if (kind === 'stay') {
    const city = (facts.city ?? '').trim();
    const checkIn = facts.checkIn ?? '';
    const checkOut = facts.checkOut ?? '';
    if (city.length < 2 || city.length > 60) throw new ValidationError('errors.travel.badCity');
    if (
      !isDate(checkIn) ||
      !isDate(checkOut) ||
      checkOut <= checkIn ||
      daysBetween(checkIn, checkOut) > MAX_DAYS
    )
      throw new ValidationError('errors.travel.stayDates');
    return { kind, city, checkIn, checkOut };
  }
  return { kind };
}

/**
 * A hotel bill is for nights the trip spent in that city, and no night is claimed twice: the nights a
 * bill counts for are never a number the traveller types.
 */
async function checkStay(
  s: ScopedSession,
  trip: TripRow,
  billId: string | null,
  facts: FactsInput,
): Promise<void> {
  if (facts.kind !== 'stay') return;
  const legRows = await s.tx
    .select()
    .from(travelLegs)
    .where(eq(travelLegs.tripId, trip.id))
    .orderBy(asc(travelLegs.legNo));
  const route = stays(legsOf(legRows), {
    startOn: trip.actualStartOn,
    returnOn: trip.actualReturnOn,
  });
  const there = nightsIn(route, facts.city!);
  if (there.size === 0) throw new ValidationError('errors.travel.stayCity');
  const nights = nightsBetween(facts.checkIn!, facts.checkOut!);
  if (nights.length === 0 || !nights.every((night) => there.has(night)))
    throw new ValidationError('errors.travel.stayOutside');
  const others = await s.tx
    .select()
    .from(travelBillFacts)
    .where(and(eq(travelBillFacts.tripId, trip.id), eq(travelBillFacts.kind, 'stay')));
  const taken = new Set(
    others.filter((o) => o.billId !== billId).flatMap((o) => nightsBetween(o.stayFrom!, o.stayTo!)),
  );
  if (nights.some((night) => taken.has(night)))
    throw new ValidationError('errors.travel.stayOverlap');
}

async function saveFacts(
  s: ScopedSession,
  trip: TripRow,
  billId: string,
  facts: FactsInput,
): Promise<void> {
  const values = {
    kind: facts.kind,
    mode: facts.mode ?? null,
    travelClass: facts.travelClass ?? null,
    city: facts.city ?? null,
    stayFrom: facts.checkIn ?? null,
    stayTo: facts.checkOut ?? null,
    updatedBy: s.actor.userId,
  };
  await s.tx
    .insert(travelBillFacts)
    .values({
      ...values,
      orgId: s.actor.orgId,
      tripId: trip.id,
      billId,
      personId: trip.personId,
      createdBy: s.actor.userId,
    })
    .onConflictDoUpdate({ target: travelBillFacts.billId, set: values });
  await s.audit({
    action: 'travel.bill_facts.save',
    entityType: AUDIT.facts,
    entityId: billId,
    metadata: { tripId: trip.id, kind: facts.kind },
  });
}

/** Adds one actual bill to the trip's claim, with what kind of cost it is. */
export async function addActualBill(
  s: ScopedSession,
  tripId: string,
  bill: BillInput,
  facts: FactsInput,
) {
  const trip = await ownTrip(s, tripId);
  await assertActualsOpen(s, trip);
  const clean = checkFacts(await categoryKindOn(s, trip, bill.categoryCode), facts);
  await checkStay(s, trip, null, clean);
  const claim = await startActuals(s, tripId);
  const view = await addBill(s, claim.id, bill);
  await saveFacts(s, trip, view.id, clean);
  return view;
}

async function billOfTrip(s: ScopedSession, trip: TripRow, billId: string): Promise<BillRow> {
  const claim = await claimOfTrip(s, trip.id);
  if (!claim) throw new NotFoundError();
  const [bill] = await s.tx
    .select()
    .from(expenseBills)
    .where(and(eq(expenseBills.claimId, claim.id), eq(expenseBills.id, billId)));
  if (!bill) throw new NotFoundError();
  return bill;
}

export async function updateActualBill(
  s: ScopedSession,
  tripId: string,
  billId: string,
  bill: BillInput,
  facts: FactsInput,
) {
  const trip = await ownTrip(s, tripId);
  await assertActualsOpen(s, trip);
  await billOfTrip(s, trip, billId);
  const clean = checkFacts(await categoryKindOn(s, trip, bill.categoryCode), facts);
  await checkStay(s, trip, billId, clean);
  const view = await updateBill(s, billId, bill);
  await saveFacts(s, trip, billId, clean);
  return view;
}

export async function removeActualBill(
  s: ScopedSession,
  tripId: string,
  billId: string,
): Promise<void> {
  const trip = await ownTrip(s, tripId);
  await assertActualsOpen(s, trip);
  await billOfTrip(s, trip, billId);
  await s.tx.delete(travelBillFacts).where(eq(travelBillFacts.billId, billId));
  await removeBill(s, billId);
}

/**
 * Sends actuals that are not what was approved back to the approving manager (the engine refuses the
 * traveller). Finance can confirm nothing until that is decided.
 */
async function requestActualsApproval(
  s: ScopedSession,
  trip: TripRow,
  triggers: ActualsTrigger[],
  actualsPaise: bigint,
  at: Date,
): Promise<void> {
  const facts = {
    subjectId: trip.personId,
    legalEntityId: trip.legalEntityId,
    ...(trip.departmentId ? { departmentId: trip.departmentId } : {}),
    amountPaise: actualsPaise,
  };
  const title = `Trip ${trip.serial}: actuals`;
  const [open] = trip.actualsRequestId
    ? await s.tx
        .select({ status: approvalRequests.status })
        .from(approvalRequests)
        .where(eq(approvalRequests.id, trip.actualsRequestId))
    : [];
  let requestId = trip.actualsRequestId;
  if (requestId && open?.status === 'sent_back') {
    await resubmitRequest(s, requestId, { facts, title }, { now: at });
  } else {
    const request = await submitForApproval(
      s,
      {
        entityType: ACTUALS_ENTITY,
        entityId: trip.id,
        makerId: trip.claimantUserId ?? s.actor.userId!,
        title,
        facts,
      },
      { now: at },
    );
    requestId = request.id;
  }
  await s.tx
    .update(travelTrips)
    .set({ actualsReview: triggers, actualsRequestId: requestId, actualsApprovedOn: null })
    .where(eq(travelTrips.id, trip.id));
  await recordEvent(s, trip, {
    action: 'actuals_to_approver',
    detail: { why: triggers.join(','), actuals: actualsPaise.toString() },
  });
}

/**
 * The traveller hands in the actuals: the claim goes to the verifier (every fare and hotel bill must say
 * what it is first), or, with nothing to claim, the trip goes to settlement on the allowance alone.
 */
export async function submitActuals(
  s: ScopedSession,
  tripId: string,
  input: { reason?: string | null | undefined } = {},
  options: { now?: Date } = {},
): Promise<TripRow> {
  const at = options.now ?? clockNow();
  return handIn(s, await ownTrip(s, tripId), input.reason, at);
}

/**
 * A request the manager sent back waits for its maker. Finance handing in for them closes it, so that
 * the actuals can be put to the manager again.
 */
async function releaseActualsRequest(s: ScopedSession, trip: TripRow, comment: string) {
  if (!trip.actualsRequestId) return;
  const [request] = await s.tx
    .select({
      status: approvalRequests.status,
      maker: approvalRequests.makerId,
      submitter: approvalRequests.submittedBy,
    })
    .from(approvalRequests)
    .where(eq(approvalRequests.id, trip.actualsRequestId));
  if (request?.status !== 'sent_back') return;
  if (request.maker === s.actor.userId || request.submitter === s.actor.userId) return;
  await withdrawRequestAsSystem(trustedSession(s), trip.actualsRequestId, {
    comment,
    causedBy: { entityType: AUDIT.trip, entityId: trip.id },
    closedBy: 'hr',
  });
}

/** Hands in the actuals of a locked trip; `behalf` says finance does it for the traveller. */
export async function handIn(
  s: ScopedSession,
  trip: TripRow,
  givenReason: string | null | undefined,
  at: Date,
  behalf?: Behalf,
): Promise<TripRow> {
  await assertActualsOpen(s, trip);
  const claim = await claimOfTrip(s, trip.id);
  const bills = claim
    ? await s.tx.select().from(expenseBills).where(eq(expenseBills.claimId, claim.id))
    : [];
  const editable = claim !== null && ['draft', 'sent_back'].includes(claim.status);
  // Handed in once, unless the desk sent the bills back.
  if (trip.actualsSubmittedOn && claim?.status !== 'sent_back')
    throw new ConflictError('errors.travel.actualsAlready');
  const today = await orgToday(s, at);
  requirePolicy(await policyBook(s), trip.startsOn ?? today);
  if (behalf) await releaseActualsRequest(s, trip, givenReason ?? '');
  const forClaimant = behalf !== undefined;
  const sending = claim !== null && editable && bills.length > 0 && !behalf?.leaveOutBills;
  if (sending) {
    const facts = await s.tx
      .select()
      .from(travelBillFacts)
      .where(eq(travelBillFacts.tripId, trip.id));
    for (const bill of bills) {
      const kind = await categoryKindOn(s, trip, bill.categoryCode);
      const have = facts.find((f) => f.billId === bill.id);
      if (kind !== 'other' && have?.kind !== kind)
        throw new ValidationError('errors.travel.factsMissing');
    }
    await submitClaim(s, claim.id, { now: at, fromTrip: true, forClaimant });
  } else if (claim && editable) {
    // Nothing handed in: a claim left empty, or closed without its bills, waits for nobody.
    await withdrawClaim(s, claim.id, { fromTrip: true, forClaimant });
  }
  const sent = sending ? bills.length : 0;
  const reason = givenReason?.trim() || trip.actualsReason;
  const [row] = await s.tx
    .update(travelTrips)
    .set({
      actualsSubmittedOn: today,
      actualsReason: reason ?? null,
      actualsReview: [],
      actualsApprovedOn: null,
      updatedBy: s.actor.userId,
    })
    .where(eq(travelTrips.id, trip.id))
    .returning();
  await s.audit({
    action: 'travel.actuals.submit',
    entityType: AUDIT.trip,
    entityId: trip.id,
    after: { bills: sent },
    ...(behalf
      ? { metadata: { onBehalf: true, why: behalf.why, reason, leftOut: bills.length - sent } }
      : {}),
  });
  await recordEvent(s, trip, {
    action: sent > 0 ? 'actuals_submitted' : 'actuals_none',
    detail: { bills: sent, ...(behalf ? { onBehalf: true } : {}) },
    ...(behalf ? { note: reason } : {}),
  });
  const g = await gatherSettlement(s, row!);
  if (g.triggers.length > 0) {
    if (g.triggers.some((t) => t !== 'allowance_only') && (reason?.length ?? 0) < REASON_MIN)
      throw new ValidationError('errors.travel.actualsReasonRequired');
    await requestActualsApproval(s, row!, g.triggers, g.settlement.actualsPaise, at);
  }
  return row!;
}

// ---------------------------------------------------------------------------------------------
// Working the settlement out

export interface Gathered {
  trip: TripRow;
  claim: ClaimRow | null;
  settlement: Settlement;
  /** The actuals are in and the claim, if any, is decided. */
  final: boolean;
  waiting: 'actuals' | 'claim' | 'approval' | null;
  /** Why the approving manager has to agree first (empty when the actuals are what was approved). */
  triggers: ActualsTrigger[];
  needsApproval: boolean;
  approvalPending: boolean;
  bills: Map<string, BillRow>;
  facts: Map<string, FactsRow>;
  versionIds: string[];
}

/** The stored route as the pure functions read it. */
function legsOf(rows: (typeof travelLegs.$inferSelect)[]): Leg[] {
  return legInputsOf(rows).map((l, i) => ({
    legNo: i + 1,
    ...l,
    cityClass: rows.find((r) => r.legNo === i + 1)?.cityClass ?? 'C',
  }));
}

const flagsOf = (trip: TripRow): TripFlag[] =>
  trip.hasException
    ? trip.flags.map((f) => ({
        code: f.code as TripFlag['code'],
        ...(f.legNo !== undefined ? { legNo: f.legNo } : {}),
        ...(f.overPaise !== undefined ? { overPaise: BigInt(f.overPaise) } : {}),
      }))
    : [];

/** Counts the trip's actuals now: the same figures the traveller sees while entering them and the settlement confirms. */
export async function gatherSettlement(s: ScopedSession, trip: TripRow): Promise<Gathered> {
  const claim = await claimOfTrip(s, trip.id);
  const billRows = claim
    ? await s.tx
        .select()
        .from(expenseBills)
        .where(eq(expenseBills.claimId, claim.id))
        .orderBy(asc(expenseBills.lineNo))
    : [];
  const factRows = await s.tx
    .select()
    .from(travelBillFacts)
    .where(eq(travelBillFacts.tripId, trip.id));
  const legRows = await s.tx
    .select()
    .from(travelLegs)
    .where(eq(travelLegs.tripId, trip.id))
    .orderBy(asc(travelLegs.legNo));
  const book = await policyBook(s);
  const resolution = resolvePolicy(book, trip.startsOn ?? (await orgToday(s, clockNow())));
  const ent = readEntitlement(resolution, trip.gradeCode);
  const legs = legsOf(legRows);
  const counted = !claim || !['rejected', 'withdrawn'].includes(claim.status);
  const decided = !claim || ['approved', 'rejected', 'withdrawn'].includes(claim.status);
  const actualBills: ActualBill[] = counted
    ? billRows.map((b) => {
        const f = factRows.find((x) => x.billId === b.id);
        const facts: BillFacts | null = f
          ? {
              kind: f.kind as BillKind,
              mode: f.mode,
              travelClass: f.travelClass,
              city: f.city,
              checkIn: f.stayFrom,
              checkOut: f.stayTo,
              cityClass: f.city ? readCityClass(resolution, f.city) : null,
            }
          : null;
        return {
          billId: b.id,
          lineNo: b.lineNo,
          categoryKind: kindOfCategory(resolution, b.categoryCode),
          claimedPaise: b.amountPaise,
          // The verifier's decision once there is one; until then the bill as entered (a preview).
          acceptedPaise:
            claim?.status === 'approved'
              ? (b.verifiedAmountPaise ?? 0n)
              : (b.verifiedAmountPaise ?? b.amountPaise),
          facts,
        };
      })
    : [];
  const settlement = settle({
    legs,
    approvedFlags: flagsOf(trip),
    ent,
    bills: actualBills,
    advancePaise: trip.advancePaidPaise ?? 0n,
    actual: { startOn: trip.actualStartOn, returnOn: trip.actualReturnOn },
    cancelled: trip.status === 'cancelled',
  });
  const final = trip.actualsSubmittedOn !== null && decided;
  const triggers = actualsTriggers({
    cancelled: trip.status === 'cancelled',
    startsOn: trip.startsOn,
    endsOn: trip.endsOn,
    startOn: trip.actualStartOn,
    returnOn: trip.actualReturnOn,
    billsPaise: settlement.billsPaise,
    allowancePaise: settlement.allowancePaise,
    estimatePaise: trip.estimatePaise,
    tolerancePercent: readTolerance(resolution),
  });
  const needsApproval = triggers.length > 0 && trip.actualsApprovedOn === null;
  const [request] = trip.actualsRequestId
    ? await s.tx
        .select({ status: approvalRequests.status })
        .from(approvalRequests)
        .where(eq(approvalRequests.id, trip.actualsRequestId))
    : [];
  const approvalPending = needsApproval && request?.status === 'pending';
  const waiting =
    trip.actualsSubmittedOn === null
      ? 'actuals'
      : !decided
        ? 'claim'
        : approvalPending
          ? 'approval'
          : null;
  return {
    trip,
    claim,
    settlement,
    final,
    waiting,
    triggers,
    needsApproval,
    approvalPending,
    bills: new Map(billRows.map((b) => [b.id, b])),
    facts: new Map(factRows.map((f) => [f.billId, f])),
    versionIds: resolution ? [resolution.versionId] : [],
  };
}

// ---------------------------------------------------------------------------------------------
// Confirming it, paying it, recovering it

async function settleIfZero(
  s: ScopedSession,
  trip: TripRow,
  balancePaise: bigint,
  payments: readonly { kind: string; amountPaise: bigint }[],
  today: string,
): Promise<boolean> {
  if (trip.settledOn || positionOf(balancePaise, payments).outstandingPaise !== 0n) return false;
  await s.tx
    .update(travelTrips)
    .set({
      status: trip.status === 'cancelled' ? 'cancelled' : 'settled',
      settledOn: today,
      updatedBy: s.actor.userId,
    })
    .where(eq(travelTrips.id, trip.id));
  await s.audit({ action: 'travel.trip.settle', entityType: AUDIT.trip, entityId: trip.id });
  await recordEvent(s, trip, {
    action: 'settled',
    toStatus: trip.status === 'cancelled' ? 'cancelled' : 'settled',
    detail: { balance: balancePaise.toString() },
  });
  await tellTraveller(s, trip, 'settled');
  return true;
}

export function assertFinance(s: ScopedSession): string {
  if (!hasPermission(s.actor, p['travel.payment.record']) || !s.actor.userId)
    throw new AccessDeniedError();
  return s.actor.userId;
}

/** Everyone who took a step of this trip for its traveller: they do not confirm its figures. */
export async function actedFor(s: ScopedSession, tripId: string): Promise<Set<string>> {
  const rows = await s.tx
    .select({ actor: travelEvents.actorUserId })
    .from(travelEvents)
    .where(and(eq(travelEvents.tripId, tripId), sql`${travelEvents.detail}->>'onBehalf' = 'true'`));
  return new Set(rows.map((r) => r.actor).filter((a): a is string => a !== null));
}

/** Fixes the settlement: every figure is written down, and from then on only payments move it to zero. */
export async function confirmSettlement(
  s: ScopedSession,
  tripId: string,
  options: { now?: Date } = {},
) {
  const me = assertFinance(s);
  const at = options.now ?? clockNow();
  const trip = await readableTrip(s, tripId, p['travel.payment.record'], true);
  const approvers = await tripApprovers(s, trip);
  const refused = refusePayer(me, trip, approvers);
  if (refused) throw new AccessDeniedError(refused);
  if ((await actedFor(s, trip.id)).has(me))
    throw new AccessDeniedError('errors.travel.behalfConfirms');
  if (!settlementOpen(trip)) throw new ConflictError('errors.travel.settlementClosed');
  const [done] = await s.tx
    .select({ id: travelSettlements.id })
    .from(travelSettlements)
    .where(eq(travelSettlements.tripId, trip.id));
  if (done) throw new ConflictError('errors.travel.alreadyConfirmed');
  requirePolicy(await policyBook(s), trip.startsOn ?? (await orgToday(s, at)));
  const g = await gatherSettlement(s, trip);
  if (!g.final) throw new ConflictError('errors.travel.notFinal');
  if (g.needsApproval) {
    if (g.approvalPending) throw new ConflictError('errors.travel.actualsNotApproved');
    // What the desk decided made the actuals something the manager has not agreed to: ask first.
    await requestActualsApproval(s, trip, g.triggers, g.settlement.actualsPaise, at);
    return { settlementId: null, balancePaise: null, sentForApproval: true };
  }
  const today = await orgToday(s, at);
  const z = g.settlement;
  const [row] = await s.tx
    .insert(travelSettlements)
    .values({
      orgId: s.actor.orgId,
      tripId: trip.id,
      personId: trip.personId,
      legalEntityId: trip.legalEntityId,
      departmentId: trip.departmentId,
      billsPaise: z.billsPaise,
      allowancePaise: z.allowancePaise,
      actualsPaise: z.actualsPaise,
      advancePaise: z.advancePaise,
      balancePaise: z.balancePaise,
      claimId: g.claim?.id ?? null,
      confirmedBy: me,
      confirmedOn: today,
      policyVersionIds: g.versionIds,
    })
    .returning();
  if (z.lines.length > 0) {
    await s.tx.insert(travelSettlementLines).values(
      z.lines.map((l) => ({
        orgId: s.actor.orgId,
        tripId: trip.id,
        settlementId: row!.id,
        lineNo: l.lineNo,
        kind: l.kind,
        billId: l.billId,
        result: l.result,
        claimedPaise: l.claimedPaise,
        acceptedPaise: l.acceptedPaise,
        limitPaise: l.limitPaise,
        payablePaise: l.payablePaise,
        detail: l.detail,
      })),
    );
  }
  await s.audit({
    action: 'travel.settlement.confirm',
    entityType: AUDIT.settlement,
    entityId: trip.id,
    after: {
      actuals: z.actualsPaise.toString(),
      advance: z.advancePaise.toString(),
      balance: z.balancePaise.toString(),
    },
  });
  await recordEvent(s, trip, {
    action: 'settlement_confirmed',
    detail: {
      bills: z.billsPaise.toString(),
      allowance: z.allowancePaise.toString(),
      actuals: z.actualsPaise.toString(),
      advance: z.advancePaise.toString(),
      balance: z.balancePaise.toString(),
    },
  });
  if (!(await settleIfZero(s, trip, z.balancePaise, [], today))) {
    await tellTraveller(s, trip, 'settlement_ready');
  }
  return {
    settlementId: row!.id,
    balancePaise: z.balancePaise.toString(),
    sentForApproval: false,
  };
}

export interface PaymentInput {
  kind: 'balance' | 'repayment';
  amountPaise: bigint;
  paidOn: string;
  mode: PaymentMode;
  reference: string;
}

/**
 * How much of what a traveller owes payroll will still take by itself: what a paid run carried forward,
 * as long as a run is still to pay them. A run not yet paid may already hold it. Beyond that, once finance
 * takes the balance as a repayment payroll is told and drops it; recovered through salary, it is taken
 * while they hold a job in any legal entity, or their last month is not yet run. Nothing else may collect
 * that part, or it is paid twice.
 */
export async function payrollHolds(
  s: ScopedSession,
  personId: string,
  settlement: { payrollCarriedPaise: bigint; recoveryRoute: string | null },
  today: string,
): Promise<bigint> {
  const carriedPaise = settlement.payrollCarriedPaise;
  if (carriedPaise <= 0n) return 0n;
  const runs = await s.tx
    .select({ status: payrollRuns.status, periodTo: payrollRuns.periodTo })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        eq(payrollRunPeople.personId, personId),
        ne(payrollRunPeople.state, 'excluded'),
      ),
    );
  if (runs.some((r) => !['paid', 'cancelled'].includes(r.status))) return carriedPaise;
  if (settlement.recoveryRoute !== 'salary') return 0n;
  if ((await seatOn(s, personId, today)) !== null) return carriedPaise;
  const jobs = await s.tx
    .select({ endDate: employments.endDate })
    .from(employments)
    .where(and(eq(employments.orgId, s.actor.orgId), eq(employments.personId, personId)));
  const lastDay = jobs
    .map((j) => j.endDate ?? '9999-12-31')
    .sort()
    .at(-1);
  const lastRun = runs
    .filter((r) => r.status === 'paid')
    .map((r) => r.periodTo)
    .sort()
    .at(-1);
  return lastDay && lastRun && lastRun >= lastDay ? 0n : carriedPaise;
}

/** Records money moving after the settlement: the balance paid to the traveller, or a repayment received from them. */
export async function recordSettlementPayment(
  s: ScopedSession,
  tripId: string,
  input: PaymentInput,
  options: { now?: Date } = {},
) {
  const me = assertFinance(s);
  const at = options.now ?? clockNow();
  const trip = await readableTrip(s, tripId, p['travel.payment.record'], true);
  const [settlement] = await s.tx
    .select()
    .from(travelSettlements)
    .where(eq(travelSettlements.tripId, trip.id))
    .for('update');
  // A settled trip can still owe a refund (payroll took more than was owed).
  if (!settlement) throw new ConflictError('errors.travel.nothingToPay');
  const refused = refusePayer(me, trip, await tripApprovers(s, trip));
  if (refused) throw new AccessDeniedError(refused);
  if (input.kind === 'repayment' && settlement.recoveryRoute === 'salary') {
    throw new ConflictError('errors.travel.recoveryBySalary');
  }
  const today = await orgToday(s, at);
  const reference = cleanPayment(input, today);
  const existing = await s.tx
    .select()
    .from(travelPayments)
    .where(eq(travelPayments.tripId, trip.id));
  const position = positionOf(settlement.balancePaise, existing);
  let outstanding = position.outstandingPaise;
  if (input.kind === 'repayment' && outstanding < 0n) {
    // What payroll still holds is not to be repaid as well.
    outstanding += await payrollHolds(s, trip.personId, settlement, today);
    if (outstanding >= 0n) throw new ConflictError('errors.travel.recoveryInRun');
  }
  const why = refusePayment(input.kind, input.amountPaise, outstanding);
  if (why) throw new ValidationError(`errors.travel.payment.${why}`);
  await s.tx.insert(travelPayments).values({
    orgId: s.actor.orgId,
    tripId: trip.id,
    personId: trip.personId,
    legalEntityId: trip.legalEntityId,
    departmentId: trip.departmentId,
    kind: input.kind,
    mode: input.mode,
    reference,
    paidOn: input.paidOn,
    amountPaise: input.amountPaise,
    recordedBy: me,
    voucherNumber: await voucherNumber(s, trip, input.kind),
  });
  await s.audit({
    action: `travel.settlement.${input.kind}`,
    entityType: AUDIT.payment,
    entityId: trip.id,
    after: { amount: input.amountPaise.toString(), mode: input.mode, paidOn: input.paidOn },
  });
  await recordEvent(s, trip, {
    action: input.kind === 'balance' ? 'balance_paid' : 'repayment_received',
    detail: {
      amount: input.amountPaise.toString(),
      mode: input.mode,
      reference,
      paidOn: input.paidOn,
    },
  });
  if (input.kind === 'balance') await tellTraveller(s, trip, 'balance_paid');
  const after = [...existing, { kind: input.kind, amountPaise: input.amountPaise }];
  const closed = await settleIfZero(s, trip, settlement.balancePaise, after, today);
  return {
    outstandingPaise: positionOf(settlement.balancePaise, after).outstandingPaise.toString(),
    settled: closed,
  };
}

/** Chooses how a balance owed by the traveller is recovered: a repayment they make, or a deduction from salary. */
export async function chooseRecovery(
  s: ScopedSession,
  tripId: string,
  route: RecoveryRoute,
): Promise<void> {
  const me = assertFinance(s);
  const trip = await readableTrip(s, tripId, p['travel.payment.record'], true);
  const refused = refusePayer(me, trip, await tripApprovers(s, trip));
  if (refused) throw new AccessDeniedError(refused);
  const [settlement] = await s.tx
    .select()
    .from(travelSettlements)
    .where(eq(travelSettlements.tripId, trip.id))
    .for('update');
  if (!settlement || trip.settledOn || settlement.balancePaise >= 0n)
    throw new ConflictError('errors.travel.nothingToRecover');
  if (settlement.recoveryRoute === route) return;
  if (route === 'repayment') {
    // A run already worked out with this recovery in it is paid first. What a paid run carried is
    // dropped by payroll from then on (see the carried-owed check in `payroll.ts`).
    const links = await s.tx
      .select({ status: payrollRuns.status })
      .from(travelPayrollLinks)
      .innerJoin(payrollRuns, eq(payrollRuns.id, travelPayrollLinks.runId))
      .where(and(eq(travelPayrollLinks.tripId, trip.id), eq(travelPayrollLinks.done, false)));
    if (links.some((l) => l.status !== 'cancelled'))
      throw new ConflictError('errors.travel.recoveryInRun');
  }
  await s.tx
    .update(travelSettlements)
    .set({ recoveryRoute: route })
    .where(eq(travelSettlements.id, settlement.id));
  await s.audit({
    action: 'travel.settlement.recovery',
    entityType: AUDIT.settlement,
    entityId: trip.id,
    after: { route },
  });
  await recordEvent(s, trip, { action: 'recovery_chosen', detail: { route } });
}

// ---------------------------------------------------------------------------------------------
// What the screens read

export interface LineView {
  lineNo: number;
  kind: 'bill' | 'allowance';
  billId: string | null;
  result: LineResult;
  claimedPaise: string;
  acceptedPaise: string;
  limitPaise: string | null;
  payablePaise: string;
  detail: Record<string, string | number | boolean | null>;
  bill: {
    lineNo: number;
    billDate: string;
    categoryName: string;
    vendor: string;
    description: string;
    hasFile: boolean;
    flagged: boolean;
  } | null;
  facts: {
    kind: string;
    mode: string | null;
    travelClass: string | null;
    city: string | null;
    checkIn: string | null;
    checkOut: string | null;
    nights: number | null;
  } | null;
}

export interface PaymentView {
  id: string;
  kind: string;
  mode: string;
  reference: string;
  paidOn: string;
  amountPaise: string;
  recordedByName: string | null;
}

export interface SettlementView {
  /** `preview`: worked out now from the bills as they stand; `confirmed`: fixed by finance. */
  state: 'preview' | 'confirmed';
  final: boolean;
  waiting: 'actuals' | 'claim' | 'approval' | null;
  /** Handing in needs a reason: other dates than approved, or more than the estimate. */
  needsReason: boolean;
  /** The reporting manager has still to agree to the actuals (whatever else is waiting too). */
  withManager: boolean;
  claim: { id: string; serial: string | null; status: string; billCount: number } | null;
  lines: LineView[];
  billsPaise: string;
  allowancePaise: string;
  actualsPaise: string;
  advancePaise: string;
  balancePaise: string;
  outstandingPaise: string;
  paidToPersonPaise: string;
  recoveredPaise: string;
  recoveryRoute: string | null;
  /** What payroll could not take in a paid run and carries to the next by itself. */
  payrollCarriedPaise: string;
  /** What the traveller may still repay directly: what is owed less what payroll will take. */
  repayablePaise: string;
  /** Payroll took more than was owed: to be paid back to the traveller. */
  refundDuePaise: string;
  confirmedOn: string | null;
  payments: PaymentView[];
}

/** The settlement of a trip for a reader of the trip: confirmed figures once finance fixed them, else a live preview. */
export async function settlementView(
  s: ScopedSession,
  trip: TripRow,
): Promise<SettlementView | null> {
  const open = settlementOpen(trip);
  const [confirmed] = await s.tx
    .select()
    .from(travelSettlements)
    .where(eq(travelSettlements.tripId, trip.id));
  if (!open && !confirmed) return null;
  const paymentRows = await s.tx
    .select()
    .from(travelPayments)
    .where(eq(travelPayments.tripId, trip.id))
    .orderBy(asc(travelPayments.paidOn), asc(travelPayments.createdAt));
  const names = await userNames(
    s,
    paymentRows.map((x) => x.recordedBy),
  );
  const payments: PaymentView[] = paymentRows.map((x) => ({
    id: x.id,
    kind: x.kind,
    mode: x.mode,
    reference: x.reference,
    paidOn: x.paidOn,
    amountPaise: x.amountPaise.toString(),
    recordedByName: x.recordedBy ? (names.get(x.recordedBy) ?? null) : null,
  }));
  const g = await gatherSettlement(s, trip);
  const claim = g.claim
    ? {
        id: g.claim.id,
        serial: g.claim.serial,
        status: g.claim.status,
        billCount: g.bills.size,
      }
    : null;
  const categories = await dimensionNames(s, 'category');
  const billView = (billId: string | null): LineView['bill'] => {
    const b = billId ? g.bills.get(billId) : undefined;
    if (!b) return null;
    return {
      lineNo: b.lineNo,
      billDate: b.billDate,
      categoryName: categories.get(b.categoryCode) ?? b.categoryCode,
      vendor: b.vendor,
      description: b.description,
      hasFile: b.documentId !== null,
      flagged: (b.flags as unknown[]).length > 0,
    };
  };
  const factView = (billId: string | null): LineView['facts'] => {
    const f = billId ? g.facts.get(billId) : undefined;
    return f
      ? {
          kind: f.kind,
          mode: f.mode,
          travelClass: f.travelClass,
          city: f.city,
          checkIn: f.stayFrom,
          checkOut: f.stayTo,
          nights: f.stayFrom && f.stayTo ? nightsBetween(f.stayFrom, f.stayTo).length : null,
        }
      : null;
  };
  let lines: LineView[];
  let figures: {
    billsPaise: bigint;
    allowancePaise: bigint;
    actualsPaise: bigint;
    advancePaise: bigint;
    balancePaise: bigint;
  };
  if (confirmed) {
    const stored = await s.tx
      .select()
      .from(travelSettlementLines)
      .where(eq(travelSettlementLines.settlementId, confirmed.id))
      .orderBy(asc(travelSettlementLines.lineNo));
    // A confirmed bill line may belong to a claim the screens read now: gather its bill rows by id.
    const missing = stored
      .map((l) => l.billId)
      .filter((i): i is string => i !== null && !g.bills.has(i));
    if (missing.length > 0) {
      const rows = await s.tx.select().from(expenseBills).where(inArray(expenseBills.id, missing));
      for (const r of rows) g.bills.set(r.id, r);
    }
    lines = stored.map((l) => ({
      lineNo: l.lineNo,
      kind: l.kind as 'bill' | 'allowance',
      billId: l.billId,
      result: l.result as LineResult,
      claimedPaise: l.claimedPaise.toString(),
      acceptedPaise: l.acceptedPaise.toString(),
      limitPaise: l.limitPaise === null ? null : l.limitPaise.toString(),
      payablePaise: l.payablePaise.toString(),
      detail: l.detail,
      bill: billView(l.billId),
      facts: factView(l.billId),
    }));
    figures = confirmed;
  } else {
    lines = g.settlement.lines.map((l) => ({
      lineNo: l.lineNo,
      kind: l.kind,
      billId: l.billId,
      result: l.result,
      claimedPaise: l.claimedPaise.toString(),
      acceptedPaise: l.acceptedPaise.toString(),
      limitPaise: l.limitPaise === null ? null : l.limitPaise.toString(),
      payablePaise: l.payablePaise.toString(),
      detail: l.detail,
      bill: billView(l.billId),
      facts: factView(l.billId),
    }));
    figures = g.settlement;
  }
  const position = positionOf(figures.balancePaise, paymentRows);
  const owed = confirmed && position.outstandingPaise < 0n ? -position.outstandingPaise : 0n;
  const holds = confirmed
    ? await payrollHolds(s, trip.personId, confirmed, await orgToday(s, clockNow()))
    : 0n;
  return {
    state: confirmed ? 'confirmed' : 'preview',
    final: confirmed ? true : g.final && !g.approvalPending,
    waiting: confirmed ? null : g.waiting,
    needsReason: !confirmed && g.triggers.some((t) => t !== 'allowance_only'),
    withManager: !confirmed && g.approvalPending,
    claim,
    lines,
    billsPaise: figures.billsPaise.toString(),
    allowancePaise: figures.allowancePaise.toString(),
    actualsPaise: figures.actualsPaise.toString(),
    advancePaise: figures.advancePaise.toString(),
    balancePaise: figures.balancePaise.toString(),
    outstandingPaise: position.outstandingPaise.toString(),
    paidToPersonPaise: position.paidToPersonPaise.toString(),
    recoveredPaise: position.recoveredPaise.toString(),
    recoveryRoute: confirmed?.recoveryRoute ?? null,
    payrollCarriedPaise: (confirmed?.payrollCarriedPaise ?? 0n).toString(),
    repayablePaise: (owed > holds ? owed - holds : 0n).toString(),
    refundDuePaise: (figures.balancePaise < 0n && position.outstandingPaise > 0n
      ? position.outstandingPaise
      : 0n
    ).toString(),
    confirmedOn: confirmed?.confirmedOn ?? null,
    payments,
  };
}

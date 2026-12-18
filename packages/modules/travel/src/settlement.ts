import { and, asc, eq, inArray } from '@solarhr/db/orm';
import {
  expenseBills,
  expenseClaims,
  payrollRuns,
  travelBillFacts,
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
  updateBill,
  withdrawClaim,
  type BillInput,
} from '@solarhr/module-expenses';
import {
  AUDIT,
  MODES,
  PURPOSE_MAX,
  TRAVEL_MODES,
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
  resolvePolicy,
} from './policy';
import {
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
import { recordEvent, type TripRow } from './trail';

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
  if (!settlementOpen(trip)) throw new ConflictError('errors.travel.settlementClosed');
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
  const resolution = resolvePolicy(book, trip.startsOn ?? (await orgToday(s, clockNow())));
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
    if (!isDate(checkIn) || !isDate(checkOut) || checkOut <= checkIn)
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
  if (!settlementOpen(trip)) throw new ConflictError('errors.travel.settlementClosed');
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
  if (!settlementOpen(trip)) throw new ConflictError('errors.travel.settlementClosed');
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
  if (!settlementOpen(trip)) throw new ConflictError('errors.travel.settlementClosed');
  await billOfTrip(s, trip, billId);
  await s.tx.delete(travelBillFacts).where(eq(travelBillFacts.billId, billId));
  await removeBill(s, billId);
}

/**
 * The traveller hands in the actuals: the claim goes to the verifier (every fare and hotel bill must say
 * what it is first), or, with nothing to claim, the trip goes to settlement on the allowance alone.
 */
export async function submitActuals(
  s: ScopedSession,
  tripId: string,
  options: { now?: Date } = {},
): Promise<TripRow> {
  const at = options.now ?? clockNow();
  const trip = await ownTrip(s, tripId);
  if (!settlementOpen(trip)) throw new ConflictError('errors.travel.settlementClosed');
  const claim = await claimOfTrip(s, trip.id);
  const bills = claim
    ? await s.tx.select().from(expenseBills).where(eq(expenseBills.claimId, claim.id))
    : [];
  const today = await orgToday(s, at);
  if (claim && bills.length > 0) {
    if (!['draft', 'sent_back'].includes(claim.status))
      throw new ConflictError('errors.travel.actualsAlready');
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
    await submitClaim(s, claim.id, { now: at, fromTrip: true });
  } else {
    if (trip.actualsSubmittedOn) throw new ConflictError('errors.travel.actualsAlready');
    // Nothing to claim: a claim started and left empty is withdrawn so it does not wait for anyone.
    if (claim && ['draft', 'sent_back'].includes(claim.status))
      await withdrawClaim(s, claim.id, { fromTrip: true });
  }
  const [row] = await s.tx
    .update(travelTrips)
    .set({ actualsSubmittedOn: today, updatedBy: s.actor.userId })
    .where(eq(travelTrips.id, trip.id))
    .returning();
  await s.audit({
    action: 'travel.actuals.submit',
    entityType: AUDIT.trip,
    entityId: trip.id,
    after: { bills: bills.length },
  });
  await recordEvent(s, trip, {
    action: bills.length > 0 ? 'actuals_submitted' : 'actuals_none',
    detail: { bills: bills.length },
  });
  return row!;
}

// ---------------------------------------------------------------------------------------------
// Working the settlement out

export interface Gathered {
  trip: TripRow;
  claim: ClaimRow | null;
  settlement: Settlement;
  /** The figures can be confirmed now: the actuals are in and the claim, if any, is decided. */
  final: boolean;
  waiting: 'actuals' | 'claim' | null;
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
  const waiting = trip.actualsSubmittedOn === null ? 'actuals' : decided ? null : 'claim';
  return {
    trip,
    claim,
    settlement,
    final,
    waiting,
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
  if (positionOf(balancePaise, payments).outstandingPaise !== 0n) return false;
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

function assertFinance(s: ScopedSession): string {
  if (!hasPermission(s.actor, p['travel.payment.record']) || !s.actor.userId)
    throw new AccessDeniedError();
  return s.actor.userId;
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
  if (!settlementOpen(trip)) throw new ConflictError('errors.travel.settlementClosed');
  const [done] = await s.tx
    .select({ id: travelSettlements.id })
    .from(travelSettlements)
    .where(eq(travelSettlements.tripId, trip.id));
  if (done) throw new ConflictError('errors.travel.alreadyConfirmed');
  const g = await gatherSettlement(s, trip);
  if (!g.final) throw new ConflictError('errors.travel.notFinal');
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
  return { settlementId: row!.id, balancePaise: z.balancePaise.toString() };
}

export interface PaymentInput {
  kind: 'balance' | 'repayment';
  amountPaise: bigint;
  paidOn: string;
  mode: PaymentMode;
  reference: string;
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
  if (!settlement || trip.settledOn) throw new ConflictError('errors.travel.nothingToPay');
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
  const why = refusePayment(input.kind, input.amountPaise, position.outstandingPaise);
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
  options: { now?: Date } = {},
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
  // Someone who has left is paid by no further run, so nothing waits for them in payroll.
  let left = false;
  if (route === 'repayment') {
    const today = await orgToday(s, options.now ?? clockNow());
    left = (await seatOn(s, trip.personId, today)) === null;
    const links = await s.tx
      .select({ status: payrollRuns.status })
      .from(travelPayrollLinks)
      .innerJoin(payrollRuns, eq(payrollRuns.id, travelPayrollLinks.runId))
      .where(and(eq(travelPayrollLinks.tripId, trip.id), eq(travelPayrollLinks.done, false)));
    const waiting = links.some((l) => l.status !== 'cancelled');
    if (!left && (waiting || settlement.payrollCarriedPaise > 0n))
      throw new ConflictError('errors.travel.recoveryInRun');
  }
  await s.tx
    .update(travelSettlements)
    .set({ recoveryRoute: route, ...(left ? { payrollCarriedPaise: 0n } : {}) })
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
  waiting: 'actuals' | 'claim' | null;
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
  return {
    state: confirmed ? 'confirmed' : 'preview',
    final: confirmed ? true : g.final,
    waiting: confirmed ? null : g.waiting,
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
    confirmedOn: confirmed?.confirmedOn ?? null,
    payments,
  };
}

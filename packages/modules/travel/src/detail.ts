import { and, asc, desc, eq, inArray, ne, or, sql } from '@solarhr/db/orm';
import { people, travelEvents, travelLegs, travelPayments, travelTrips } from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  businessDate,
  getRequestDetail,
  hasPermission,
  type ScopedSession,
} from '@solarhr/core';
import { departmentNames, orgToday, personLines } from '@solarhr/module-expenses';
import { orgTimeZone } from '@solarhr/module-attendance';
import type { TripStatus } from './constants';
import { now as clockNow } from './clock';
import { ownTrip, readableTrip } from './access';
import { refusePayer, tripApprovers } from './approvers';
import { behalfWhy } from './behalf';
import { computeTrip, previewOf, type TripPreview } from './compute';
import { userNames } from './names';
import { travelPermissions as p } from './permissions';
import { legInputsOf } from './trips';
import {
  actedFor,
  settlementOpen,
  settlementView,
  type PaymentView,
  type SettlementView,
} from './settlement';
import { tripsResource } from './resources';
import type { TripRow } from './trail';

/*
 * Reading trips: the traveller's own list, the list a manager or HR sees in their scope, and one trip
 * with its legs, what each choice is against the entitlement, the trail, the approval, the advance and
 * the settlement.
 */

const str = (v: bigint | null): string | null => (v === null ? null : v.toString());

export interface TripSummary {
  id: string;
  serial: string | null;
  purpose: string;
  status: TripStatus;
  visitKind: string;
  personId: string;
  personName: string;
  startsOn: string | null;
  endsOn: string | null;
  /** "Pune → Jaipur → Pune". */
  route: string;
  estimatePaise: string;
  advanceRequestedPaise: string;
  advancePaidPaise: string | null;
  hasException: boolean;
  /** Who the trip waits for now. */
  nextStep: 'traveller' | 'approver' | 'payer' | 'finance' | null;
  settledOn: string | null;
  /** The actuals and settlement of this trip are open (it travelled, or was cancelled after an advance). */
  settlementOpen: boolean;
}

/** Who a trip waits for, from its facts. */
export function nextStepOf(
  trip: Pick<
    TripRow,
    'status' | 'advanceRequestedPaise' | 'advancePaidPaise' | 'actualsSubmittedOn' | 'settledOn'
  >,
): TripSummary['nextStep'] {
  switch (trip.status) {
    case 'draft':
    case 'sent_back':
      return 'traveller';
    case 'submitted':
      return 'approver';
    case 'approved':
      return trip.advanceRequestedPaise > 0n && trip.advancePaidPaise === null
        ? 'payer'
        : 'traveller';
    case 'advance_paid':
      return 'traveller';
    case 'travelled':
      return trip.actualsSubmittedOn ? 'finance' : 'traveller';
    case 'cancelled':
      if (trip.advancePaidPaise === null || trip.settledOn) return null;
      return trip.actualsSubmittedOn ? 'finance' : 'traveller';
    default:
      return null;
  }
}

export async function summariesOf(s: ScopedSession, rows: TripRow[]): Promise<TripSummary[]> {
  if (rows.length === 0) return [];
  const names = await personLines(
    s,
    rows.map((r) => r.personId),
  );
  const legs = await s.tx
    .select()
    .from(travelLegs)
    .where(
      inArray(
        travelLegs.tripId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(travelLegs.legNo));
  return rows.map((r) => {
    const own = legs.filter((l) => l.tripId === r.id);
    const cities = own.length > 0 ? [own[0]!.fromCity, ...own.map((l) => l.toCity)] : [];
    return {
      id: r.id,
      serial: r.serial,
      purpose: r.purpose,
      status: r.status as TripStatus,
      visitKind: r.visitKind,
      personId: r.personId,
      personName: names.get(r.personId)?.fullName ?? '',
      startsOn: r.startsOn,
      endsOn: r.endsOn,
      route: cities.join(' → '),
      estimatePaise: r.estimatePaise.toString(),
      advanceRequestedPaise: r.advanceRequestedPaise.toString(),
      advancePaidPaise: str(r.advancePaidPaise),
      hasException: r.hasException,
      nextStep: nextStepOf(r),
      settledOn: r.settledOn,
      settlementOpen: settlementOpen(r),
    };
  });
}

/** The caller's own trips, newest first. */
export async function listMyTrips(s: ScopedSession): Promise<TripSummary[]> {
  if (!hasPermission(s.actor, p['travel.trip.create']) || !s.actor.userId)
    throw new AccessDeniedError();
  const rows = await s.tx
    .select()
    .from(travelTrips)
    .where(
      and(eq(travelTrips.orgId, s.actor.orgId), eq(travelTrips.claimantUserId, s.actor.userId)),
    )
    .orderBy(desc(travelTrips.createdAt))
    .limit(200);
  return summariesOf(s, rows);
}

/** Trips in the caller's read scope (their team's, or wider for HR and finance), newest first; drafts stay with their traveller. */
export async function listTrips(
  s: ScopedSession,
  filter: {
    status?: TripStatus[] | undefined;
    personId?: string | undefined;
    limit?: number | undefined;
  } = {},
): Promise<TripSummary[]> {
  const scope = await s.where(tripsResource, p['travel.trip.read']);
  const rows = await s.tx
    .select()
    .from(travelTrips)
    .where(
      and(
        scope,
        filter.status ? inArray(travelTrips.status, filter.status) : undefined,
        filter.personId ? eq(travelTrips.personId, filter.personId) : undefined,
        ne(travelTrips.status, 'draft'),
      ),
    )
    .orderBy(desc(travelTrips.submittedAt), desc(travelTrips.serial))
    .limit(filter.limit ?? 200);
  return summariesOf(s, rows);
}

export interface TrailEvent {
  id: string;
  at: string;
  /** The organisation's date and time of the step (never the browser's, never UTC). */
  on: string;
  time: string;
  action: string;
  actorName: string | null;
  fromStatus: string | null;
  toStatus: string | null;
  note: string | null;
  detail: Record<string, string | number | boolean | null>;
}

export interface ApprovalView {
  id: string;
  status: string;
  steps: { name: string; status: string; approvers: string[] }[];
  /** The caller may decide it now (the screen shows the decision panel). */
  canDecide: boolean;
}

export interface LegView {
  legNo: number;
  fromCity: string;
  toCity: string;
  departOn: string;
  mode: string;
  travelClass: string;
  isReturn: boolean;
  fareEstimatePaise: string;
  hotelPerNightPaise: string;
  cityClass: string;
  entitled: boolean;
  hotelCapPaise: string;
  hotelOverPaise: string;
  nights: number;
  days: number;
  allowanceRatePaise: string;
  allowancePaise: string;
}

export interface TripDetail {
  today: string;
  trip: TripSummary & {
    gradeCode: string | null;
    departmentName: string | null;
    employeeCode: string | null;
    exceptionReason: string | null;
    flags: { code: string; legNo: number | null; overPaise: string | null }[];
    actualStartOn: string | null;
    actualReturnOn: string | null;
    cancelledOn: string | null;
    cancelReason: string | null;
    actualsSubmittedOn: string | null;
    actualsReason: string | null;
    actualsReview: string[];
    advancePaidOn: string | null;
    submittedOn: string | null;
    approvalRequestId: string | null;
  };
  legs: LegView[];
  /** Estimate and advance limit as the entitlement now reads (what the request was made against). */
  estimate: Pick<
    TripPreview,
    'faresPaise' | 'hotelPaise' | 'allowancePaise' | 'estimatePaise' | 'advanceLimitPaise'
  >;
  events: TrailEvent[];
  approval: ApprovalView | null;
  /** The manager's say on actuals that are not what was approved. */
  actualsApproval: ApprovalView | null;
  payments: PaymentView[];
  settlement: SettlementView | null;
  can: {
    edit: boolean;
    cancel: boolean;
    travel: boolean;
    recordAdvance: boolean;
    enterActuals: boolean;
    submitActuals: boolean;
    confirm: boolean;
    payBalance: boolean;
    repay: boolean;
    chooseRecovery: boolean;
    /** What finance may do for the traveller (they have left, or their advance is stale), else null. */
    behalf: {
      why: 'left' | 'stale';
      travel: boolean;
      handIn: boolean;
      cancel: boolean;
      /** Bills the traveller entered and never handed in. */
      billsNotHandedIn: number;
    } | null;
  };
  /** The caller took a step of this trip for its traveller, so someone else confirms the figures. */
  actedForTraveller: boolean;
}

/** The steps of one approval request, or null when there is none or the caller may not read it. */
async function approvalViewOf(
  s: ScopedSession,
  requestId: string | null,
  at: Date,
): Promise<ApprovalView | null> {
  if (!requestId) return null;
  try {
    const detail = await getRequestDetail(s, requestId, at);
    const round = Math.max(...detail.steps.map((x) => x.round), 1);
    return {
      id: detail.request.id,
      status: detail.request.status,
      steps: detail.steps
        .filter((x) => x.round === round && x.status !== 'skipped')
        .map((x) => ({
          name: x.name,
          status: x.status,
          approvers: [
            ...new Set(
              detail.assignments
                .filter((a) => a.requestStepId === x.id)
                .map((a) => a.actedByName ?? a.approverName ?? ''),
            ),
          ].filter(Boolean),
        })),
      canDecide: detail.can.decide,
    };
  } catch {
    return null; // the trip's own trail still shows the steps
  }
}

/** One trip with its legs, trail, approval, payments and settlement, for the traveller and for staff in scope. */
export async function getTrip(
  s: ScopedSession,
  id: string,
  at: Date = clockNow(),
): Promise<TripDetail> {
  let trip: TripRow;
  try {
    trip = await readableTrip(s, id);
  } catch (e) {
    // The traveller can read their own trip even when their scope no longer covers them.
    if (!(e instanceof NotFoundError)) throw e;
    trip = await ownTrip(s, id, false);
  }
  // A draft has not been asked of anyone: it is the traveller's only, whatever a scope covers.
  if (trip.status === 'draft' && trip.claimantUserId !== s.actor.userId) throw new NotFoundError();
  const [summary] = await summariesOf(s, [trip]);
  const legRows = await s.tx
    .select()
    .from(travelLegs)
    .where(eq(travelLegs.tripId, trip.id))
    .orderBy(asc(travelLegs.legNo));
  const today = await orgToday(s, at);
  const c = await computeTrip(
    s,
    trip.personId,
    {
      purpose: trip.purpose,
      visitKind: trip.visitKind,
      legs: legInputsOf(legRows),
      advanceRequestedPaise: trip.advanceRequestedPaise,
    },
    today,
    trip.gradeCode,
  );
  const preview = previewOf(c);
  const legs: LegView[] = legRows.map((l) => {
    const pl = preview.legs.find((x) => x.legNo === l.legNo);
    return {
      legNo: l.legNo,
      fromCity: l.fromCity,
      toCity: l.toCity,
      departOn: l.departOn,
      mode: l.mode,
      travelClass: l.travelClass,
      isReturn: l.isReturn,
      fareEstimatePaise: l.fareEstimatePaise.toString(),
      hotelPerNightPaise: l.hotelPerNightPaise.toString(),
      cityClass: l.cityClass,
      entitled: pl?.entitled ?? true,
      hotelCapPaise: pl?.hotelCapPaise ?? '0',
      hotelOverPaise: pl?.hotelOverPaise ?? '0',
      nights: pl?.nights ?? 0,
      days: pl?.days ?? 0,
      allowanceRatePaise: pl?.allowanceRatePaise ?? '0',
      allowancePaise: pl?.allowancePaise ?? '0',
    };
  });
  const eventRows = await s.tx
    .select()
    .from(travelEvents)
    .where(eq(travelEvents.tripId, trip.id))
    .orderBy(asc(travelEvents.at));
  const lines = await personLines(s, [trip.personId]);
  const departments = await departmentNames(s, [trip.departmentId]);
  const approval = await approvalViewOf(s, trip.approvalRequestId, at);
  const actualsApproval = await approvalViewOf(s, trip.actualsRequestId, at);
  const zone = await orgTimeZone(s);
  const timeFormat = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const paymentRows = await s.tx
    .select()
    .from(travelPayments)
    .where(eq(travelPayments.tripId, trip.id))
    .orderBy(asc(travelPayments.paidOn), asc(travelPayments.createdAt));
  const paymentNames = await userNames(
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
    recordedByName: x.recordedBy ? (paymentNames.get(x.recordedBy) ?? null) : null,
  }));
  const settlement = await settlementView(s, trip);
  const me = s.actor.userId;
  const mine = me !== null && trip.claimantUserId === me;
  const editable = ['draft', 'sent_back'].includes(trip.status);
  const finance = hasPermission(s.actor, p['travel.payment.record']) && me !== null;
  // Money is recorded by someone who is neither the traveller nor any approver of the trip or its claim.
  const payerOk =
    me !== null && finance && refusePayer(me, trip, await tripApprovers(s, trip)) === null;
  const claimStatus = settlement?.claim?.status ?? null;
  const claimEditable = claimStatus === null || ['draft', 'sent_back'].includes(claimStatus);
  const open = settlementOpen(trip);
  const confirmed = settlement?.state === 'confirmed';
  const outstanding = BigInt(settlement?.outstandingPaise ?? '0');
  const canTravel =
    (['approved', 'advance_paid'].includes(trip.status) ||
      // The days may be said again while the actuals are with the traveller.
      (trip.status === 'travelled' && trip.actualsSubmittedOn === null && !confirmed)) &&
    !(trip.advanceRequestedPaise > 0n && trip.advancePaidPaise === null) &&
    // Offered from the day of departure: nobody is back from a trip that has not started.
    (trip.startsOn === null || trip.startsOn <= today);
  const handInOpen =
    open && !confirmed && (trip.actualsSubmittedOn === null || claimStatus === 'sent_back');
  const behalfSteps = {
    travel: canTravel,
    handIn: handInOpen,
    cancel: ['approved', 'advance_paid'].includes(trip.status),
  };
  const why =
    payerOk && !mine && Object.values(behalfSteps).some(Boolean)
      ? await behalfWhy(s, trip, today)
      : null;
  const actedForTraveller = me !== null && (await actedFor(s, trip.id)).has(me);
  return {
    today,
    trip: {
      ...summary!,
      gradeCode: trip.gradeCode,
      departmentName: trip.departmentId ? (departments.get(trip.departmentId) ?? null) : null,
      employeeCode: lines.get(trip.personId)?.employeeCode ?? null,
      exceptionReason: trip.exceptionReason,
      flags: trip.flags.map((f) => ({
        code: f.code,
        legNo: f.legNo ?? null,
        overPaise: f.overPaise ?? null,
      })),
      actualStartOn: trip.actualStartOn,
      actualReturnOn: trip.actualReturnOn,
      cancelledOn: trip.cancelledOn,
      cancelReason: trip.cancelReason,
      actualsSubmittedOn: trip.actualsSubmittedOn,
      actualsReason: trip.actualsReason,
      actualsReview: trip.actualsReview,
      advancePaidOn: trip.advancePaidOn,
      submittedOn: trip.submittedOn,
      approvalRequestId: trip.approvalRequestId,
    },
    legs,
    estimate: {
      faresPaise: preview.faresPaise,
      hotelPaise: preview.hotelPaise,
      allowancePaise: preview.allowancePaise,
      estimatePaise: trip.estimatePaise.toString(),
      advanceLimitPaise: preview.advanceLimitPaise,
    },
    events: eventRows.map((e) => ({
      id: e.id,
      at: e.at.toISOString(),
      on: businessDate(zone, e.at),
      time: timeFormat.format(e.at),
      action: e.action,
      actorName: e.actorName,
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      note: e.note,
      detail: e.detail,
    })),
    approval,
    actualsApproval,
    payments,
    settlement,
    can: {
      edit: mine && editable,
      cancel:
        mine &&
        ['draft', 'sent_back', 'submitted', 'approved', 'advance_paid'].includes(trip.status),
      travel: mine && canTravel,
      recordAdvance:
        payerOk &&
        trip.status === 'approved' &&
        trip.advanceRequestedPaise > 0n &&
        trip.advancePaidPaise === null,
      enterActuals: mine && open && !confirmed && claimEditable,
      submitActuals: mine && handInOpen,
      confirm: payerOk && !actedForTraveller && open && !confirmed && (settlement?.final ?? false),
      payBalance: payerOk && confirmed && outstanding > 0n,
      repay: payerOk && confirmed && outstanding < 0n && settlement?.recoveryRoute !== 'salary',
      chooseRecovery:
        payerOk && confirmed && BigInt(settlement?.balancePaise ?? '0') < 0n && outstanding < 0n,
      behalf: why
        ? {
            why,
            ...behalfSteps,
            billsNotHandedIn:
              claimStatus !== null && ['draft', 'sent_back'].includes(claimStatus)
                ? (settlement?.claim?.billCount ?? 0)
                : 0,
          }
        : null,
    },
    actedForTraveller,
  };
}

export interface TripMatch {
  id: string;
  serial: string | null;
  purpose: string;
  personName: string;
  startsOn: string | null;
  status: TripStatus;
  /** The viewer's own trip (it opens under "My trips"). */
  mine: boolean;
}

/**
 * Global search (UI-07): trips the viewer may open where the trip number, purpose and traveller's
 * name hold every word, newest first: their own (as `listMyTrips`) and, in their read scope,
 * anyone's except drafts (as `listTrips`). No amounts. One statement. `words` are lower case.
 */
export async function findTrips(
  s: ScopedSession,
  words: readonly string[],
  limit: number,
): Promise<TripMatch[]> {
  if (words.length === 0) return [];
  const me = s.actor.userId;
  const own =
    me && hasPermission(s.actor, p['travel.trip.create'])
      ? eq(travelTrips.claimantUserId, me)
      : null;
  const read = hasPermission(s.actor, p['travel.trip.read'])
    ? and(await s.where(tripsResource, p['travel.trip.read']), ne(travelTrips.status, 'draft'))
    : null;
  if (!own && !read) return [];
  const text = sql`lower(concat_ws(' ', ${travelTrips.serial}, ${travelTrips.purpose}, ${people.fullName}))`;
  const rows = await s.tx
    .select({
      id: travelTrips.id,
      serial: travelTrips.serial,
      purpose: travelTrips.purpose,
      personName: people.fullName,
      startsOn: travelTrips.startsOn,
      status: travelTrips.status,
      mine: own ? sql<boolean>`coalesce(${own}, false)` : sql<boolean>`false`,
    })
    .from(travelTrips)
    .innerJoin(people, eq(people.id, travelTrips.personId))
    .where(
      and(
        eq(travelTrips.orgId, s.actor.orgId),
        or(...[own, read].filter((part) => part != null)),
        ...words.map((word) => sql`strpos(${text}, ${word}) > 0`),
      ),
    )
    .orderBy(desc(travelTrips.createdAt), desc(travelTrips.id))
    .limit(limit);
  return rows.map((row) => ({ ...row, status: row.status as TripStatus }));
}

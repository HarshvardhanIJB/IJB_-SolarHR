import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { expenseBills } from './expenses';
import { orgs } from './org';
import { people } from './org-structure';

/*
 * Travel (WP-42). Money is integer paise (bigint). What a grade may choose (mode, class, hotel per
 * night, daily allowance), the share of the estimate an advance may be, and how old an unsettled
 * advance may get are rule-pack data (`travel_policy`), never columns: the columns here are the
 * facts of a trip and what happened to it. A trip's trail and its payments are append-only; the
 * figures of a confirmed settlement never change (migration guards).
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const personRef = () =>
  uuid('person_id')
    .notNull()
    .references(() => people.id);
const paise = (name: string) => bigint(name, { mode: 'bigint' });

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const TRAVEL_TRIP_STATUS_VALUES = [
  'draft',
  'submitted',
  'approved',
  'advance_paid',
  'travelled',
  'settled',
  'sent_back',
  'rejected',
  'cancelled',
] as const;
export const TRAVEL_VISIT_KINDS = ['site', 'client', 'other'] as const;
export const TRAVEL_BILL_KINDS = ['fare', 'stay', 'other'] as const;
export const TRAVEL_PAYMENT_KINDS = ['advance', 'balance', 'repayment', 'payroll'] as const;
export const TRAVEL_PAYMENT_MODES = ['bank_transfer', 'upi', 'cheque', 'cash', 'salary'] as const;
export const TRAVEL_LINE_KINDS = ['bill', 'allowance'] as const;
export const TRAVEL_RECOVERY_ROUTES = ['salary', 'repayment'] as const;

/** One trip: one person, one legal entity, a route of legs, an estimate and maybe an advance. */
export const travelTrips = pgTable(
  'travel_trips',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    /** The traveller's login when the trip was made (the checks compare logins, not people). */
    claimantUserId: uuid('claimant_user_id'),
    legalEntityId: uuid('legal_entity_id').notNull(),
    departmentId: uuid('department_id'),
    gradeCode: text('grade_code'),
    status: text('status').notNull().default('draft'),
    purpose: text('purpose').notNull(),
    visitKind: text('visit_kind').notNull().default('site'),
    /** Gapless per legal entity and financial year; assigned when the trip is submitted. */
    serial: text('serial'),
    startsOn: date('starts_on'),
    endsOn: date('ends_on'),
    /** Fares + hotel nights + daily allowance by the entitlement of the grade, computed from the legs. */
    estimatePaise: paise('estimate_paise')
      .notNull()
      .default(sql`0`),
    advanceRequestedPaise: paise('advance_requested_paise')
      .notNull()
      .default(sql`0`),
    /** The choices above entitlement (data for the screen): `[{ code, legNo?, overPaise? }]`. */
    flags: jsonb('flags')
      .$type<{ code: string; legNo?: number; overPaise?: string }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    hasException: boolean('has_exception').notNull().default(false),
    exceptionReason: text('exception_reason'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    submittedOn: date('submitted_on'),
    approvalRequestId: uuid('approval_request_id'),
    approverId: uuid('approver_id'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    advancePaidPaise: paise('advance_paid_paise'),
    advancePaidOn: date('advance_paid_on'),
    /** The days actually travelled (the traveller says them when back; the allowance follows). */
    actualStartOn: date('actual_start_on'),
    actualReturnOn: date('actual_return_on'),
    cancelledOn: date('cancelled_on'),
    cancelReason: text('cancel_reason'),
    /** The traveller finished entering what was spent (bills submitted, or none to claim). */
    actualsSubmittedOn: date('actuals_submitted_on'),
    /** Why the actuals are not what was approved (other dates, or more than the estimate). */
    actualsReason: text('actuals_reason'),
    /** What sent the actuals back to the approving manager: dates, over_estimate, allowance_only. */
    actualsReview: text('actuals_review')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    actualsRequestId: uuid('actuals_request_id'),
    actualsApprovedOn: date('actuals_approved_on'),
    settledOn: date('settled_on'),
    policyVersionIds: text('policy_version_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('travel_trips_person_idx').on(t.orgId, t.personId, t.status),
    index('travel_trips_status_idx').on(t.orgId, t.status, t.submittedOn),
    uniqueIndex('travel_trips_serial_uq')
      .on(t.orgId, t.legalEntityId, t.serial)
      .where(sql`${t.serial} is not null`),
    check('travel_trips_status_ck', sql`${t.status} in (${list(TRAVEL_TRIP_STATUS_VALUES)})`),
    check('travel_trips_visit_ck', sql`${t.visitKind} in (${list(TRAVEL_VISIT_KINDS)})`),
    check(
      'travel_trips_advance_ck',
      sql`${t.advanceRequestedPaise} >= 0 and ${t.advanceRequestedPaise} <= ${t.estimatePaise}`,
    ),
    check(
      'travel_trips_advance_paid_ck',
      sql`${t.advancePaidPaise} is null or (${t.advancePaidPaise} > 0 and ${t.advancePaidPaise} <= ${t.advanceRequestedPaise})`,
    ),
    check(
      'travel_trips_dates_ck',
      sql`${t.startsOn} is null or ${t.endsOn} is null or ${t.endsOn} >= ${t.startsOn}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** The route: legs in order. The last leg of a submitted route is the way back. */
export const travelLegs = pgTable(
  'travel_legs',
  {
    id: id(),
    orgId: orgRef(),
    tripId: uuid('trip_id')
      .notNull()
      .references(() => travelTrips.id),
    personId: personRef(),
    legalEntityId: uuid('legal_entity_id').notNull(),
    departmentId: uuid('department_id'),
    legNo: integer('leg_no').notNull(),
    fromCity: text('from_city').notNull(),
    toCity: text('to_city').notNull(),
    departOn: date('depart_on').notNull(),
    mode: text('mode').notNull(),
    travelClass: text('travel_class').notNull(),
    isReturn: boolean('is_return').notNull().default(false),
    fareEstimatePaise: paise('fare_estimate_paise')
      .notNull()
      .default(sql`0`),
    /** Estimated hotel cost per night at `toCity` (0 = no hotel). Not used on the way back. */
    hotelPerNightPaise: paise('hotel_per_night_paise')
      .notNull()
      .default(sql`0`),
    /** Class (A, B, C) of `toCity` by the rule pack when the leg was saved: it prices the hotel and the allowance. */
    cityClass: text('city_class').notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('travel_legs_no_uq').on(t.tripId, t.legNo),
    index('travel_legs_trip_idx').on(t.orgId, t.tripId),
    check(
      'travel_legs_amounts_ck',
      sql`${t.fareEstimatePaise} >= 0 and ${t.hotelPerNightPaise} >= 0`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** The trail of a trip: append-only, readable by the traveller at every step. */
export const travelEvents = pgTable(
  'travel_events',
  {
    id: id(),
    orgId: orgRef(),
    tripId: uuid('trip_id')
      .notNull()
      .references(() => travelTrips.id),
    personId: personRef(),
    action: text('action').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    actorUserId: uuid('actor_user_id'),
    actorName: text('actor_name'),
    note: text('note'),
    /** Plain facts for the screen (amounts as digit strings); never personal data. */
    detail: jsonb('detail')
      .$type<Record<string, string | number | boolean | null>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('travel_events_trip_idx').on(t.orgId, t.tripId, t.at), orgIsolation(t.orgId)],
);

/**
 * What the trip's money did: the advance to the person, the balance paid to them, a repayment from
 * them or a recovery through payroll. Append-only; the sum of these against the settlement is zero
 * when the trip is settled.
 */
export const travelPayments = pgTable(
  'travel_payments',
  {
    id: id(),
    orgId: orgRef(),
    tripId: uuid('trip_id')
      .notNull()
      .references(() => travelTrips.id),
    personId: personRef(),
    legalEntityId: uuid('legal_entity_id').notNull(),
    departmentId: uuid('department_id'),
    kind: text('kind').notNull(),
    mode: text('mode').notNull(),
    reference: text('reference').notNull(),
    paidOn: date('paid_on').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    /** Who recorded it; empty only for a recovery a payroll run made. */
    recordedBy: uuid('recorded_by'),
    payrollRunId: uuid('payroll_run_id'),
    /** Its number in the accounts file, fixed when recorded: a later, earlier-dated payment renumbers nothing. */
    voucherNumber: text('voucher_number').notNull(),
    ...timestamps(),
  },
  (t) => [
    // One recovery per trip and payroll run.
    uniqueIndex('travel_payments_run_uq')
      .on(t.tripId, t.payrollRunId)
      .where(sql`${t.kind} = 'payroll'`),
    uniqueIndex('travel_payments_voucher_uq').on(t.tripId, t.voucherNumber),
    // One advance per trip.
    uniqueIndex('travel_payments_advance_uq')
      .on(t.tripId)
      .where(sql`${t.kind} = 'advance'`),
    index('travel_payments_trip_idx').on(t.orgId, t.tripId, t.paidOn),
    check('travel_payments_kind_ck', sql`${t.kind} in (${list(TRAVEL_PAYMENT_KINDS)})`),
    check('travel_payments_mode_ck', sql`${t.mode} in (${list(TRAVEL_PAYMENT_MODES)})`),
    check('travel_payments_amount_ck', sql`${t.amountPaise} > 0`),
    orgIsolation(t.orgId),
  ],
);

/** What kind of cost a bill of the trip's actuals claim is, so it can be checked against the entitlement. */
export const travelBillFacts = pgTable(
  'travel_bill_facts',
  {
    id: id(),
    orgId: orgRef(),
    tripId: uuid('trip_id')
      .notNull()
      .references(() => travelTrips.id),
    billId: uuid('bill_id')
      .notNull()
      .references(() => expenseBills.id),
    personId: personRef(),
    kind: text('kind').notNull(),
    /** A fare: how the person actually travelled. */
    mode: text('mode'),
    travelClass: text('travel_class'),
    /** A stay: where, and from which night to which morning. The nights come from these dates. */
    city: text('city'),
    stayFrom: date('stay_from'),
    stayTo: date('stay_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('travel_bill_facts_bill_uq').on(t.billId),
    index('travel_bill_facts_trip_idx').on(t.orgId, t.tripId),
    check('travel_bill_facts_kind_ck', sql`${t.kind} in (${list(TRAVEL_BILL_KINDS)})`),
    check(
      'travel_bill_facts_shape_ck',
      sql`(${t.kind} = 'fare' and ${t.mode} is not null and ${t.travelClass} is not null)
        or (${t.kind} = 'stay' and ${t.city} is not null and ${t.stayFrom} is not null and ${t.stayTo} > ${t.stayFrom})
        or ${t.kind} = 'other'`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** The settlement of a trip, fixed when it is confirmed: actuals against the advance. One per trip. */
export const travelSettlements = pgTable(
  'travel_settlements',
  {
    id: id(),
    orgId: orgRef(),
    tripId: uuid('trip_id')
      .notNull()
      .references(() => travelTrips.id),
    personId: personRef(),
    legalEntityId: uuid('legal_entity_id').notNull(),
    departmentId: uuid('department_id'),
    /** Approved bills, each at no more than the entitlement allows. */
    billsPaise: paise('bills_paise').notNull(),
    /** Daily allowance, from the dates. */
    allowancePaise: paise('allowance_paise').notNull(),
    actualsPaise: paise('actuals_paise').notNull(),
    advancePaise: paise('advance_paise').notNull(),
    /** Actuals − advance: positive is paid to the person, negative is recovered from them. */
    balancePaise: paise('balance_paise').notNull(),
    /** For a balance owed by the person: how it is recovered. */
    recoveryRoute: text('recovery_route'),
    /**
     * Of what the traveller still owes, the part a paid payroll run could not take and carries to its
     * next run by itself: travel does not offer it again, so nothing is recovered twice.
     */
    payrollCarriedPaise: paise('payroll_carried_paise')
      .notNull()
      .default(sql`0`),
    claimId: uuid('claim_id'),
    confirmedBy: uuid('confirmed_by').notNull(),
    confirmedOn: date('confirmed_on').notNull(),
    policyVersionIds: text('policy_version_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    ...timestamps(),
  },
  (t) => [
    unique('travel_settlements_trip_uq').on(t.tripId),
    check(
      'travel_settlements_sum_ck',
      sql`${t.actualsPaise} = ${t.billsPaise} + ${t.allowancePaise} and ${t.balancePaise} = ${t.actualsPaise} - ${t.advancePaise}`,
    ),
    check('travel_settlements_carried_ck', sql`${t.payrollCarriedPaise} >= 0`),
    check(
      'travel_settlements_route_ck',
      sql`${t.recoveryRoute} is null or ${t.recoveryRoute} in (${list(TRAVEL_RECOVERY_ROUTES)})`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** One line of a confirmed settlement: a bill at what the entitlement allows, or a day-rate allowance. Append-only. */
export const travelSettlementLines = pgTable(
  'travel_settlement_lines',
  {
    id: id(),
    orgId: orgRef(),
    tripId: uuid('trip_id')
      .notNull()
      .references(() => travelTrips.id),
    settlementId: uuid('settlement_id')
      .notNull()
      .references(() => travelSettlements.id),
    lineNo: integer('line_no').notNull(),
    kind: text('kind').notNull(),
    billId: uuid('bill_id'),
    /** The result of the check: within, capped, not_entitled, covered, unchecked (a bill) or allowance. */
    result: text('result').notNull(),
    claimedPaise: paise('claimed_paise')
      .notNull()
      .default(sql`0`),
    acceptedPaise: paise('accepted_paise')
      .notNull()
      .default(sql`0`),
    /** The most the entitlement lets this line count for (the whole line when there is no cap). */
    limitPaise: paise('limit_paise'),
    payablePaise: paise('payable_paise').notNull(),
    detail: jsonb('detail')
      .$type<Record<string, string | number | boolean | null>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    ...timestamps(),
  },
  (t) => [
    unique('travel_settlement_lines_no_uq').on(t.settlementId, t.lineNo),
    check('travel_settlement_lines_kind_ck', sql`${t.kind} in (${list(TRAVEL_LINE_KINDS)})`),
    check('travel_settlement_lines_amount_ck', sql`${t.payablePaise} >= 0`),
    orgIsolation(t.orgId),
  ],
);

/**
 * Which payroll run holds a trip's recovery to be deducted from salary (re-written on every compute of
 * that run). `done` once that run was paid and what it took was counted.
 */
export const travelPayrollLinks = pgTable(
  'travel_payroll_links',
  {
    id: id(),
    orgId: orgRef(),
    tripId: uuid('trip_id')
      .notNull()
      .references(() => travelTrips.id),
    runId: uuid('run_id').notNull(),
    personId: personRef(),
    /** What the run deducts (the amount still owed when the run computed). */
    amountPaise: paise('amount_paise').notNull(),
    done: boolean('done').notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    unique('travel_payroll_links_run_uq').on(t.tripId, t.runId),
    // One run at a time holds a trip's recovery, even when two runs compute at once.
    uniqueIndex('travel_payroll_links_open_uq')
      .on(t.tripId)
      .where(sql`not ${t.done}`),
    index('travel_payroll_links_run_idx').on(t.orgId, t.runId),
    check('travel_payroll_links_amount_ck', sql`${t.amountPaise} > 0`),
    orgIsolation(t.orgId),
  ],
);

/*
 * Plain constants safe to import from browser code (no database, no server modules).
 */
export const POLICY_PACK = 'travel_policy';
export const COUNTRY = 'IN';
/** Lookup dimensions of the policy pack. */
export const GRADE_DIMENSION = 'grade';
export const MODE_DIMENSION = 'mode';
export const CLASS_DIMENSION = 'class';
export const CITY_CLASS_DIMENSION = 'city_class';
export const CITY_DIMENSION = 'city';

/** The approval entity of a trip request. */
export const TRIP_ENTITY = 'travel.trip';

/** The approval of actuals that are not what was approved: other dates, more than the estimate, or no bill at all. */
export const ACTUALS_ENTITY = 'travel.actuals';
export const ACTUALS_TRIGGERS = ['dates', 'over_estimate', 'allowance_only'] as const;
export type ActualsTrigger = (typeof ACTUALS_TRIGGERS)[number];

export const AUDIT = {
  trip: 'travel.trip',
  leg: 'travel.leg',
  payment: 'travel.payment',
  settlement: 'travel.settlement',
  facts: 'travel.bill_facts',
} as const;

export const SEQUENCE_KIND = 'travel_trip';

export const TRIP_STATUSES = [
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
export type TripStatus = (typeof TRIP_STATUSES)[number];

export const VISIT_KINDS = ['site', 'client', 'other'] as const;
export type VisitKind = (typeof VISIT_KINDS)[number];

/** How people travel and the classes of each mode. What a grade may choose is policy (the pack); this is only the vocabulary. */
export const MODES = ['air', 'train', 'bus', 'taxi', 'own_vehicle'] as const;
export type TravelMode = (typeof MODES)[number];
export const TRAVEL_MODES: Record<TravelMode, readonly string[]> = {
  air: ['economy', 'premium_economy', 'business'],
  train: ['sleeper', 'ac_3', 'ac_2', 'ac_1'],
  bus: ['seater', 'ac_sleeper'],
  taxi: ['hatchback', 'sedan'],
  own_vehicle: ['two_wheeler', 'car'],
};

/** City classes of the pack: A (metros), B, C (everything else by default). */
export const CITY_CLASSES = ['A', 'B', 'C'] as const;
export type CityClass = (typeof CITY_CLASSES)[number];

export const BILL_KINDS = ['fare', 'stay', 'other'] as const;
export type BillKind = (typeof BILL_KINDS)[number];

export const PAYMENT_KINDS = ['advance', 'balance', 'repayment', 'payroll'] as const;
export type PaymentKind = (typeof PAYMENT_KINDS)[number];
export const PAYMENT_MODES = ['bank_transfer', 'upi', 'cheque', 'cash'] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];

export const RECOVERY_ROUTES = ['salary', 'repayment'] as const;
export type RecoveryRoute = (typeof RECOVERY_ROUTES)[number];

/** Choices above the entitlement, as the screens and the trail name them. */
export const FLAG_CODES = ['mode_class', 'hotel_cap', 'stale_advance'] as const;
export type FlagCode = (typeof FLAG_CODES)[number];

/** How a settled line was counted. */
export const LINE_RESULTS = [
  'within',
  'covered',
  'capped',
  'not_entitled',
  'facts_missing',
  'unchecked',
  'allowance',
] as const;
export type LineResult = (typeof LINE_RESULTS)[number];

export const MAX_LEGS = 12;
export const PURPOSE_MAX = 200;
export const REASON_MIN = 10;
export const REASON_MAX = 400;
/** The longest stay or journey the days of one bill or one trip may span: a guard against typing errors. */
export const MAX_DAYS = 366;

/** Ledger mapping keys (in the expense ledger mapping) a trip posts to beside the expense categories. */
export const ADVANCE_LEDGER_KEY = 'STAFF_ADVANCE';
export const ALLOWANCE_LEDGER_KEY = 'DAILY_ALLOWANCE';

/** The payroll input source's key (part of every line code in a run). */
export const PAYROLL_SOURCE_KEY = 'travel';
export const PAYROLL_SOURCE_LABEL = 'Travel advance recovery';
/** The recovery type the payroll policy ranks (see `recovery_priority` of the payroll policy). */
export const PAYROLL_RECOVERY_TYPE = 'advance';

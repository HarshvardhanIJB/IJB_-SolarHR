/*
 * Plain constants safe to import from browser code (no database, no server modules).
 */
export const POLICY_PACK = 'leave_policy';
export const COUNTRY = 'IN';
/** Lookup dimensions of every field of the policy pack: grade code, then leave type code. */
export const GRADE_DIMENSION = 'grade';
export const TYPE_DIMENSION = 'leave_type';

/** Approval entity types. */
export const REQUEST_ENTITY = 'leave.request';
export const CANCELLATION_ENTITY = 'leave.cancellation';
export const ADJUSTMENT_ENTITY = 'leave.adjustment';
export const CALENDAR_ENTITY = 'leave.holiday_calendar';
/** A request of a type that needs two approvals. */
export const TWO_STEP_ENTITY = 'leave.request_two_step';
/** A request HR files although a rule refuses it; a second person approves. */
/** A posting away from base: it earns rotation leave, so a second person approves it. */
export const POSTING_ENTITY = 'leave.posting';
export const OVERRIDE_ENTITY = 'leave.override';
/** Not decided yet: a request sent back keeps its days held until it is withdrawn. */
export const WAITING_STATUSES = ['pending', 'sent_back'] as const;
/** The same for leave that takes two approvals as it is. */
export const OVERRIDE_TWO_STEP_ENTITY = 'leave.override_two_step';
export const YEAR_END_ENTITY = 'leave.year_end';
export const ENCASHMENT_ENTITY = 'leave.encashment';
export const TYPE_CHANGE_ENTITY = 'leave.type_change';
export const YEAR_START_ENTITY = 'leave.year_start';

/** Audit entity types. */
export const AUDIT = {
  type: 'leave.type',
  calendar: 'leave.holiday_calendar',
  holiday: 'leave.holiday',
  ledger: 'leave.ledger',
  request: 'leave.request',
  cancellation: 'leave.cancellation',
  adjustment: 'leave.adjustment',
  lossOfPay: 'leave.loss_of_pay',
  document: 'leave.document',
  settings: 'leave.settings',
  yearEnd: 'leave.year_end',
  encashment: 'leave.encashment',
  absence: 'leave.absence',
} as const;

export const ENCASHMENT_PURPOSE = 'leave_encashments.amount';
export const MATERNITY_PACK = 'leave_maternity';
export const MATERNITY_CASES = ['birth', 'reduced', 'miscarriage'] as const;
export type MaternityCase = (typeof MATERNITY_CASES)[number];
/** Refusals HR may set aside with a reason and a second approver. */
export const OVERRIDABLE_PROBLEMS = [
  'notEligible',
  'halfDaysNotAllowed',
  'tooLate',
  'tooLong',
  'insufficient',
  'shortNotice',
  'tellMissing',
  'toldLate',
  'joinedType',
  'stretchTooLong',
  'exhaustFirst',
  'notConfirmed',
  'eventDateMissing',
  'beforeEvent',
  'tooLongAfterEvent',
  'relationMissing',
  'occasionsUsed',
  'overOccasion',
] as const;

export const REQUEST_OWNER_TYPE = 'leave.request';
export const SUPPORTING_DOCUMENT_TYPE = 'leave_supporting_document';
export const FITNESS_DOCUMENT_TYPE = 'leave_fitness_certificate';

export const LEAVE_CATEGORIES = [
  'earned',
  'casual',
  'sick',
  'comp_off',
  'unpaid',
  'maternity',
  'paternity',
  'bereavement',
  'optional_holiday',
  'rotation',
  'custom',
] as const;
export type LeaveCategory = (typeof LEAVE_CATEGORIES)[number];

export const HOLIDAY_SCOPES = ['all', 'legal_entity', 'state', 'location'] as const;
export type HolidayScope = (typeof HOLIDAY_SCOPES)[number];
export const HOLIDAY_KINDS = ['fixed', 'optional'] as const;
export type HolidayKind = (typeof HOLIDAY_KINDS)[number];

export const LEAVE_REQUEST_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'sent_back',
  'cancelled',
] as const;
export type LeaveRequestStatus = (typeof LEAVE_REQUEST_STATUSES)[number];

/** Longest range the calendars and exports read in one call (days). */
export const MAX_RANGE_DAYS = 400;

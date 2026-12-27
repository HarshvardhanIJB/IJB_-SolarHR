import { sql } from 'drizzle-orm';
import {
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
import { locations, orgs } from './org';
import { people } from './org-structure';

/*
 * Leave and holidays (WP-22). Days are stored as thousandths of a day (`milli_days`, 1 day = 1000)
 * so half days and fractional accruals never touch floating point. The balance ledger, the
 * loss-of-pay register and every decided request are append-only or move through legal statuses
 * only (migration guards). Entitlements, accrual rates, caps and limits are rule-pack data
 * (`leave_policy`), never columns; the columns here are the properties of a leave type and the
 * facts of a request.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const personRef = () =>
  uuid('person_id')
    .notNull()
    .references(() => people.id);

export const LEAVE_CATEGORY_VALUES = [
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
export const LEAVE_PORTION_VALUES = ['full', 'first_half', 'second_half'] as const;
export const LEAVE_REQUEST_STATUS_VALUES = [
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'sent_back',
  'cancelled',
] as const;
export const DECISION_STATUS_VALUES = [
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'sent_back',
] as const;

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

/** A leave type (identity). Its properties live in effective-dated versions. */
export const leaveTypes = pgTable(
  'leave_types',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    category: text('category').notNull(),
    active: boolean('active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(100),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('leave_types_org_code_uq').on(t.orgId, t.code),
    check('leave_types_category_ck', sql`${t.category} in (${list(LEAVE_CATEGORY_VALUES)})`),
    orgIsolation(t.orgId),
  ],
);

/** What a leave type is, from a date: paid or not, half days, documents, who may take it, whether it accrues. */
export const leaveTypeVersions = pgTable(
  'leave_type_versions',
  {
    id: id(),
    orgId: orgRef(),
    leaveTypeId: uuid('leave_type_id')
      .notNull()
      .references(() => leaveTypes.id),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    paid: boolean('paid').notNull(),
    halfDaysAllowed: boolean('half_days_allowed').notNull(),
    /** A supporting document is needed once a request is longer than this many days; null = never. */
    documentAfterDays: integer('document_after_days'),
    accrues: boolean('accrues').notNull(),
    /** Null = anyone; otherwise `female` / `male`, compared with the person's recorded gender. */
    eligibleGender: text('eligible_gender'),
    /** Empty = every employment type. */
    eligibleEmploymentTypes: text('eligible_employment_types')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** The company's rules for the type beyond the policy pack (`TypeRules`); empty = none. */
    rules: jsonb('rules').$type<Record<string, unknown>>().notNull().default({}),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('leave_type_versions_type_idx').on(t.orgId, t.leaveTypeId, t.effectiveFrom),
    check(
      'leave_type_versions_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    check(
      'leave_type_versions_doc_ck',
      sql`${t.documentAfterDays} is null or ${t.documentAfterDays} >= 0`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const HOLIDAY_SCOPE_VALUES = ['all', 'legal_entity', 'state', 'location'] as const;
export const CALENDAR_STATUS_VALUES = [
  'draft',
  'pending',
  'published',
  'superseded',
  'rejected',
  'withdrawn',
] as const;

/** A holiday calendar for a year, applying to everyone, a legal entity, a state or a location. */
export const leaveHolidayCalendars = pgTable(
  'leave_holiday_calendars',
  {
    id: id(),
    orgId: orgRef(),
    year: integer('year').notNull(),
    name: text('name').notNull(),
    scopeType: text('scope_type').notNull(),
    /** Legal entity id, location id or state code; null for `all`. */
    scopeRef: text('scope_ref'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('leave_holiday_calendars_scope_uq').on(
      t.orgId,
      t.year,
      t.scopeType,
      sql`coalesce(${t.scopeRef}, '')`,
    ),
    check(
      'leave_holiday_calendars_scope_ck',
      sql`${t.scopeType} in (${list(HOLIDAY_SCOPE_VALUES)})`,
    ),
    check(
      'leave_holiday_calendars_ref_ck',
      sql`(${t.scopeType} = 'all' and ${t.scopeRef} is null) or (${t.scopeType} <> 'all' and ${t.scopeRef} is not null)`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** One version of a calendar's holidays. Content freezes once submitted; publishing goes through approval. */
export const leaveHolidayCalendarVersions = pgTable(
  'leave_holiday_calendar_versions',
  {
    id: id(),
    orgId: orgRef(),
    calendarId: uuid('calendar_id')
      .notNull()
      .references(() => leaveHolidayCalendars.id),
    versionNo: integer('version_no').notNull(),
    status: text('status').notNull().default('draft'),
    note: text('note'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('leave_holiday_calendar_versions_no_uq').on(t.calendarId, t.versionNo),
    uniqueIndex('leave_holiday_calendar_versions_published_uq')
      .on(t.calendarId)
      .where(sql`${t.status} = 'published'`),
    uniqueIndex('leave_holiday_calendar_versions_open_uq')
      .on(t.calendarId)
      .where(sql`${t.status} in ('draft', 'pending')`),
    check(
      'leave_holiday_calendar_versions_status_ck',
      sql`${t.status} in (${list(CALENDAR_STATUS_VALUES)})`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const HOLIDAY_KIND_VALUES = ['fixed', 'optional'] as const;

export const leaveHolidays = pgTable(
  'leave_holidays',
  {
    id: id(),
    orgId: orgRef(),
    versionId: uuid('version_id')
      .notNull()
      .references(() => leaveHolidayCalendarVersions.id),
    date: date('date').notNull(),
    label: text('label').notNull(),
    kind: text('kind').notNull().default('fixed'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('leave_holidays_version_date_uq').on(t.versionId, t.date),
    index('leave_holidays_date_idx').on(t.orgId, t.date),
    check('leave_holidays_kind_ck', sql`${t.kind} in (${list(HOLIDAY_KIND_VALUES)})`),
    orgIsolation(t.orgId),
  ],
);

export const LEDGER_KIND_VALUES = ['credit', 'debit', 'adjustment', 'expiry', 'opening'] as const;
export const LEDGER_SOURCE_VALUES = [
  'accrual',
  'comp_off',
  'request',
  'request_release',
  'adjustment',
  'expiry',
  'opening',
  'year_end',
  'encashment',
  'rotation',
] as const;

/**
 * The balance ledger: append-only. A balance is the sum of `milli_days`. A credit is positive; a
 * debit or an expiry is negative; an adjustment is either. Each entry carries the explanation and
 * the rule version ids that produced it.
 */
export const leaveLedgerEntries = pgTable(
  'leave_ledger_entries',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    leaveTypeId: uuid('leave_type_id')
      .notNull()
      .references(() => leaveTypes.id),
    kind: text('kind').notNull(),
    milliDays: integer('milli_days').notNull(),
    /** The date the entry counts from (the balance on a date is the sum up to it). */
    effectiveOn: date('effective_on').notNull(),
    /** Credits that lapse (compensatory days off). */
    expiresOn: date('expires_on'),
    sourceType: text('source_type').notNull(),
    sourceId: uuid('source_id'),
    idempotencyKey: text('idempotency_key').notNull(),
    explanation: jsonb('explanation')
      .$type<
        {
          code: string;
          params: Record<string, string | number | boolean | null>;
          versionIds: string[];
        }[]
      >()
      .notNull()
      .default(sql`'[]'::jsonb`),
    versionIds: text('version_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('leave_ledger_entries_key_uq').on(t.orgId, t.idempotencyKey),
    index('leave_ledger_entries_person_idx').on(t.orgId, t.personId, t.leaveTypeId, t.effectiveOn),
    index('leave_ledger_entries_expiry_idx')
      .on(t.orgId, t.expiresOn)
      .where(sql`${t.expiresOn} is not null`),
    check('leave_ledger_entries_kind_ck', sql`${t.kind} in (${list(LEDGER_KIND_VALUES)})`),
    check(
      'leave_ledger_entries_source_ck',
      sql`${t.sourceType} in (${list(LEDGER_SOURCE_VALUES)})`,
    ),
    check(
      'leave_ledger_entries_sign_ck',
      sql`(${t.kind} = 'credit' and ${t.milliDays} > 0)
        or (${t.kind} in ('debit', 'expiry') and ${t.milliDays} < 0)
        or (${t.kind} in ('adjustment', 'opening') and ${t.milliDays} <> 0)`,
    ),
    orgIsolation(t.orgId),
  ],
);

export interface LeaveRequestDetails {
  eventDate?: string;
  relation?: string;
  /** Maternity: which statutory case. */
  caseCode?: string;
  /** Days allowed for the medical certificate, and for the fitness certificate on return. */
  medicalWithinDays?: number;
  fitnessWithinDays?: number;
  /** The first working day after the leave, as it stood when asked. */
  backOn?: string;
  /** The organisation's date the request was made. */
  askedOn?: string;
  /** Emergency leave: when the manager was told, and a note of how. */
  toldAt?: string;
  toldNote?: string;
  override?: {
    reason: string;
    problems: { code: string; params: Record<string, number | string> }[];
  };
}

/** A request for leave. Decided through the approval engine by the reporting manager. */
export const leaveRequests = pgTable(
  'leave_requests',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    leaveTypeId: uuid('leave_type_id')
      .notNull()
      .references(() => leaveTypes.id),
    leaveTypeVersionId: uuid('leave_type_version_id')
      .notNull()
      .references(() => leaveTypeVersions.id),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    startPortion: text('start_portion').notNull().default('full'),
    endPortion: text('end_portion').notNull().default('full'),
    /** Days counted (after skipping weekly offs and holidays), in thousandths of a day. */
    milliDays: integer('milli_days').notNull(),
    /** Per calendar day: what was counted and what was skipped, as shown to the employee. */
    breakdown: jsonb('breakdown')
      .$type<
        {
          date: string;
          portion: string;
          milliDays: number;
          skipped: string | null;
          label: string | null;
          sandwiched?: string;
          bridge?: string;
        }[]
      >()
      .notNull()
      .default(sql`'[]'::jsonb`),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('pending'),
    /** Set when started leave was cut short: days after this date are released. */
    effectiveTo: date('effective_to'),
    /** What the rules of the type asked for, and an override with the rules it sets aside. */
    details: jsonb('details').$type<LeaveRequestDetails>().notNull().default({}),
    /** The request this one extends (a linked new request). */
    extendsRequestId: uuid('extends_request_id'),
    documentRequired: boolean('document_required').notNull().default(false),
    policyVersionIds: text('policy_version_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('leave_requests_person_idx').on(t.orgId, t.personId, t.fromDate),
    index('leave_requests_status_idx').on(t.orgId, t.status, t.fromDate),
    index('leave_requests_range_idx').on(t.orgId, t.fromDate, t.toDate),
    check('leave_requests_status_ck', sql`${t.status} in (${list(LEAVE_REQUEST_STATUS_VALUES)})`),
    check('leave_requests_dates_ck', sql`${t.toDate} >= ${t.fromDate}`),
    check('leave_requests_start_ck', sql`${t.startPortion} in (${list(LEAVE_PORTION_VALUES)})`),
    check('leave_requests_end_ck', sql`${t.endPortion} in (${list(LEAVE_PORTION_VALUES)})`),
    check('leave_requests_days_ck', sql`${t.milliDays} >= 0`),
    orgIsolation(t.orgId),
  ],
);

/** A request to end started leave early (before it has started the employee cancels it directly). */
export const leaveCancellations = pgTable(
  'leave_cancellations',
  {
    id: id(),
    orgId: orgRef(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => leaveRequests.id),
    personId: personRef(),
    /** Leave from this date on is released; earlier days stay taken. */
    cancelFrom: date('cancel_from').notNull(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('pending'),
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('leave_cancellations_request_idx').on(t.orgId, t.requestId),
    uniqueIndex('leave_cancellations_open_uq')
      .on(t.requestId)
      .where(sql`${t.status} = 'pending'`),
    check('leave_cancellations_status_ck', sql`${t.status} in (${list(DECISION_STATUS_VALUES)})`),
    orgIsolation(t.orgId),
  ],
);

/** A manual change to a balance. Decided through the approval engine; the maker cannot approve. */
export const leaveAdjustments = pgTable(
  'leave_adjustments',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    leaveTypeId: uuid('leave_type_id')
      .notNull()
      .references(() => leaveTypes.id),
    milliDays: integer('milli_days').notNull(),
    reason: text('reason').notNull(),
    /** First day of the leave year corrected, where the year end counts it; null on older rows. */
    leaveYearFrom: date('leave_year_from'),
    status: text('status').notNull().default('pending'),
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('leave_adjustments_person_idx').on(t.orgId, t.personId),
    check('leave_adjustments_status_ck', sql`${t.status} in (${list(DECISION_STATUS_VALUES)})`),
    check('leave_adjustments_days_ck', sql`${t.milliDays} <> 0`),
    orgIsolation(t.orgId),
  ],
);

export const YEAR_END_STATUS_VALUES = [
  'draft',
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'sent_back',
] as const;
export const ENCASHMENT_SOURCE_VALUES = ['request', 'year_end'] as const;
export const ENCASHMENT_STATUS_VALUES = [
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'sent_back',
  'paid',
] as const;

export const LOP_KIND_VALUES = ['entry', 'reversal'] as const;
export const LOP_SOURCE_VALUES = ['unpaid_leave', 'absence', 'penalty'] as const;

/**
 * The loss-of-pay register: append-only. An entry is a day (or half day) of unpaid time on its
 * work date; a reversal points at the entry it undoes and counts on the date of the correction,
 * which is in an open period even when the original day is long closed.
 */
export const leaveLossOfPay = pgTable(
  'leave_loss_of_pay',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    kind: text('kind').notNull(),
    source: text('source').notNull(),
    workDate: date('work_date').notNull(),
    milliDays: integer('milli_days').notNull(),
    /** The date the entry counts in: the work date for an entry, the correction date for a reversal. */
    effectiveOn: date('effective_on').notNull(),
    requestId: uuid('request_id').references(() => leaveRequests.id),
    reversesId: uuid('reverses_id'),
    reason: text('reason'),
    /** The caller's own reference of a penalty, so a repeat adds nothing. */
    ref: text('ref'),
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('leave_loss_of_pay_person_idx').on(t.orgId, t.personId, t.workDate),
    index('leave_loss_of_pay_effective_idx').on(t.orgId, t.effectiveOn),
    uniqueIndex('leave_loss_of_pay_reversal_uq')
      .on(t.reversesId)
      .where(sql`${t.reversesId} is not null`),
    uniqueIndex('leave_loss_of_pay_ref_uq')
      .on(t.orgId, t.ref)
      .where(sql`${t.ref} is not null and ${t.kind} = 'entry'`),
    // One entry for a day of a request; a later top-up of that day carries a `ref` of its own.
    uniqueIndex('leave_loss_of_pay_request_day_uq')
      .on(t.requestId, t.workDate)
      .where(sql`${t.kind} = 'entry' and ${t.requestId} is not null and ${t.ref} is null`),
    check('leave_loss_of_pay_kind_ck', sql`${t.kind} in (${list(LOP_KIND_VALUES)})`),
    check('leave_loss_of_pay_source_ck', sql`${t.source} in (${list(LOP_SOURCE_VALUES)})`),
    check('leave_loss_of_pay_days_ck', sql`${t.milliDays} > 0 and ${t.milliDays} <= 1000`),
    check(
      'leave_loss_of_pay_reversal_ck',
      sql`(${t.kind} = 'reversal' and ${t.reversesId} is not null) or (${t.kind} = 'entry' and ${t.reversesId} is null)`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Which expiring credits the employee has already been told about (one notice per credit). */
export const leaveCreditNotices = pgTable(
  'leave_credit_notices',
  {
    id: id(),
    orgId: orgRef(),
    creditEntryId: uuid('credit_entry_id')
      .notNull()
      .references(() => leaveLedgerEntries.id),
    personId: personRef(),
    noticeOn: date('notice_on').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('leave_credit_notices_credit_uq').on(t.creditEntryId), orgIsolation(t.orgId)],
);

/** The company's leave settings (one row per organisation); changes are audited. */
export const leaveSettings = pgTable(
  'leave_settings',
  {
    id: id(),
    orgId: orgRef(),
    /** Tell HR after this many working days absent without leave; null = never. */
    absenceAlertDays: integer('absence_alert_days'),
    /** A posting that began more than this many days ago needs a reason; null = none are allowed. */
    postingBackdateDays: integer('posting_backdate_days'),
    /** Comp off should be credited within this many days of the day worked; null = no due date. */
    compOffCreditDays: integer('comp_off_credit_days'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [unique('leave_settings_org_uq').on(t.orgId), orgIsolation(t.orgId)],
);

/** When the leave year starts, from a date: a change needs a second person. */
export const leaveYearStarts = pgTable(
  'leave_year_starts',
  {
    id: id(),
    orgId: orgRef(),
    effectiveFrom: date('effective_from').notNull(),
    startMonth: integer('start_month').notNull(),
    status: text('status').notNull().default('pending'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('leave_year_starts_uq')
      .on(t.orgId, t.effectiveFrom)
      .where(sql`${t.status} in ('pending', 'approved')`),
    check('leave_year_starts_month_ck', sql`${t.startMonth} between 1 and 12`),
    check('leave_year_starts_status_ck', sql`${t.status} in (${list(DECISION_STATUS_VALUES)})`),
    orgIsolation(t.orgId),
  ],
);

/** A change to a leave type's rules that move balances or money, waiting for a second person. */
export const leaveTypeChanges = pgTable(
  'leave_type_changes',
  {
    id: id(),
    orgId: orgRef(),
    /** Null for a new type. */
    leaveTypeId: uuid('leave_type_id').references(() => leaveTypes.id),
    typeCode: text('type_code').notNull(),
    /** What `saveLeaveType` will be given. */
    change: jsonb('change').$type<Record<string, unknown>>().notNull(),
    status: text('status').notNull().default('pending'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('leave_type_changes_open_uq')
      .on(t.orgId, t.typeCode)
      .where(sql`${t.status} = 'pending'`),
    check('leave_type_changes_status_ck', sql`${t.status} in (${list(DECISION_STATUS_VALUES)})`),
    orgIsolation(t.orgId),
  ],
);

/**
 * A posting away from base, as HR records it: who, which site, which base, from and to. Site rotation
 * leave reads this record and nothing else. Base location belongs with people or the organisation and
 * is kept here only until it lives there.
 */
export const leaveRotationPostings = pgTable(
  'leave_rotation_postings',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    siteLocationId: uuid('site_location_id')
      .notNull()
      .references(() => locations.id),
    baseLocationId: uuid('base_location_id')
      .notNull()
      .references(() => locations.id),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date'),
    /** A posting earns leave, so it counts only once a second person approves it. */
    status: text('status').notNull().default('pending'),
    /** Why a posting is recorded so long after it began. */
    reason: text('reason'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('leave_rotation_postings_person_idx').on(t.orgId, t.personId, t.fromDate),
    check(
      'leave_rotation_postings_dates_ck',
      sql`${t.toDate} is null or ${t.toDate} >= ${t.fromDate}`,
    ),
    check('leave_rotation_postings_places_ck', sql`${t.siteLocationId} <> ${t.baseLocationId}`),
    check(
      'leave_rotation_postings_status_ck',
      sql`${t.status} in ('pending', 'approved', 'rejected', 'withdrawn', 'sent_back')`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** The proposal to close a leave year: nothing moves until a second person approves it. */
export const leaveYearEndRuns = pgTable(
  'leave_year_end_runs',
  {
    id: id(),
    orgId: orgRef(),
    yearFrom: date('year_from').notNull(),
    yearTo: date('year_to').notNull(),
    status: text('status').notNull().default('draft'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('leave_year_end_runs_open_uq')
      .on(t.orgId, t.yearFrom)
      .where(sql`${t.status} in ('draft', 'pending')`),
    check('leave_year_end_runs_status_ck', sql`${t.status} in (${list(YEAR_END_STATUS_VALUES)})`),
    orgIsolation(t.orgId),
  ],
);

export const leaveYearEndLines = pgTable(
  'leave_year_end_lines',
  {
    id: id(),
    orgId: orgRef(),
    runId: uuid('run_id')
      .notNull()
      .references(() => leaveYearEndRuns.id),
    personId: personRef(),
    leaveTypeId: uuid('leave_type_id')
      .notNull()
      .references(() => leaveTypes.id),
    closingMilli: integer('closing_milli').notNull(),
    carryMilli: integer('carry_milli').notNull(),
    lapseMilli: integer('lapse_milli').notNull(),
    encashMilli: integer('encash_milli').notNull(),
    /** Set when the approval moved the balance; a line that changed meanwhile stays unposted. */
    posted: boolean('posted').notNull().default(false),
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('leave_year_end_lines_uq').on(t.runId, t.personId, t.leaveTypeId),
    index('leave_year_end_lines_person_idx').on(t.orgId, t.personId, t.leaveTypeId),
    orgIsolation(t.orgId),
  ],
);

/** Days of leave paid instead of taken; the amount is encrypted and paid through payroll. */
export const leaveEncashments = pgTable(
  'leave_encashments',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    leaveTypeId: uuid('leave_type_id')
      .notNull()
      .references(() => leaveTypes.id),
    milliDays: integer('milli_days').notNull(),
    /** Encrypted paise; null until it can be valued. */
    amountEnc: text('amount_enc'),
    /** The payroll catalogue entry the pay line uses: its wage and tax treatment is data there. */
    componentKey: text('component_key').notNull(),
    ruleVersionIds: text('rule_version_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    source: text('source').notNull(),
    yearFrom: date('year_from').notNull(),
    status: text('status').notNull().default('pending'),
    /** The pay run that took it, when the days left the balance, and when the run was paid. */
    payRunId: uuid('pay_run_id'),
    debitedAt: timestamp('debited_at', { withTimezone: true }),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('leave_encashments_person_idx').on(t.orgId, t.personId),
    index('leave_encashments_run_idx').on(t.orgId, t.payRunId),
    check('leave_encashments_days_ck', sql`${t.milliDays} > 0`),
    check('leave_encashments_source_ck', sql`${t.source} in (${list(ENCASHMENT_SOURCE_VALUES)})`),
    check('leave_encashments_status_ck', sql`${t.status} in (${list(ENCASHMENT_STATUS_VALUES)})`),
    orgIsolation(t.orgId),
  ],
);

/** Spells of absence without leave that HR has been told about (once each). */
export const leaveAbsenceAlerts = pgTable(
  'leave_absence_alerts',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    workingDays: integer('working_days').notNull(),
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('leave_absence_alerts_uq').on(t.orgId, t.personId, t.fromDate),
    orgIsolation(t.orgId),
  ],
);

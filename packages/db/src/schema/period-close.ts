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
import { legalEntities, orgs } from './org';
import { people } from './org-structure';

/*
 * Verification up the reporting line and period close (WP-21). The cycle (start day, cut-off,
 * reminder intervals) is effective-dated settings data; periods are generated from it. A sign-off
 * is an event (append-only) with one confirmation row per covered person carrying a fingerprint of
 * that person's daily records: when the fingerprint no longer matches, only that person is stale.
 * Snapshots are immutable and versioned (a reopened period closes again as a new version); the use
 * marker lives in its own insert-only table so the snapshot itself never changes. Days are integers
 * of thousandths of a day (as in leave): no floats. Rates, limits and eligibility are rule-pack data.
 */

/**
 * What someone eligible for overtime is compared against, and paid from where the company has made
 * the statutory figures bind.
 */
export interface StatutoryWorkFigures {
  minutes: number;
  /** Of those, what working on days off (weekly offs and public holidays) added. */
  offDayMinutes: number;
  /**
   * Week by week, what that week's days off added: holiday-work pay is set only against its own
   * week's. `claims` are this period's holiday-work claims for those days off; in a week straddling
   * the period's start, `earlierClaims` are those the earlier period paid and `paidDailyMinutes` the
   * minutes of those days already netted there.
   */
  offWeeks?: {
    minutes: number;
    claims: number;
    earlierClaims: number;
    paidDailyMinutes: number;
  }[];
  /** 'weekly' where a week's figure over its days added to the period. */
  basis: 'daily' | 'weekly';
  /** The statute's multiple, which the comparison always uses. */
  multipleHundredths: number;
  /** The company's multiple, used where the statutory figure is its floor. */
  rateMultipleHundredths: number;
  dayDivisor: number;
  dailyMinutes: number;
  weeklyOffMoney: 'larger' | 'both';
  /** The month's overtime figures were rejected: no overtime is paid for it, by either count. */
  rejected?: boolean;
  /** The company pays at least the statutory figure. */
  statutoryFloor: boolean;
  /** The company counts overtime hours the statutory way. */
  statutoryHours: boolean;
  versionIds: string[];
}

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const personRef = () =>
  uuid('person_id')
    .notNull()
    .references(() => people.id);
const entityRef = () =>
  uuid('legal_entity_id')
    .notNull()
    .references(() => legalEntities.id);

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const PERIOD_STATUS_VALUES = [
  'open',
  'verification',
  'ready',
  'closed',
  'reopened',
] as const;
export const SIGNOFF_KIND_VALUES = ['manager', 'hr', 'hr_on_behalf'] as const;
export const OVERTIME_STATUS_VALUES = ['pending', 'approved', 'rejected', 'withdrawn'] as const;
export const REQUEST_KIND_VALUES = ['close', 'reopen'] as const;
export const DECISION_VALUES = [
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'sent_back',
] as const;

/** The attendance cycle of a legal entity from a date: which day a period starts, when sign-off is due. */
export const periodCloseSettings = pgTable(
  'period_close_settings',
  {
    id: id(),
    orgId: orgRef(),
    legalEntityId: entityRef(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    /** Day of the month a period starts on (a period runs to the day before the next one). */
    startDay: integer('start_day').notNull(),
    /** Days after a period ends by which every level should have signed off. */
    cutOffDays: integer('cut_off_days').notNull(),
    /** Reminders go to managers who have not signed off this many days before the cut-off (0 = on the day). */
    reminderDays: integer('reminder_days')
      .array()
      .notNull()
      .default(sql`'{}'::integer[]`),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('period_close_settings_entity_idx').on(t.orgId, t.legalEntityId, t.effectiveFrom),
    check('period_close_settings_start_day_ck', sql`${t.startDay} between 1 and 28`),
    check('period_close_settings_cut_off_ck', sql`${t.cutOffDays} between 0 and 60`),
    check(
      'period_close_settings_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** One attendance period of a legal entity. */
export const periodClosePeriods = pgTable(
  'period_close_periods',
  {
    id: id(),
    orgId: orgRef(),
    legalEntityId: entityRef(),
    settingsId: uuid('settings_id')
      .notNull()
      .references(() => periodCloseSettings.id),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    cutOffDate: date('cut_off_date').notNull(),
    status: text('status').notNull().default('open'),
    /** Latest closed snapshot version (0 = never closed). */
    currentVersion: integer('current_version').notNull().default(0),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedBy: uuid('closed_by'),
    reopenedAt: timestamp('reopened_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    unique('period_close_periods_entity_from_uq').on(t.orgId, t.legalEntityId, t.fromDate),
    index('period_close_periods_range_idx').on(t.orgId, t.legalEntityId, t.fromDate, t.toDate),
    check('period_close_periods_status_ck', sql`${t.status} in (${list(PERIOD_STATUS_VALUES)})`),
    check('period_close_periods_dates_ck', sql`${t.toDate} >= ${t.fromDate}`),
    orgIsolation(t.orgId),
  ],
);

/** A sign-off: who confirmed a group (a manager's direct reports, or HR's own group) and when. Append-only. */
export const periodCloseSignoffs = pgTable(
  'period_close_signoffs',
  {
    id: id(),
    orgId: orgRef(),
    periodId: uuid('period_id')
      .notNull()
      .references(() => periodClosePeriods.id),
    /** A manager's person id (as text) or `hr` for the people nobody above can confirm. */
    groupKey: text('group_key').notNull(),
    kind: text('kind').notNull(),
    signedBy: uuid('signed_by').notNull(),
    reason: text('reason'),
    signedAt: timestamp('signed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('period_close_signoffs_period_idx').on(t.orgId, t.periodId, t.groupKey),
    check('period_close_signoffs_kind_ck', sql`${t.kind} in (${list(SIGNOFF_KIND_VALUES)})`),
    check(
      'period_close_signoffs_reason_ck',
      sql`${t.kind} <> 'hr_on_behalf' or (${t.reason} is not null and length(btrim(${t.reason})) >= 5)`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** One person covered by a sign-off, with the fingerprint of their daily records at that moment. Append-only. */
export const periodCloseConfirmations = pgTable(
  'period_close_confirmations',
  {
    id: id(),
    orgId: orgRef(),
    signoffId: uuid('signoff_id')
      .notNull()
      .references(() => periodCloseSignoffs.id),
    periodId: uuid('period_id')
      .notNull()
      .references(() => periodClosePeriods.id),
    personId: personRef(),
    fingerprint: text('fingerprint').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('period_close_confirmations_person_idx').on(t.orgId, t.periodId, t.personId, t.createdAt),
    unique('period_close_confirmations_signoff_person_uq').on(t.signoffId, t.personId),
    orgIsolation(t.orgId),
  ],
);

/** A manager sending someone back to regularise a day (the person is notified). */
export const periodCloseSendBacks = pgTable(
  'period_close_send_backs',
  {
    id: id(),
    orgId: orgRef(),
    periodId: uuid('period_id')
      .notNull()
      .references(() => periodClosePeriods.id),
    personId: personRef(),
    workDate: date('work_date'),
    note: text('note').notNull(),
    sentBy: uuid('sent_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (t) => [
    index('period_close_send_backs_period_idx').on(t.orgId, t.periodId, t.personId),
    orgIsolation(t.orgId),
  ],
);

/** Overtime of one person in one period, computed from the daily records and approved by the manager. */
export const periodCloseOvertime = pgTable(
  'period_close_overtime',
  {
    id: id(),
    orgId: orgRef(),
    periodId: uuid('period_id')
      .notNull()
      .references(() => periodClosePeriods.id),
    personId: personRef(),
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    status: text('status').notNull(),
    requiresApproval: boolean('requires_approval').notNull(),
    /** Minutes over the expected time before any rule (for the explanation). */
    rawMinutes: integer('raw_minutes').notNull(),
    /** Minutes that count after eligibility, the minimum and rounding. */
    countedMinutes: integer('counted_minutes').notNull(),
    /** [{ date, expectedMinutes, workedMinutes, rawMinutes, countedMinutes }] */
    days: jsonb('days')
      .$type<
        {
          date: string;
          expectedMinutes: number;
          workedMinutes: number;
          rawMinutes: number;
          countedMinutes: number;
        }[]
      >()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** The statutory limit on overtime and where the person stands against it (flag only). */
    statutory: jsonb('statutory')
      .$type<{
        limitMinutes: number | null;
        window: 'quarter' | 'year' | 'not_seeded' | null;
        windowFrom: string | null;
        windowTo: string | null;
        usedMinutes: number;
        over: boolean;
        versionIds: string[];
      } | null>()
      .default(sql`null`),
    /** The statutory overtime of someone eligible for it; null for anyone else. */
    statutoryWork: jsonb('statutory_work')
      .$type<StatutoryWorkFigures | null>()
      .default(sql`null`),
    policyVersionIds: text('policy_version_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    inputHash: text('input_hash').notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('period_close_overtime_period_person_uq').on(t.periodId, t.personId),
    index('period_close_overtime_person_idx').on(t.orgId, t.personId),
    check('period_close_overtime_status_ck', sql`${t.status} in (${list(OVERTIME_STATUS_VALUES)})`),
    check(
      'period_close_overtime_minutes_ck',
      sql`${t.rawMinutes} >= 0 and ${t.countedMinutes} >= 0`,
    ),
    orgIsolation(t.orgId),
  ],
);

/**
 * One run of "work out overtime" for a period: who ran it, when, for how many people, and how many of them
 * had working days without a shift (so nothing could be counted for those days). A period with no run has
 * not been worked out; a run that found nothing leaves no overtime rows, so this is the only record of it.
 */
export const periodCloseOvertimeRuns = pgTable(
  'period_close_overtime_runs',
  {
    id: id(),
    orgId: orgRef(),
    periodId: uuid('period_id')
      .notNull()
      .references(() => periodClosePeriods.id),
    ranBy: uuid('ran_by'),
    ranAt: timestamp('ran_at', { withTimezone: true }).notNull().defaultNow(),
    peopleCount: integer('people_count').notNull(),
    noShiftPeople: integer('no_shift_people').notNull().default(0),
  },
  (t) => [
    index('period_close_overtime_runs_period_idx').on(t.orgId, t.periodId, t.ranAt),
    orgIsolation(t.orgId),
  ],
);

/** Loss of pay found after a period closed: dated in the open period it is decided in. */
export const periodCloseAdjustments = pgTable(
  'period_close_adjustments',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    /** The closed period the day belongs to. */
    periodId: uuid('period_id')
      .notNull()
      .references(() => periodClosePeriods.id),
    workDate: date('work_date').notNull(),
    milliDays: integer('milli_days').notNull(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('pending'),
    /** The day the adjustment counts on (the organisation's date when it was approved). */
    effectiveOn: date('effective_on'),
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('period_close_adjustments_person_idx').on(t.orgId, t.personId, t.effectiveOn),
    index('period_close_adjustments_effective_idx').on(t.orgId, t.effectiveOn),
    uniqueIndex('period_close_adjustments_open_uq')
      .on(t.orgId, t.personId, t.workDate)
      .where(sql`${t.status} in ('pending', 'approved')`),
    check('period_close_adjustments_status_ck', sql`${t.status} in (${list(DECISION_VALUES)})`),
    check('period_close_adjustments_days_ck', sql`${t.milliDays} > 0 and ${t.milliDays} <= 1000`),
    orgIsolation(t.orgId),
  ],
);

/** A request to close or reopen a period, decided through the approval engine. */
export const periodCloseRequests = pgTable(
  'period_close_requests',
  {
    id: id(),
    orgId: orgRef(),
    periodId: uuid('period_id')
      .notNull()
      .references(() => periodClosePeriods.id),
    kind: text('kind').notNull(),
    status: text('status').notNull().default('pending'),
    reason: text('reason'),
    /** The pre-close checks as they stood when the close was prepared. */
    checks: jsonb('checks')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    legalEntityId: uuid('legal_entity_id'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    /** Snapshot version a decided close produced. */
    resultVersion: integer('result_version'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('period_close_requests_period_idx').on(t.orgId, t.periodId, t.createdAt),
    uniqueIndex('period_close_requests_open_uq')
      .on(t.periodId)
      .where(sql`${t.status} in ('pending', 'sent_back')`),
    check('period_close_requests_kind_ck', sql`${t.kind} in (${list(REQUEST_KIND_VALUES)})`),
    check('period_close_requests_status_ck', sql`${t.status} in (${list(DECISION_VALUES)})`),
    orgIsolation(t.orgId),
  ],
);

/** An immutable version of what a closed period yields. Append-only. */
export const periodCloseSnapshots = pgTable(
  'period_close_snapshots',
  {
    id: id(),
    orgId: orgRef(),
    periodId: uuid('period_id')
      .notNull()
      .references(() => periodClosePeriods.id),
    version: integer('version').notNull(),
    requestId: uuid('request_id').references(() => periodCloseRequests.id),
    preparedBy: uuid('prepared_by'),
    closedBy: uuid('closed_by'),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    legalEntityId: entityRef(),
    personCount: integer('person_count').notNull(),
    /** The overtime register as the period closed: a closed period is read from here, never rebuilt. */
    overtimeRegister: jsonb('overtime_register').$type<OvertimeRegisterEntry[]>(),
    ruleVersionIds: text('rule_version_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('period_close_snapshots_period_version_uq').on(t.periodId, t.version),
    orgIsolation(t.orgId),
  ],
);

/** What the snapshot says about one person. Append-only. */
export const periodCloseSnapshotPeople = pgTable(
  'period_close_snapshot_people',
  {
    id: id(),
    orgId: orgRef(),
    snapshotId: uuid('snapshot_id')
      .notNull()
      .references(() => periodCloseSnapshots.id),
    periodId: uuid('period_id')
      .notNull()
      .references(() => periodClosePeriods.id),
    personId: personRef(),
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    employedFrom: date('employed_from').notNull(),
    employedTo: date('employed_to').notNull(),
    daysInPeriodMilli: integer('days_in_period_milli').notNull(),
    daysEmployedMilli: integer('days_employed_milli').notNull(),
    workingDaysInPeriodMilli: integer('working_days_in_period_milli').notNull(),
    workingDaysEmployedMilli: integer('working_days_employed_milli').notNull(),
    paidDaysMilli: integer('paid_days_milli').notNull(),
    /** Loss of pay for days of this period, net of corrections made inside it. */
    lopMilli: integer('lop_milli').notNull(),
    /** [{ periodFrom, milliDays, adjustmentId }]: late loss of pay dated in this period for earlier periods. */
    lateLop: jsonb('late_lop')
      .$type<{ periodFrom: string; milliDays: number; adjustmentId: string }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** [{ periodFrom, milliDays, entryId, originalWorkDate, effectiveOn }]: earlier loss of pay taken back inside this period. */
    reversals: jsonb('reversals')
      .$type<
        {
          periodFrom: string;
          milliDays: number;
          reversalId: string;
          originalWorkDate: string;
          effectiveOn: string;
        }[]
      >()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Corrections of loss of pay for days of this period that were made after its last day and are netted into `lopMilli`. */
    nettedReversalIds: text('netted_reversal_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    overtimeMinutes: integer('overtime_minutes').notNull().default(0),
    /** The person's overtime class on the period's first day, fixed with the close; null = unclassed. */
    overtimeClass: text('overtime_class'),
    /** The statutory overtime of someone eligible for it, fixed with the close; null for anyone else. */
    overtimeStatutory: jsonb('overtime_statutory')
      .$type<StatutoryWorkFigures | null>()
      .default(sql`null`),
    /** [{ claimId, workDate, dayKind, workedMinutes, policyVersionIds }] */
    holidayWork: jsonb('holiday_work')
      .$type<
        {
          claimId: string;
          workDate: string;
          dayKind: string;
          workedMinutes: number;
          policyVersionIds: string[];
        }[]
      >()
      .notNull()
      .default(sql`'[]'::jsonb`),
    ruleVersionIds: text('rule_version_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    fingerprint: text('fingerprint').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('period_close_snapshot_people_uq').on(t.snapshotId, t.personId),
    index('period_close_snapshot_people_person_idx').on(t.orgId, t.personId, t.employedFrom),
    index('period_close_snapshot_people_period_idx').on(t.orgId, t.periodId),
    check(
      'period_close_snapshot_people_days_ck',
      sql`${t.daysInPeriodMilli} >= 0 and ${t.daysEmployedMilli} >= 0 and ${t.paidDaysMilli} >= 0 and ${t.lopMilli} >= 0 and ${t.daysEmployedMilli} <= ${t.daysInPeriodMilli}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** The payroll run that used a snapshot. Insert-only: once there is a row the period cannot be reopened. */
export const periodCloseSnapshotUses = pgTable(
  'period_close_snapshot_uses',
  {
    id: id(),
    orgId: orgRef(),
    snapshotId: uuid('snapshot_id')
      .notNull()
      .references(() => periodCloseSnapshots.id),
    periodId: uuid('period_id')
      .notNull()
      .references(() => periodClosePeriods.id),
    usedBy: uuid('used_by'),
    /** What used it (a payroll run id); opaque to this package. */
    reference: text('reference').notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('period_close_snapshot_uses_uq').on(t.snapshotId, t.reference),
    index('period_close_snapshot_uses_period_idx').on(t.orgId, t.periodId),
    orgIsolation(t.orgId),
  ],
);

/** A reminder sent to a manager about a sign-off due. One row per period, group and interval: a second run adds nothing. */
export const periodCloseReminders = pgTable(
  'period_close_reminders',
  {
    id: id(),
    orgId: orgRef(),
    periodId: uuid('period_id')
      .notNull()
      .references(() => periodClosePeriods.id),
    groupKey: text('group_key').notNull(),
    offsetDays: integer('offset_days').notNull(),
    recipientUserId: uuid('recipient_user_id'),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('period_close_reminders_uq').on(t.periodId, t.groupKey, t.offsetDays),
    orgIsolation(t.orgId),
  ],
);

/** One line of the overtime register: a person's day with approved or worked overtime. Hours only. */
export interface OvertimeRegisterEntry {
  personId: string;
  date: string;
  normalMinutes: number;
  /** The overtime counted for pay. */
  overtimeMinutes: number;
  /** For the eligible, the statutory count beside it; null for anyone else. */
  statutoryMinutes: number | null;
  /** The basis of the statutory count. */
  basis: 'daily' | 'weekly' | null;
  approvedBy: string | null;
  consentAt: string | null;
  restDayDueBy: string | null;
  restDayTakenOn: string | null;
  /** The month's overtime was rejected: nothing of it is paid. */
  rejected: boolean;
}

/**
 * HR's verification of a period's overtime register: what was verified, by whom, never by someone it
 * concerns or who approved it. Insert-only; it is stale once the register no longer matches its hash.
 */
export const periodCloseRegisterVerifications = pgTable(
  'period_close_register_verifications',
  {
    id: id(),
    orgId: orgRef(),
    periodId: uuid('period_id')
      .notNull()
      .references(() => periodClosePeriods.id),
    verifiedBy: uuid('verified_by').notNull(),
    entries: jsonb('entries').$type<OvertimeRegisterEntry[]>().notNull(),
    hash: text('hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('period_close_register_verifications_period_idx').on(t.orgId, t.periodId, t.createdAt),
    orgIsolation(t.orgId),
  ],
);

import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  doublePrecision,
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
import { orgs } from './org';
import { legalEntities, locations } from './org';
import { people } from './org-structure';

/*
 * Attendance (WP-20). Punches and day markers are append-only (migration guards): a correction is
 * a new row with source `regularisation`, never an edit. Daily records are derived: a pure function
 * turns punches, shift, roster and policy into the stored row, which is rewritten whenever an input
 * changes (and not at all when the inputs hash is unchanged). Shifts and weekly-off patterns are
 * definitions with effective-dated versions; roster assignments are effective-dated and never overlap.
 * Policy numbers (grace, thresholds, capture rules) are rule-pack data, not columns.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);

const personRef = () =>
  uuid('person_id')
    .notNull()
    .references(() => people.id);

const HHMM = `'^([01][0-9]|2[0-3]):[0-5][0-9]$'`;

/** A shift definition (identity). Its times live in effective-dated versions. */
export const attendanceShifts = pgTable(
  'attendance_shifts',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [unique('attendance_shifts_org_code_uq').on(t.orgId, t.code), orgIsolation(t.orgId)],
);

/** Start, end and breaks of a shift from a date. End at or before start means the shift crosses midnight. */
export const attendanceShiftVersions = pgTable(
  'attendance_shift_versions',
  {
    id: id(),
    orgId: orgRef(),
    shiftId: uuid('shift_id')
      .notNull()
      .references(() => attendanceShifts.id),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    startTime: text('start_time').notNull(),
    endTime: text('end_time').notNull(),
    /** [{ start: 'HH:MM', end: 'HH:MM', paid: boolean }] */
    breaks: jsonb('breaks')
      .$type<{ start: string; end: string; paid: boolean }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('attendance_shift_versions_shift_idx').on(t.orgId, t.shiftId, t.effectiveFrom),
    check('attendance_shift_versions_start_ck', sql`${t.startTime} ~ ${sql.raw(HHMM)}`),
    check('attendance_shift_versions_end_ck', sql`${t.endTime} ~ ${sql.raw(HHMM)}`),
    check(
      'attendance_shift_versions_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** A weekly-off pattern (identity). The off days live in effective-dated versions. */
export const attendanceWeekPatterns = pgTable(
  'attendance_week_patterns',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('attendance_week_patterns_org_code_uq').on(t.orgId, t.code),
    orgIsolation(t.orgId),
  ],
);

export const attendanceWeekPatternVersions = pgTable(
  'attendance_week_pattern_versions',
  {
    id: id(),
    orgId: orgRef(),
    patternId: uuid('pattern_id')
      .notNull()
      .references(() => attendanceWeekPatterns.id),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    /** [{ weekday: 0 (Sunday) .. 6, weeks: null (every week) | [1..5] (which weeks of the month) }] */
    offDays: jsonb('off_days')
      .$type<{ weekday: number; weeks: number[] | null }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('attendance_week_pattern_versions_idx').on(t.orgId, t.patternId, t.effectiveFrom),
    check(
      'attendance_week_pattern_versions_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const ROSTER_TARGET_VALUES = ['person', 'team', 'location', 'grade', 'default'] as const;

/**
 * Who works which shift and weekly-off pattern, from a date. `person`: a person; `team`: everyone
 * below a seat in the reporting line; `location` / `grade`: a default for a work location / grade;
 * `default`: the organisation's fallback. The most specific applies; two assignments to the same
 * target never cover the same day (migration guard).
 */
export const attendanceRosterAssignments = pgTable(
  'attendance_roster_assignments',
  {
    id: id(),
    orgId: orgRef(),
    targetType: text('target_type').notNull(),
    /** person id, position id (team), location id or grade id; null for the default. */
    targetId: uuid('target_id'),
    shiftId: uuid('shift_id')
      .notNull()
      .references(() => attendanceShifts.id),
    weekPatternId: uuid('week_pattern_id')
      .notNull()
      .references(() => attendanceWeekPatterns.id),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    note: text('note'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('attendance_roster_target_idx').on(t.orgId, t.targetType, t.targetId, t.effectiveFrom),
    check(
      'attendance_roster_target_ck',
      sql`${t.targetType} in ('person', 'team', 'location', 'grade', 'default') and ((${t.targetType} = 'default') = (${t.targetId} is null))`,
    ),
    check(
      'attendance_roster_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Boundary of a work location for the optional location check on a punch. */
export const attendanceLocations = pgTable(
  'attendance_locations',
  {
    id: id(),
    orgId: orgRef(),
    locationId: uuid('location_id')
      .notNull()
      .references(() => locations.id),
    centreLat: doublePrecision('centre_lat').notNull(),
    centreLng: doublePrecision('centre_lng').notNull(),
    radiusM: integer('radius_m').notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('attendance_locations_org_location_uq').on(t.orgId, t.locationId),
    check('attendance_locations_lat_ck', sql`${t.centreLat} between -90 and 90`),
    check('attendance_locations_lng_ck', sql`${t.centreLng} between -180 and 180`),
    check('attendance_locations_radius_ck', sql`${t.radiusM} > 0`),
    orgIsolation(t.orgId),
  ],
);

export const PUNCH_DIRECTION_VALUES = ['in', 'out'] as const;
export const PUNCH_KIND_VALUES = ['office', 'wfh', 'on_duty'] as const;
export const PUNCH_SOURCE_VALUES = ['web', 'phone', 'regularisation', 'system', 'device'] as const;
export const LOCATION_STATUS_VALUES = [
  'not_checked',
  'inside',
  'outside',
  'no_boundary',
  'unavailable',
] as const;

/**
 * One punch. Append-only: the server's time is authoritative, the client's own clock is kept beside
 * it, and the idempotency key makes a retry return the first punch. The row keeps the location
 * check's result, the distance from the boundary centre and the reported accuracy; where the punch
 * was made is in `attendance_positions`, which retention can delete.
 */
export const attendancePunches = pgTable(
  'attendance_punches',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    punchedAt: timestamp('punched_at', { withTimezone: true }).notNull(),
    clientTime: timestamp('client_time', { withTimezone: true }),
    direction: text('direction').notNull(),
    kind: text('kind').notNull().default('office'),
    source: text('source').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    regularisationId: uuid('regularisation_id'),
    selfieDocumentId: uuid('selfie_document_id'),
    locationStatus: text('location_status').notNull().default('not_checked'),
    locationDistanceM: integer('location_distance_m'),
    locationAccuracyM: integer('location_accuracy_m'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('attendance_punches_idem_uq').on(t.orgId, t.personId, t.idempotencyKey),
    index('attendance_punches_person_time_idx').on(t.orgId, t.personId, t.punchedAt),
    check('attendance_punches_direction_ck', sql`${t.direction} in ('in', 'out')`),
    check('attendance_punches_kind_ck', sql`${t.kind} in ('office', 'wfh', 'on_duty')`),
    check(
      'attendance_punches_source_ck',
      sql`${t.source} in ('web', 'phone', 'regularisation', 'system', 'device')`,
    ),
    check(
      'attendance_punches_location_ck',
      sql`${t.locationStatus} in ('not_checked', 'inside', 'outside', 'no_boundary', 'unavailable')`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** A whole-day marker (work from home or on duty) added by an approved regularisation. Append-only. */
export const attendanceDayMarkers = pgTable(
  'attendance_day_markers',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    workDate: date('work_date').notNull(),
    kind: text('kind').notNull(),
    source: text('source').notNull().default('regularisation'),
    regularisationId: uuid('regularisation_id'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('attendance_day_markers_person_day_uq').on(t.orgId, t.personId, t.workDate),
    check('attendance_day_markers_kind_ck', sql`${t.kind} in ('wfh', 'on_duty')`),
    orgIsolation(t.orgId),
  ],
);

export const DAY_STATUS_VALUES = [
  'present',
  'half_day',
  'absent',
  'weekly_off',
  'holiday',
  'on_leave',
  'work_from_home',
  'on_duty',
] as const;
const STATUS_LIST = DAY_STATUS_VALUES.map((v) => `'${v}'`).join(', ');

/** The stored result of the day engine for one person and day. One row per person and day. */
export const attendanceDailyRecords = pgTable(
  'attendance_daily_records',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    workDate: date('work_date').notNull(),
    /** Scope columns, copied from the seat in force on the day. */
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    gradeCode: text('grade_code'),
    status: text('status').notNull(),
    dayType: text('day_type').notNull(),
    holidayLabel: text('holiday_label'),
    shiftCode: text('shift_code'),
    shiftVersionId: uuid('shift_version_id'),
    expectedMinutes: integer('expected_minutes').notNull().default(0),
    workedMinutes: integer('worked_minutes').notNull().default(0),
    lateMinutes: integer('late_minutes').notNull().default(0),
    earlyMinutes: integer('early_minutes').notNull().default(0),
    firstInAt: timestamp('first_in_at', { withTimezone: true }),
    lastOutAt: timestamp('last_out_at', { withTimezone: true }),
    /** Set while a check-in has no check-out and automatic check-out applies: the worker acts at this time. */
    autoCheckoutAt: timestamp('auto_checkout_at', { withTimezone: true }),
    flags: text('flags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** [{ code, params, versionIds }]: each rule applied, in order. */
    explanation: jsonb('explanation')
      .$type<
        { code: string; params: Record<string, string | number | boolean>; versionIds: string[] }[]
      >()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Rule versions used (policy and statutory), for pins and audit. */
    versionIds: text('version_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    inputHash: text('input_hash').notNull(),
    computedAt: timestamp('computed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('attendance_daily_records_person_day_uq').on(t.orgId, t.personId, t.workDate),
    index('attendance_daily_records_date_idx').on(t.orgId, t.workDate),
    index('attendance_daily_records_auto_idx')
      .on(t.orgId, t.autoCheckoutAt)
      .where(sql`${t.autoCheckoutAt} is not null`),
    check('attendance_daily_records_status_ck', sql`${t.status} in (${sql.raw(STATUS_LIST)})`),
    check(
      'attendance_daily_records_day_type_ck',
      sql`${t.dayType} in ('working', 'weekly_off', 'holiday')`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const REGULARISATION_KIND_VALUES = ['missed_punch', 'wrong_time', 'wfh', 'on_duty'] as const;
export const REQUEST_STATUS_VALUES = [
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'sent_back',
] as const;

/** An employee's request to correct a day. Decided through the approval engine. */
export const attendanceRegularisations = pgTable(
  'attendance_regularisations',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    workDate: date('work_date').notNull(),
    kind: text('kind').notNull(),
    /** Requested punch times (missed punch / wrong time); null for whole-day requests. */
    requestedIn: timestamp('requested_in', { withTimezone: true }),
    requestedOut: timestamp('requested_out', { withTimezone: true }),
    reason: text('reason').notNull(),
    /** Scope columns, copied from the seat when the request is made. */
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    status: text('status').notNull().default('pending'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('attendance_regularisations_person_idx').on(t.orgId, t.personId, t.workDate),
    index('attendance_regularisations_status_idx').on(t.orgId, t.status),
    check(
      'attendance_regularisations_kind_ck',
      sql`${t.kind} in ('missed_punch', 'wrong_time', 'wfh', 'on_duty')`,
    ),
    check(
      'attendance_regularisations_status_ck',
      sql`${t.status} in ('pending', 'approved', 'rejected', 'withdrawn', 'sent_back')`,
    ),
    uniqueIndex('attendance_regularisations_open_uq')
      .on(t.orgId, t.personId, t.workDate)
      .where(sql`${t.status} = 'pending'`),
    orgIsolation(t.orgId),
  ],
);

/** A claim raised when someone worked a holiday or weekly off: compensatory day off or extra pay. */
export const attendanceHolidayClaims = pgTable(
  'attendance_holiday_claims',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    workDate: date('work_date').notNull(),
    dayKind: text('day_kind').notNull(),
    holidayLabel: text('holiday_label'),
    workedMinutes: integer('worked_minutes').notNull(),
    /** What the grade's policy gives: a compensatory day off or extra pay. */
    outcome: text('outcome').notNull(),
    policyVersionIds: text('policy_version_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    gradeCode: text('grade_code'),
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    status: text('status').notNull().default('pending'),
    /** The approval beforehand this duty rests on; null where none is asked for (unclassed). */
    dutyRequestId: uuid('duty_request_id'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('attendance_holiday_claims_person_day_uq').on(t.orgId, t.personId, t.workDate),
    index('attendance_holiday_claims_status_idx').on(t.orgId, t.status, t.workDate),
    check('attendance_holiday_claims_kind_ck', sql`${t.dayKind} in ('holiday', 'weekly_off')`),
    check('attendance_holiday_claims_outcome_ck', sql`${t.outcome} in ('comp_off', 'extra_pay')`),
    check(
      'attendance_holiday_claims_status_ck',
      sql`${t.status} in ('pending', 'approved', 'rejected', 'withdrawn', 'sent_back')`,
    ),
    orgIsolation(t.orgId),
  ],
);

/**
 * The codes and names a company shows for each situation of a day. A change is a new version from a
 * date; a version is never edited (migration guard).
 */
export const attendanceCodeSets = pgTable(
  'attendance_code_sets',
  {
    id: id(),
    orgId: orgRef(),
    version: integer('version').notNull(),
    effectiveFrom: date('effective_from').notNull(),
    codes: jsonb('codes').$type<{ situation: string; code: string; name: string }[]>().notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('attendance_code_sets_org_version_uq').on(t.orgId, t.version),
    orgIsolation(t.orgId),
  ],
);

export const LATE_DECISION_VALUES = ['confirmed', 'dismissed', 'reversed', 'void'] as const;

/**
 * What a person decided about one deduction for late arrivals that the product proposed: the n-th of
 * a month for one employee, with the evidence it was decided on. Only decisions are stored; proposals
 * are worked out from the records. A given-back or void decision stays, and a later one is a new row.
 */
export const attendanceLateDecisions = pgTable(
  'attendance_late_decisions',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    /** The first day of the month (calendar month or attendance cycle) the arrivals are in. */
    monthFrom: date('month_from').notNull(),
    ordinal: integer('ordinal').notNull(),
    /** The arrival that made the deduction due. */
    workDate: date('work_date').notNull(),
    /** The arrivals counted in this group, and those inside the allowance when it fell due. */
    arrivalDates: text('arrival_dates').array().notNull(),
    allowanceDates: text('allowance_dates')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    milliDays: integer('milli_days').notNull(),
    leaveTypeCode: text('leave_type_code'),
    leaveMilli: integer('leave_milli').notNull().default(0),
    lopMilli: integer('lop_milli').notNull().default(0),
    decision: text('decision').notNull(),
    reason: text('reason'),
    /** The leave balance adjustment raised for the leave part, decided by a second person. */
    leaveAdjustmentId: uuid('leave_adjustment_id'),
    lossOfPayId: uuid('loss_of_pay_id'),
    /** The late-rule versions in force on the arrivals' dates. */
    versionIds: text('version_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    reversalReason: text('reversal_reason'),
    reversedBy: uuid('reversed_by'),
    reversedAt: timestamp('reversed_at', { withTimezone: true }),
    reversalAdjustmentId: uuid('reversal_adjustment_id'),
    reversalLossOfPayId: uuid('reversal_loss_of_pay_id'),
    /** Why the leave module last refused the loss-of-pay part; cleared once it is recorded. */
    lossOfPayRefusal: text('loss_of_pay_refusal'),
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('attendance_late_decisions_open_uq')
      .on(t.orgId, t.personId, t.monthFrom, t.ordinal)
      .where(sql`${t.decision} in ('confirmed', 'dismissed')`),
    index('attendance_late_decisions_person_idx').on(t.orgId, t.personId, t.monthFrom),
    check(
      'attendance_late_decisions_decision_ck',
      sql`${t.decision} in ('confirmed', 'dismissed', 'reversed', 'void')`,
    ),
    check(
      'attendance_late_decisions_days_ck',
      sql`${t.milliDays} > 0 and ${t.leaveMilli} >= 0 and ${t.lopMilli} >= 0 and ${t.leaveMilli} + ${t.lopMilli} <= ${t.milliDays}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/**
 * A check-in a person records during a field day: where they say they are and why, optionally with a
 * photo. Append-only. It is a record the person makes, not a trail: nothing is captured between
 * check-ins, and it changes no attendance status or pay.
 */
export const attendanceCheckIns = pgTable(
  'attendance_check_ins',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    workDate: date('work_date').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
    place: text('place'),
    note: text('note'),
    photoDocumentId: uuid('photo_document_id'),
    /** The person's work location on the day, for the site's view. */
    siteId: uuid('site_id').references(() => locations.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('attendance_check_ins_idem_uq').on(t.orgId, t.personId, t.idempotencyKey),
    index('attendance_check_ins_person_day_idx').on(t.orgId, t.personId, t.workDate),
    index('attendance_check_ins_day_idx').on(t.orgId, t.workDate),
    check('attendance_check_ins_said_ck', sql`${t.place} is not null or ${t.note} is not null`),
    orgIsolation(t.orgId),
  ],
);

/**
 * Where one punch or check-in was made, with the boundary the punch was judged against as it was
 * then. Personal data kept for the company's retention period: a row is never changed, and only the
 * retention sweep may delete it (migration guard), leaving the punch and its result behind.
 */
export const attendancePositions = pgTable(
  'attendance_positions',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    punchId: uuid('punch_id').references(() => attendancePunches.id),
    checkInId: uuid('check_in_id').references(() => attendanceCheckIns.id),
    workDate: date('work_date').notNull(),
    siteId: uuid('site_id').references(() => locations.id),
    latitude: doublePrecision('latitude').notNull(),
    longitude: doublePrecision('longitude').notNull(),
    accuracyM: integer('accuracy_m').notNull(),
    /** A circle or polygon as `geofenceSchema` in core describes it; null when nothing was judged. */
    fence: jsonb('fence').$type<
      | { type: 'circle'; lat: number; lng: number; radiusM: number }
      | { type: 'polygon'; points: [number, number][] }
    >(),
    capturedAt: timestamp('captured_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('attendance_positions_punch_uq').on(t.punchId),
    unique('attendance_positions_check_in_uq').on(t.checkInId),
    index('attendance_positions_person_day_idx').on(t.orgId, t.personId, t.workDate),
    index('attendance_positions_day_idx').on(t.orgId, t.workDate),
    check('attendance_positions_of_ck', sql`(${t.punchId} is null) <> (${t.checkInId} is null)`),
    check('attendance_positions_lat_ck', sql`${t.latitude} between -90 and 90`),
    check('attendance_positions_lng_ck', sql`${t.longitude} between -180 and 180`),
    check('attendance_positions_accuracy_ck', sql`${t.accuracyM} >= 0`),
    orgIsolation(t.orgId),
  ],
);

/** How long a company keeps punch and check-in positions (and check-in photos). */
export const attendanceLocationSettings = pgTable(
  'attendance_location_settings',
  {
    id: id(),
    orgId: orgRef(),
    retentionDays: integer('retention_days').notNull(),
    /** A shorter period waiting for a second person's approval; null when none is waiting. */
    pendingRetentionDays: integer('pending_retention_days'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('attendance_location_settings_org_uq').on(t.orgId),
    check('attendance_location_settings_days_ck', sql`${t.retentionDays} between 1 and 3650`),
    check(
      'attendance_location_settings_pending_ck',
      sql`${t.pendingRetentionDays} is null or ${t.pendingRetentionDays} between 1 and 3650`,
    ),
    orgIsolation(t.orgId),
  ],
);

/**
 * A person's acceptance of the location notice: which wording and how many days they were shown.
 * Append-only. A position is stored only while the latest acceptance matches the notice in force.
 */
export const attendanceLocationNotices = pgTable(
  'attendance_location_notices',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    textVersion: text('text_version').notNull(),
    retentionDays: integer('retention_days').notNull(),
    textSha256: text('text_sha256').notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('attendance_location_notices_person_idx').on(t.orgId, t.personId, t.acceptedAt),
    orgIsolation(t.orgId),
  ],
);

/**
 * Approval asked before extra work: overtime on a working day, or duty on a weekly off or holiday.
 * Work counts only when it rests on one approved before it began. A request raised once the work has
 * begun is marked late and needs a second approver.
 */
export const attendanceDutyRequests = pgTable(
  'attendance_duty_requests',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    workDate: date('work_date').notNull(),
    kind: text('kind').notNull(),
    plannedMinutes: integer('planned_minutes').notNull(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('pending'),
    /** Raised, or approved, after the work had begun. */
    late: boolean('late').notNull().default(false),
    /** When the work started, as known at the last decision; lateness is never worked out again. */
    workStartAt: timestamp('work_start_at', { withTimezone: true }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('attendance_duty_requests_person_idx').on(t.orgId, t.personId, t.workDate),
    uniqueIndex('attendance_duty_requests_open_uq')
      .on(t.orgId, t.personId, t.workDate, t.kind)
      .where(sql`${t.status} in ('pending', 'approved', 'sent_back')`),
    check('attendance_duty_requests_kind_ck', sql`${t.kind} in ('overtime', 'off_day')`),
    check('attendance_duty_requests_minutes_ck', sql`${t.plannedMinutes} between 1 and 1440`),
    check(
      'attendance_duty_requests_status_ck',
      sql`${t.status} in ('pending', 'approved', 'rejected', 'withdrawn', 'sent_back')`,
    ),
    orgIsolation(t.orgId),
  ],
);

/*
 * Biometric devices (WP-63a). A device's log file is read with the column mapping saved on the
 * device; the file itself is never stored. Each distinct read (device, device user, time) is one
 * line, kept from the first file that carried it, so a punch traces back to a file and a line.
 * Imports are append-only and a line that has become a punch never changes (migration guards).
 */

export const DEVICE_DIRECTION_RULE_VALUES = ['file', 'alternate', 'first_last'] as const;
export const DEVICE_IMPORT_KIND_VALUES = ['file', 'rerun'] as const;
export const DEVICE_LINE_STATUS_VALUES = ['waiting', 'imported', 'repeat'] as const;

export const attendanceDevices = pgTable(
  'attendance_devices',
  {
    id: id(),
    orgId: orgRef(),
    legalEntityId: uuid('legal_entity_id')
      .notNull()
      .references(() => legalEntities.id),
    locationId: uuid('location_id')
      .notNull()
      .references(() => locations.id),
    name: text('name').notNull(),
    /** IANA zone the device's clock shows. */
    timeZone: text('time_zone').notNull(),
    /** Which format the definition started from (a registry key, or `custom`). */
    format: text('format').notNull(),
    /** The column mapping the file is read with (the module's log-format schema). */
    definition: jsonb('definition').$type<Record<string, unknown>>().notNull(),
    directionRule: text('direction_rule').notNull().default('alternate'),
    /** A second read of the same person within this many seconds is not a second punch. */
    repeatSeconds: integer('repeat_seconds').notNull().default(60),
    /** A read this close to the person's own web or phone punch is that punch, not another. */
    otherPunchSeconds: integer('other_punch_seconds').notNull().default(300),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('attendance_devices_org_name_uq').on(t.orgId, t.name),
    check(
      'attendance_devices_rule_ck',
      sql`${t.directionRule} in ('file', 'alternate', 'first_last')`,
    ),
    check('attendance_devices_repeat_ck', sql`${t.repeatSeconds} between 0 and 3600`),
    check('attendance_devices_other_ck', sql`${t.otherPunchSeconds} between 0 and 3600`),
    orgIsolation(t.orgId),
  ],
);

/** Which person a device's user id stands for, from a date (an id can be given to someone else). */
export const attendanceDeviceUsers = pgTable(
  'attendance_device_users',
  {
    id: id(),
    orgId: orgRef(),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => attendanceDevices.id),
    deviceUserId: text('device_user_id').notNull(),
    personId: personRef(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('attendance_device_users_from_uq').on(
      t.orgId,
      t.deviceId,
      t.deviceUserId,
      t.effectiveFrom,
    ),
    check(
      'attendance_device_users_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const attendanceDeviceImports = pgTable(
  'attendance_device_imports',
  {
    id: id(),
    orgId: orgRef(),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => attendanceDevices.id),
    kind: text('kind').notNull(),
    fileName: text('file_name'),
    fileSha256: text('file_sha256'),
    /** The mapping and direction rule the rows were read with. */
    readWith: jsonb('read_with').$type<Record<string, unknown>>().notNull(),
    /** Row counts by outcome (rows, imported, already, repeat, unknown, closed, ...). */
    counts: jsonb('counts').$type<Record<string, number>>().notNull(),
    firstDate: date('first_date'),
    lastDate: date('last_date'),
    importedBy: uuid('imported_by').notNull(),
    importedAt: timestamp('imported_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('attendance_device_imports_device_idx').on(t.orgId, t.deviceId, t.importedAt),
    check('attendance_device_imports_kind_ck', sql`${t.kind} in ('file', 'rerun')`),
    orgIsolation(t.orgId),
  ],
);

export const attendanceDeviceLines = pgTable(
  'attendance_device_lines',
  {
    id: id(),
    orgId: orgRef(),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => attendanceDevices.id),
    /** The first import that carried this read, and its line in that file. */
    importId: uuid('import_id')
      .notNull()
      .references(() => attendanceDeviceImports.id),
    lineNo: integer('line_no').notNull(),
    deviceUserId: text('device_user_id').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    /** The time exactly as the file wrote it: with the user id, what makes a read the same read. */
    writtenAs: text('written_as').notNull(),
    /** The in-or-out cell as written, and which columns everything was read from. */
    state: text('state'),
    columns: text('columns').notNull(),
    direction: text('direction'),
    status: text('status').notNull(),
    punchId: uuid('punch_id').references(() => attendancePunches.id),
    /** The attendance day the punch counts for (a night shift's early hours stay with its day). */
    workDate: date('work_date'),
    /** Why a waiting read was not taken when last looked at. */
    waitingReason: text('waiting_reason'),
    /** The second-person request this read is waiting for, or was rejected by. */
    confirmationId: uuid('confirmation_id'),
    /** A second person refused this read: no import takes it until it is released. */
    rejectedBy: uuid('rejected_by'),
    rejectedAt: timestamp('rejected_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('attendance_device_lines_read_uq').on(t.orgId, t.deviceId, t.deviceUserId, t.writtenAs),
    index('attendance_device_lines_time_idx').on(t.orgId, t.deviceId, t.occurredAt),
    unique('attendance_device_lines_punch_uq').on(t.punchId),
    index('attendance_device_lines_waiting_idx').on(t.orgId, t.deviceId, t.status),
    check(
      'attendance_device_lines_status_ck',
      sql`${t.status} in ('waiting', 'imported', 'repeat', 'discarded')`,
    ),
    check(
      'attendance_device_lines_punch_ck',
      sql`(${t.status} = 'imported') = (${t.punchId} is not null)`,
    ),
    check(
      'attendance_device_lines_direction_ck',
      sql`${t.direction} is null or ${t.direction} in ('in', 'out')`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** The company's rule for device reads: how old one may be before a second person confirms it. */
export const attendanceDeviceSettings = pgTable(
  'attendance_device_settings',
  {
    id: id(),
    orgId: orgRef(),
    confirmOlderThanDays: integer('confirm_older_than_days').notNull().default(45),
    /** Reads added to a day that already has punches wait for a second person. */
    confirmPunchedDays: boolean('confirm_punched_days').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('attendance_device_settings_org_uq').on(t.orgId),
    check('attendance_device_settings_days_ck', sql`${t.confirmOlderThanDays} between 1 and 3650`),
    orgIsolation(t.orgId),
  ],
);

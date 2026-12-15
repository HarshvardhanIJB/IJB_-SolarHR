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
 * The monthly payroll run (WP-33). A pay group is the legal entity's payroll with effective-dated
 * settings (who belongs, the pay date rule, which attendance period it reads). A run takes the group
 * through draft, cross-verification, approval, lock and payment. What each person is paid (the
 * exact engine input, the result) is salary data: sealed text, never a plain column. Plain columns
 * hold only status, dates, ids, counts and stable issue codes. A locked run never changes: the guards
 * in the migration refuse any update of the run's figures and of its people rows.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const personRef = () =>
  uuid('person_id')
    .notNull()
    .references(() => people.id);
const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const PAYROLL_RUN_KIND_VALUES = ['regular', 'supplementary', 'off_cycle'] as const;
export const PAYROLL_RUN_STATUS_VALUES = [
  'draft',
  'verifying',
  'approving',
  'approved',
  'locked',
  'paid',
  'cancelled',
] as const;
export const PAYROLL_COMPUTE_STATE_VALUES = [
  'idle',
  'queued',
  'running',
  'done',
  'failed',
] as const;
export const PAYROLL_PERSON_STATE_VALUES = ['included', 'excluded', 'held'] as const;
export const PAYROLL_PERSON_MODE_VALUES = ['full', 'one_off', 'release'] as const;
export const PAYROLL_DECISION_VALUES = [
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'sent_back',
] as const;
export const PAYROLL_PAY_DATE_KIND_VALUES = ['last_day', 'day_of_month', 'days_after_end'] as const;
export const PAYROLL_ATTENDANCE_RULE_VALUES = [
  'period_ending_in_month',
  'period_starting_in_month',
] as const;
export const PAYROLL_ADJUSTMENT_KIND_VALUES = ['earning', 'deduction', 'recovery'] as const;

/** A payroll of one legal entity. Settings are in the effective-dated versions. */
export const payrollPayGroups = pgTable(
  'payroll_pay_groups',
  {
    id: id(),
    orgId: orgRef(),
    legalEntityId: uuid('legal_entity_id')
      .notNull()
      .references(() => legalEntities.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('payroll_pay_groups_code_uq').on(t.orgId, t.code),
    index('payroll_pay_groups_entity_idx').on(t.orgId, t.legalEntityId),
    orgIsolation(t.orgId),
  ],
);

/** Settings of a pay group from a date: who belongs, when it pays, which attendance period it reads. */
export const payrollPayGroupVersions = pgTable(
  'payroll_pay_group_versions',
  {
    id: id(),
    orgId: orgRef(),
    payGroupId: uuid('pay_group_id')
      .notNull()
      .references(() => payrollPayGroups.id),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    /** Optional narrowing of the entity's people: `{ gradeCodes?, departmentIds?, employmentTypes? }`. */
    narrowing: jsonb('narrowing')
      .$type<{ gradeCodes?: string[]; departmentIds?: string[]; employmentTypes?: string[] }>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    payPeriod: text('pay_period').notNull().default('monthly'),
    payDateKind: text('pay_date_kind').notNull(),
    /** Day of the month (day_of_month) or days after the period ends (days_after_end). */
    payDateValue: integer('pay_date_value'),
    attendanceRule: text('attendance_rule').notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('payroll_pay_group_versions_idx').on(t.orgId, t.payGroupId, t.effectiveFrom),
    check('payroll_pgv_period_ck', sql`${t.payPeriod} = 'monthly'`),
    check(
      'payroll_pgv_pay_date_kind_ck',
      sql`${t.payDateKind} in (${list(PAYROLL_PAY_DATE_KIND_VALUES)})`,
    ),
    check(
      'payroll_pgv_pay_date_value_ck',
      sql`(${t.payDateKind} = 'last_day' and ${t.payDateValue} is null)
          or (${t.payDateKind} = 'day_of_month' and ${t.payDateValue} between 1 and 28)
          or (${t.payDateKind} = 'days_after_end' and ${t.payDateValue} between 0 and 60)`,
    ),
    check(
      'payroll_pgv_attendance_rule_ck',
      sql`${t.attendanceRule} in (${list(PAYROLL_ATTENDANCE_RULE_VALUES)})`,
    ),
    check(
      'payroll_pgv_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** One run: a pay group's pay for a period (regular), for a locked period again (supplementary) or one-offs (off-cycle). */
export const payrollRuns = pgTable(
  'payroll_runs',
  {
    id: id(),
    orgId: orgRef(),
    payGroupId: uuid('pay_group_id')
      .notNull()
      .references(() => payrollPayGroups.id),
    legalEntityId: uuid('legal_entity_id')
      .notNull()
      .references(() => legalEntities.id),
    kind: text('kind').notNull().default('regular'),
    /** Short name shown with the period ("Supplementary: missed joiners"). */
    label: text('label'),
    periodFrom: date('period_from').notNull(),
    periodTo: date('period_to').notNull(),
    payDate: date('pay_date').notNull(),
    status: text('status').notNull().default('draft'),
    /** The attendance period read for time, and the snapshot version the last compute used. */
    attendancePeriodId: uuid('attendance_period_id'),
    snapshotVersion: integer('snapshot_version'),
    computeState: text('compute_state').notNull().default('idle'),
    computeDone: integer('compute_done').notNull().default(0),
    computeTotal: integer('compute_total').notNull().default(0),
    computedAt: timestamp('computed_at', { withTimezone: true }),
    computedBy: uuid('computed_by'),
    /** Stable code of why the last compute failed (no text of the error). */
    computeError: text('compute_error'),
    /** Markers of what the last compute read (versions, approved item ids, keyed hashes): no amounts. */
    fingerprint: jsonb('fingerprint')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** Run totals (sealed): gross, deductions, net, employer cost. */
    totalsEnc: text('totals_enc'),
    personCount: integer('person_count').notNull().default(0),
    sentBy: uuid('sent_by'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    verifiedBy: uuid('verified_by'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    approvedBy: uuid('approved_by'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    lockedBy: uuid('locked_by'),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    /** Keyed digest of every stored input and result at lock: proof that nothing changed after. */
    lockedDigest: text('locked_digest'),
    paidBy: uuid('paid_by'),
    paidOn: date('paid_on'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    bankReference: text('bank_reference'),
    sentBackComment: text('sent_back_comment'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('payroll_runs_group_idx').on(t.orgId, t.payGroupId, t.periodFrom),
    index('payroll_runs_status_idx').on(t.orgId, t.status),
    uniqueIndex('payroll_runs_one_regular_uq')
      .on(t.orgId, t.payGroupId, t.periodFrom)
      .where(sql`${t.kind} = 'regular' and ${t.status} <> 'cancelled'`),
    check('payroll_runs_kind_ck', sql`${t.kind} in (${list(PAYROLL_RUN_KIND_VALUES)})`),
    check('payroll_runs_status_ck', sql`${t.status} in (${list(PAYROLL_RUN_STATUS_VALUES)})`),
    check(
      'payroll_runs_compute_ck',
      sql`${t.computeState} in (${list(PAYROLL_COMPUTE_STATE_VALUES)})`,
    ),
    check('payroll_runs_dates_ck', sql`${t.periodTo} >= ${t.periodFrom}`),
    check(
      'payroll_runs_paid_ck',
      sql`${t.status} <> 'paid' or (${t.paidBy} is not null and ${t.paidOn} is not null)`,
    ),
    orgIsolation(t.orgId),
  ],
);

/**
 * One person in a run. `inputEnc` and `resultEnc` are sealed JSON (the exact engine input and the
 * engine's result), `extrasEnc` the sealed notes of how the input was assembled (input-source
 * items, reversals). Immutable once the run is locked.
 */
export const payrollRunPeople = pgTable(
  'payroll_run_people',
  {
    id: id(),
    orgId: orgRef(),
    runId: uuid('run_id')
      .notNull()
      .references(() => payrollRuns.id),
    personId: personRef(),
    employmentId: uuid('employment_id').notNull(),
    legalEntityId: uuid('legal_entity_id').notNull(),
    /** included, or left out with a reason, or computed and held (not paid in this run). */
    state: text('state').notNull().default('included'),
    reason: text('reason'),
    /** full: the whole period; one_off: one-off payments only; release: pays a held net from an earlier run. */
    mode: text('mode').notNull().default('full'),
    /** For a release: the held row of the earlier run whose net is paid here. */
    releasesRowId: uuid('releases_row_id'),
    /**
     * WP-39: a one-off payment to someone whose employment (`employment_id`, in this run's legal
     * entity) ended before the run's period. Set only by adding a former employee to a
     * supplementary run; the engine then computes in its explicit after-exit mode.
     */
    afterExit: boolean('after_exit').notNull().default(false),
    inputEnc: text('input_enc'),
    resultEnc: text('result_enc'),
    extrasEnc: text('extras_enc'),
    /** Rule versions this person's result used (ids only). */
    pinVersionIds: text('pin_version_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    resultStatus: text('result_status'),
    /** Stable issue codes of the result (no amounts). */
    issueCodes: text('issue_codes')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    computedAt: timestamp('computed_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    unique('payroll_run_people_uq').on(t.runId, t.personId),
    index('payroll_run_people_person_idx').on(t.orgId, t.personId),
    index('payroll_run_people_run_idx').on(t.orgId, t.runId),
    check('payroll_rp_state_ck', sql`${t.state} in (${list(PAYROLL_PERSON_STATE_VALUES)})`),
    check('payroll_rp_mode_ck', sql`${t.mode} in (${list(PAYROLL_PERSON_MODE_VALUES)})`),
    check(
      'payroll_rp_reason_ck',
      sql`${t.state} = 'included' or (${t.reason} is not null and length(btrim(${t.reason})) >= 5)`,
    ),
    // A row that releases held pay is always paid in its run: never excluded or held (WP-37 reviews
    // 7 and 8; created in migration 0029).
    check(
      'payroll_rp_release_included_ck',
      sql`${t.releasesRowId} is null or ${t.state} = 'included'`,
    ),
    // A payment after exit is one-off pay only (WP-39, migration 0034).
    check('payroll_rp_after_exit_ck', sql`not ${t.afterExit} or ${t.mode} = 'one_off'`),
    // A held row is released by one run at most (payroll release races; migration 0031). Cancelling a
    // run takes its releases off, so a cancelled run never blocks the hold.
    uniqueIndex('payroll_rp_release_once_uq')
      .on(t.releasesRowId)
      .where(sql`${t.releasesRowId} is not null`),
    orgIsolation(t.orgId),
  ],
);

/** Every move of a run, in order: who did what, from which status to which. Append-only. */
export const payrollRunEvents = pgTable(
  'payroll_run_events',
  {
    id: id(),
    orgId: orgRef(),
    runId: uuid('run_id')
      .notNull()
      .references(() => payrollRuns.id),
    action: text('action').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    actorId: uuid('actor_id'),
    comment: text('comment'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('payroll_run_events_idx').on(t.orgId, t.runId, t.at), orgIsolation(t.orgId)],
);

/** The catalogue of one-off payments and deductions a person can be given in a run (data, not code). */
export const payrollAdjustmentTypes = pgTable(
  'payroll_adjustment_types',
  {
    id: id(),
    orgId: orgRef(),
    key: text('key').notNull(),
    label: text('label').notNull(),
    kind: text('kind').notNull(),
    /** Pay category (a `wages_definition.bases` variable) of an earning: its wage-base treatment. */
    category: text('category'),
    taxable: boolean('taxable').notNull().default(true),
    /** Recovery priority type of a deduction or recovery (ranked by the policy). */
    recoveryType: text('recovery_type'),
    cooperative: boolean('cooperative').notNull().default(false),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('payroll_adjustment_types_key_uq').on(t.orgId, t.key),
    check('payroll_at_kind_ck', sql`${t.kind} in (${list(PAYROLL_ADJUSTMENT_KIND_VALUES)})`),
    check(
      'payroll_at_shape_ck',
      sql`(${t.kind} = 'earning' and ${t.category} is not null) or (${t.kind} <> 'earning' and ${t.recoveryType} is not null)`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** A one-off earning or deduction for one person in one run: amount sealed, approved by a second person. */
export const payrollAdjustments = pgTable(
  'payroll_adjustments',
  {
    id: id(),
    orgId: orgRef(),
    runId: uuid('run_id')
      .notNull()
      .references(() => payrollRuns.id),
    personId: personRef(),
    typeId: uuid('type_id')
      .notNull()
      .references(() => payrollAdjustmentTypes.id),
    amountEnc: text('amount_enc').notNull(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('pending'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('payroll_adjustments_run_idx').on(t.orgId, t.runId, t.personId),
    check('payroll_adj_status_ck', sql`${t.status} in (${list(PAYROLL_DECISION_VALUES)})`),
    check('payroll_adj_reason_ck', sql`length(btrim(${t.reason})) >= 5`),
    orgIsolation(t.orgId),
  ],
);

/** A person's pay held in a run (computed, shown, not paid), approved by a second person; released later. */
export const payrollHolds = pgTable(
  'payroll_holds',
  {
    id: id(),
    orgId: orgRef(),
    runId: uuid('run_id')
      .notNull()
      .references(() => payrollRuns.id),
    personId: personRef(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('pending'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    releasedInRunId: uuid('released_in_run_id'),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    releasedBy: uuid('released_by'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('payroll_holds_run_idx').on(t.orgId, t.runId),
    index('payroll_holds_person_idx').on(t.orgId, t.personId),
    uniqueIndex('payroll_holds_open_uq')
      .on(t.runId, t.personId)
      .where(sql`${t.status} in ('pending', 'approved')`),
    check(
      'payroll_holds_status_ck',
      sql`${t.status} in (${list([...PAYROLL_DECISION_VALUES, 'released'])})`,
    ),
    check('payroll_holds_reason_ck', sql`length(btrim(${t.reason})) >= 5`),
    orgIsolation(t.orgId),
  ],
);

/** The verifier marking a flagged person's change as looked at. Append-only. */
export const payrollVarianceReviews = pgTable(
  'payroll_variance_reviews',
  {
    id: id(),
    orgId: orgRef(),
    runId: uuid('run_id')
      .notNull()
      .references(() => payrollRuns.id),
    personId: personRef(),
    reviewedBy: uuid('reviewed_by').notNull(),
    note: text('note'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('payroll_variance_reviews_uq').on(t.runId, t.personId),
    index('payroll_variance_reviews_idx').on(t.orgId, t.runId),
    orgIsolation(t.orgId),
  ],
);

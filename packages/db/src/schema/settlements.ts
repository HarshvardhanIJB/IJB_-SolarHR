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
import { orgs } from './org';
import { employments, people } from './org-structure';

/*
 * Full and final settlement, statutory bonus runs and gratuity accruals (WP-37). Every figure is
 * salary data: the calculation (input and result) is sealed with the core cipher and never stored
 * in plain columns; plain columns hold dates, states, who acted and how many. A settlement moves
 * draft → verifying → verified (waiting for approval) → approved → paid; its figures cannot change
 * after approval (migration guards) unless it is reopened to draft with a reason. Recoveries typed on
 * a settlement are sealed too.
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

export const SETTLEMENT_STATUS_VALUES = [
  'draft',
  'verifying',
  'verified',
  'approved',
  'paid',
  'cancelled',
] as const;
export const SETTLEMENT_REASON_VALUES = [
  'resignation',
  'termination',
  'retrenchment',
  'dismissal',
  'retirement',
  'end_of_contract',
  'death',
  'disablement',
  'abandonment',
] as const;
export const BONUS_RUN_STATUS_VALUES = [
  'draft',
  'approving',
  'approved',
  'paid',
  'cancelled',
] as const;
export const STATEMENT_STATES = ['none', 'queued', 'ready', 'failed'] as const;

/** One settlement for one employment that ends. */
export const settlements = pgTable(
  'settlements',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    employmentId: uuid('employment_id')
      .notNull()
      .references(() => employments.id),
    legalEntityId: uuid('legal_entity_id').notNull(),
    departmentId: uuid('department_id'),
    /** The pay group whose run pays it (the leaver's group on the last working day). */
    payGroupId: uuid('pay_group_id'),
    /** The person's login, so the checks can compare logins (nobody acts on their own settlement). */
    personUserId: uuid('person_user_id'),
    reason: text('reason').notNull(),
    lastWorkingDay: date('last_working_day').notNull(),
    noticeRequiredDays: integer('notice_required_days').notNull().default(0),
    noticeServedDays: integer('notice_served_days').notNull().default(0),
    /** Days counted served at the exit's approval and found absent since: the approver decides them. */
    noticeExtraDays: integer('notice_extra_days').notNull().default(0),
    /** How many of them a waiver was given for: more than that asks again. */
    noticeWaivedDays: integer('notice_waived_days').notNull().default(0),
    noticeExtraDecision: text('notice_extra_decision').$type<'recover' | 'waive'>(),
    noticeExtraReason: text('notice_extra_reason'),
    noticeExtraBy: uuid('notice_extra_by'),
    noticeExtraAt: timestamp('notice_extra_at', { withTimezone: true }),
    /**
     * What HR chose while approved extra work was not yet in the figures: wait for the month to
     * close, or settle now and pay it after exit.
     */
    overtimeChoice: text('overtime_choice').$type<'close_first' | 'settle_now'>(),
    overtimeChoiceBy: uuid('overtime_choice_by'),
    overtimeChoiceAt: timestamp('overtime_choice_at', { withTimezone: true }),
    fixedTerm: boolean('fixed_term').notNull().default(false),
    /** Pay by this date (wage_payment pack), and the rule that set it. */
    dueOn: date('due_on'),
    dueRule: text('due_rule'),
    status: text('status').notNull().default('draft'),
    /** Payment held (clearance pending, dispute): the payout run does not carry it. */
    onHold: boolean('on_hold').notNull().default(false),
    holdReason: text('hold_reason'),
    /** Sealed: the calculation input (facts gathered) and the result (lines, totals, explain). */
    inputEnc: text('input_enc'),
    resultEnc: text('result_enc'),
    resultStatus: text('result_status'),
    /** Keyed hashes of what the calculation read (no amounts): a change marks the draft stale. */
    fingerprint: jsonb('fingerprint').$type<Record<string, unknown>>(),
    /** True when the net position is negative (an amount is recoverable from the person); no amount. */
    recoverable: boolean('recoverable').notNull().default(false),
    computedAt: timestamp('computed_at', { withTimezone: true }),
    computedBy: uuid('computed_by'),
    openedBy: uuid('opened_by').notNull(),
    preparedBy: uuid('prepared_by'),
    preparedAt: timestamp('prepared_at', { withTimezone: true }),
    verifiedBy: uuid('verified_by'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    approvedBy: uuid('approved_by'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    /** Digest of the sealed result at approval: the payout run must match it to lock. */
    approvedDigest: text('approved_digest'),
    sentBackComment: text('sent_back_comment'),
    /** The payroll run that paid it, and when. */
    paidRunId: uuid('paid_run_id'),
    paidOn: date('paid_on'),
    /** An amount recoverable from the person: recorded as received (reference, date). */
    recoveredOn: date('recovered_on'),
    recoveryReference: text('recovery_reference'),
    recoveryRecordedBy: uuid('recovery_recorded_by'),
    /**
     * Asset recoveries approved after these figures were fixed and recorded on the paid settlement
     * as due from the person (WP-54): the clearance line, its amount in paise (sealed like the other
     * figures) and when it was approved, as they stood when recorded. Only ever added to.
     */
    lateRecoveryLines:
      jsonb('late_recovery_lines').$type<
        { lineId: string; amountEnc: string; approvedAt: string }[]
      >(),
    /** This settlement recorded the end of the employment (cancelling it undoes exactly that). */
    endedEmployment: boolean('ended_employment').notNull().default(false),
    statementState: text('statement_state').notNull().default('none'),
    statementDocumentId: uuid('statement_document_id'),
    /** The company layout the statement was drawn with; null for the product's own. */
    statementLayoutId: uuid('statement_layout_id'),
    /** The approval (`approved_digest`) whose figures the stored statement was drawn of. */
    statementDigest: text('statement_digest'),
    statementError: text('statement_error'),
    cancelledReason: text('cancelled_reason'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('settlements_person_idx').on(t.orgId, t.personId),
    index('settlements_status_idx').on(t.orgId, t.status, t.dueOn),
    uniqueIndex('settlements_open_uq')
      .on(t.employmentId)
      .where(sql`${t.status} <> 'cancelled'`),
    check('settlements_status_ck', sql`${t.status} in (${list(SETTLEMENT_STATUS_VALUES)})`),
    check('settlements_reason_ck', sql`${t.reason} in (${list(SETTLEMENT_REASON_VALUES)})`),
    check('settlements_statement_ck', sql`${t.statementState} in (${list(STATEMENT_STATES)})`),
    check(
      'settlements_notice_ck',
      sql`${t.noticeRequiredDays} >= 0 and ${t.noticeServedDays} >= 0`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Amounts to recover from the person typed on a settlement (asset not returned, advance, …). */
export const settlementRecoveries = pgTable(
  'settlement_recoveries',
  {
    id: id(),
    orgId: orgRef(),
    settlementId: uuid('settlement_id')
      .notNull()
      .references(() => settlements.id),
    personId: personRef(),
    code: text('code').notNull(),
    label: text('label').notNull(),
    /** Priority type ranked by the payroll policy (`asset`, `advance`, `loan`, `other`). */
    recoveryType: text('recovery_type').notNull().default('other'),
    /** Sealed amount (paise as text): money owed by a person is kept like the other figures. */
    amountEnc: text('amount_enc').notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('settlement_recoveries_code_uq').on(t.settlementId, t.code),
    orgIsolation(t.orgId),
  ],
);

/** Append-only trail of a settlement. */
export const settlementEvents = pgTable(
  'settlement_events',
  {
    id: id(),
    orgId: orgRef(),
    settlementId: uuid('settlement_id')
      .notNull()
      .references(() => settlements.id),
    personId: personRef(),
    action: text('action').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    actorId: uuid('actor_id'),
    comment: text('comment'),
    /** A receipt of money owed by the person: the day, and the amount sealed (WP-54). */
    receivedOn: date('received_on'),
    amountEnc: text('amount_enc'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('settlement_events_idx').on(t.settlementId, t.at), orgIsolation(t.orgId)],
);

/** A statutory bonus (and ex-gratia) run: one legal entity, one accounting year. */
export const bonusRuns = pgTable(
  'bonus_runs',
  {
    id: id(),
    orgId: orgRef(),
    legalEntityId: uuid('legal_entity_id').notNull(),
    /** First and last day of the accounting year. */
    yearFrom: date('year_from').notNull(),
    yearTo: date('year_to').notNull(),
    /** Rate chosen by the company, percent (the pack clamps it). */
    ratePercent: text('rate_percent').notNull(),
    /** Ex-gratia for people above the eligibility wage (company policy). */
    exGratia: boolean('ex_gratia').notNull().default(true),
    /** Pay with the regular payroll of this month (first day). */
    payMonth: date('pay_month').notNull(),
    status: text('status').notNull().default('draft'),
    computedAt: timestamp('computed_at', { withTimezone: true }),
    computedBy: uuid('computed_by'),
    fingerprint: jsonb('fingerprint').$type<Record<string, unknown>>(),
    /** Sealed totals (bonus, ex-gratia, people). */
    totalsEnc: text('totals_enc'),
    personCount: integer('person_count').notNull().default(0),
    eligibleCount: integer('eligible_count').notNull().default(0),
    preparedBy: uuid('prepared_by'),
    preparedAt: timestamp('prepared_at', { withTimezone: true }),
    approvedBy: uuid('approved_by'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    approvedDigest: text('approved_digest'),
    sentBackComment: text('sent_back_comment'),
    paidRunId: uuid('paid_run_id'),
    paidOn: date('paid_on'),
    /** Due by (the pack's months after the year end). */
    dueOn: date('due_on'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('bonus_runs_year_uq')
      .on(t.orgId, t.legalEntityId, t.yearFrom)
      .where(sql`${t.status} <> 'cancelled'`),
    check('bonus_runs_status_ck', sql`${t.status} in (${list(BONUS_RUN_STATUS_VALUES)})`),
    check('bonus_runs_year_ck', sql`${t.yearTo} > ${t.yearFrom}`),
    orgIsolation(t.orgId),
  ],
);

/** One person in a bonus run: eligibility and the sealed calculation. */
export const bonusRunPeople = pgTable(
  'bonus_run_people',
  {
    id: id(),
    orgId: orgRef(),
    runId: uuid('run_id')
      .notNull()
      .references(() => bonusRuns.id),
    personId: personRef(),
    employmentId: uuid('employment_id'),
    departmentId: uuid('department_id'),
    /** eligible | ex_gratia | excluded (with the reason code). */
    outcome: text('outcome').notNull(),
    exclusion: text('exclusion'),
    resultEnc: text('result_enc'),
    /** Paid by a final settlement instead (left before the run). */
    settledElsewhere: boolean('settled_elsewhere').notNull().default(false),
    paidRunId: uuid('paid_run_id'),
    /**
     * Who has committed to pay this row (review 3 of WP-37): one payroll run person row (the run
     * computed it with the bonus line, also when that pay is held) or one settlement (computed with
     * it). Set under the row's lock when the commitment is made, cleared when it ends; a claim is
     * never moved to another claimant without being released first, and the row is marked paid only
     * by its claimant's payment (guarded in the migration).
     */
    claimRunPersonId: uuid('claim_run_person_id'),
    claimSettlementId: uuid('claim_settlement_id'),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    unique('bonus_run_people_uq').on(t.runId, t.personId),
    check(
      'bonus_run_people_one_claim_ck',
      sql`num_nonnulls(${t.claimRunPersonId}, ${t.claimSettlementId}) <= 1`,
    ),
    index('bonus_run_people_claim_run_person_idx').on(t.claimRunPersonId),
    index('bonus_run_people_claim_settlement_idx').on(t.claimSettlementId),
    check(
      'bonus_run_people_outcome_ck',
      sql`${t.outcome} in ('eligible', 'ex_gratia', 'excluded')`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Gratuity provision of one legal entity for one month (people and amounts sealed). */
export const gratuityAccruals = pgTable(
  'gratuity_accruals',
  {
    id: id(),
    orgId: orgRef(),
    legalEntityId: uuid('legal_entity_id').notNull(),
    /** First day of the month. */
    month: date('month').notNull(),
    personCount: integer('person_count').notNull().default(0),
    /** Sealed: per person opening, closing, accrual, eligibility, versions; and the totals. */
    figuresEnc: text('figures_enc').notNull(),
    versionIds: jsonb('version_ids').$type<string[]>().notNull().default([]),
    computedAt: timestamp('computed_at', { withTimezone: true }).notNull().defaultNow(),
    computedBy: uuid('computed_by'),
    ...timestamps(),
  },
  (t) => [
    unique('gratuity_accruals_month_uq').on(t.orgId, t.legalEntityId, t.month),
    orgIsolation(t.orgId),
  ],
);

export type SettlementRow = typeof settlements.$inferSelect;
export type BonusRunRow = typeof bonusRuns.$inferSelect;

/**
 * Extra work of a leaver that their settlement went ahead without, by attendance month: owed, and
 * paid after exit by a supplementary run once the month is closed. No amount is kept: the money is
 * worked out from the closed month, with the wages of the settlement (sealed).
 */
export const settlementOvertimeOwed = pgTable(
  'settlement_overtime_owed',
  {
    id: id(),
    orgId: orgRef(),
    settlementId: uuid('settlement_id')
      .notNull()
      .references(() => settlements.id),
    personId: personRef(),
    legalEntityId: uuid('legal_entity_id').notNull(),
    periodFrom: date('period_from').notNull(),
    periodTo: date('period_to').notNull(),
    /** The approved extra work of that month when the settlement was worked out. */
    minutes: integer('minutes').notNull(),
    days: integer('days').notNull(),
    wagesEnc: text('wages_enc').notNull(),
    /**
     * The run that paid it, and when it stopped being owed. `paidAt` with no run: closed by HR as
     * settled by adjustment. Both null while owed.
     */
    paidRunId: uuid('paid_run_id'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    /** Set where HR settled it (or a later difference) by hand: when, and what paid it. */
    adjustedAt: timestamp('adjusted_at', { withTimezone: true }),
    adjustmentRef: text('adjustment_ref'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('settlement_overtime_owed_uq').on(t.settlementId, t.periodFrom),
    index('settlement_overtime_owed_person_idx').on(t.orgId, t.personId),
    orgIsolation(t.orgId),
  ],
);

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
import { orgs } from './org';
import { people } from './org-structure';

/*
 * Expense claims and reimbursement (WP-40). Money is integer paise (bigint). Limits, windows,
 * taxable categories and approval thresholds are rule-pack data (`expense_policy`), never columns:
 * the columns here are the facts of a claim and what happened to it. A claim's trail is append-only;
 * a paid claim's figures never change (migration guards).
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

export const EXPENSE_DIMENSION_KINDS = ['category', 'project', 'cost_centre'] as const;
export const EXPENSE_CLAIM_KINDS = ['regular', 'emergency'] as const;
export const EXPENSE_CLAIM_STATUS_VALUES = [
  'draft',
  'submitted',
  'verified',
  'approved',
  'paid',
  'sent_back',
  'rejected',
  'withdrawn',
] as const;
export const EXPENSE_LINE_STATUS_VALUES = ['pending', 'accepted', 'reduced', 'rejected'] as const;
export const EXPENSE_ROUTES = ['salary', 'separate'] as const;
export const EXPENSE_PAY_MODES = ['bank_transfer', 'upi', 'cheque', 'cash', 'salary'] as const;
export const EXPENSE_VOUCHER_STATES = ['queued', 'ready', 'failed'] as const;

/** Categories, projects and cost centres: data with effective dates. */
export const expenseDimensions = pgTable(
  'expense_dimensions',
  {
    id: id(),
    orgId: orgRef(),
    kind: text('kind').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    sortOrder: integer('sort_order').notNull().default(100),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('expense_dimensions_code_uq').on(t.orgId, t.kind, t.code),
    check('expense_dimensions_kind_ck', sql`${t.kind} in (${list(EXPENSE_DIMENSION_KINDS)})`),
    check(
      'expense_dimensions_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Which ledger an expense category, or the credit side of a payment, posts to in the Tally file. Never edited, only closed. */
export const expenseLedgerMappings = pgTable(
  'expense_ledger_mappings',
  {
    id: id(),
    orgId: orgRef(),
    /** A category code, or `credit:<route or mode>` (credit:salary, credit:bank_transfer, …). */
    mappingKey: text('mapping_key').notNull(),
    ledger: text('ledger').notNull(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('expense_ledger_mappings_key_idx').on(t.orgId, t.mappingKey, t.effectiveFrom),
    check(
      'expense_ledger_mappings_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** One claim: one person, one legal entity, one or more bills. */
export const expenseClaims = pgTable(
  'expense_claims',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    /** The claimant's login when the claim was made (the checks compare logins, not people). */
    claimantUserId: uuid('claimant_user_id'),
    legalEntityId: uuid('legal_entity_id').notNull(),
    departmentId: uuid('department_id'),
    gradeCode: text('grade_code'),
    kind: text('kind').notNull().default('regular'),
    status: text('status').notNull().default('draft'),
    purpose: text('purpose').notNull(),
    /** Emergency claims: what happened, in words. */
    emergencyNote: text('emergency_note'),
    /** Gapless per legal entity and financial year; assigned when the claim is submitted. Also the QR reference. */
    serial: text('serial'),
    raisedBy: uuid('raised_by').notNull(),
    onBehalf: boolean('on_behalf').notNull().default(false),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    submittedOn: date('submitted_on'),
    claimedPaise: paise('claimed_paise')
      .notNull()
      .default(sql`0`),
    verifiedPaise: paise('verified_paise'),
    approvedPaise: paise('approved_paise'),
    paidPaise: paise('paid_paise'),
    /** Part of the approved amount that is taxable when reimbursed, and the rest (set at verification). */
    taxablePaise: paise('taxable_paise'),
    nonTaxablePaise: paise('non_taxable_paise'),
    route: text('route'),
    verifierId: uuid('verifier_id'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    approverId: uuid('approver_id'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    payerId: uuid('payer_id'),
    paidOn: date('paid_on'),
    paidMode: text('paid_mode'),
    paidReference: text('paid_reference'),
    approvalRequestId: uuid('approval_request_id'),
    /**
     * The trip (WP-42) this claim settles. Such a claim is approved like any other, but it is never
     * paid or routed here: the trip's settlement works out what is paid or recovered, against the advance.
     */
    tripId: uuid('trip_id'),
    /** Some accepted bill's category needs the paper originals before payment (set at verification). */
    originalsRequired: boolean('originals_required').notNull().default(false),
    originalsReceivedOn: date('originals_received_on'),
    originalsReceivedBy: uuid('originals_received_by'),
    /** Emergency: paid or approved before every bill is in; stays set until the bills are verified. */
    billsPending: boolean('bills_pending').notNull().default(false),
    hasException: boolean('has_exception').notNull().default(false),
    policyVersionIds: text('policy_version_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('expense_claims_person_idx').on(t.orgId, t.personId, t.status),
    index('expense_claims_status_idx').on(t.orgId, t.status, t.submittedOn),
    // One claim of actuals per trip.
    uniqueIndex('expense_claims_trip_uq')
      .on(t.orgId, t.tripId)
      .where(sql`${t.tripId} is not null`),
    uniqueIndex('expense_claims_serial_uq')
      .on(t.orgId, t.legalEntityId, t.serial)
      .where(sql`${t.serial} is not null`),
    check('expense_claims_kind_ck', sql`${t.kind} in (${list(EXPENSE_CLAIM_KINDS)})`),
    check('expense_claims_status_ck', sql`${t.status} in (${list(EXPENSE_CLAIM_STATUS_VALUES)})`),
    check(
      'expense_claims_route_ck',
      sql`${t.route} is null or ${t.route} in (${list(EXPENSE_ROUTES)})`,
    ),
    check('expense_claims_amounts_ck', sql`${t.claimedPaise} >= 0`),
    orgIsolation(t.orgId),
  ],
);

/** One bill (a line of a claim): typed fields, the file, the GST fields, what the verifier decided. */
export const expenseBills = pgTable(
  'expense_bills',
  {
    id: id(),
    orgId: orgRef(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => expenseClaims.id),
    personId: personRef(),
    legalEntityId: uuid('legal_entity_id').notNull(),
    departmentId: uuid('department_id'),
    lineNo: integer('line_no').notNull(),
    billDate: date('bill_date').notNull(),
    categoryCode: text('category_code').notNull(),
    vendor: text('vendor').notNull(),
    billNumber: text('bill_number'),
    description: text('description').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    projectCode: text('project_code'),
    costCentreCode: text('cost_centre_code'),
    /** The bill file (a core document owned by this bill), once uploaded. */
    documentId: uuid('document_id'),
    gstin: text('gstin'),
    taxableValuePaise: paise('taxable_value_paise'),
    cgstPaise: paise('cgst_paise'),
    sgstPaise: paise('sgst_paise'),
    igstPaise: paise('igst_paise'),
    cessPaise: paise('cess_paise'),
    /** Why this bill goes on although it looks claimed before (required to submit then). */
    duplicateReason: text('duplicate_reason'),
    /** Where each field's value came from: `{ field: { source: 'typed' | 'extracted', by?, at?, confidence? } }`. */
    fieldSources: jsonb('field_sources')
      .$type<Record<string, { source: string; by?: string; at?: string; confidence?: number }>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** Limit and window problems found when last evaluated, shown to everyone. */
    flags: jsonb('flags')
      .$type<
        {
          code: string;
          action: 'block' | 'exception' | 'info';
          limitPaise?: string;
          overPaise?: string;
        }[]
      >()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Emergency claims: the bill arrived after submission. */
    late: boolean('late').notNull().default(false),
    lineStatus: text('line_status').notNull().default('pending'),
    verifiedAmountPaise: paise('verified_amount_paise'),
    verifierNote: text('verifier_note'),
    verifiedBy: uuid('verified_by'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    taxable: boolean('taxable'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('expense_bills_line_uq').on(t.claimId, t.lineNo),
    index('expense_bills_person_day_idx').on(t.orgId, t.personId, t.billDate),
    index('expense_bills_claim_idx').on(t.orgId, t.claimId),
    // A bill number with its punctuation and case taken out, as duplicates are looked for.
    index('expense_bills_number_key_idx').on(
      t.orgId,
      sql`lower(regexp_replace(${t.billNumber}, '[^[:alnum:]]+', '', 'g'))`,
    ),
    check('expense_bills_amount_ck', sql`${t.amountPaise} > 0`),
    check('expense_bills_line_ck', sql`${t.lineStatus} in (${list(EXPENSE_LINE_STATUS_VALUES)})`),
    check(
      'expense_bills_verified_ck',
      sql`${t.verifiedAmountPaise} is null or (${t.verifiedAmountPaise} >= 0 and ${t.verifiedAmountPaise} <= ${t.amountPaise})`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** The trail of a claim: append-only, readable by the claimant at every step. */
export const expenseClaimEvents = pgTable(
  'expense_claim_events',
  {
    id: id(),
    orgId: orgRef(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => expenseClaims.id),
    personId: personRef(),
    action: text('action').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    actorUserId: uuid('actor_user_id'),
    actorName: text('actor_name'),
    note: text('note'),
    /** Plain facts for the screen (line number, amounts as digit strings); never personal data. */
    detail: jsonb('detail')
      .$type<Record<string, string | number | boolean | null>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('expense_claim_events_claim_idx').on(t.orgId, t.claimId, t.at),
    orgIsolation(t.orgId),
  ],
);

/** A payment batch: one date, mode and reference for the claims paid together outside payroll. */
export const expensePaymentBatches = pgTable(
  'expense_payment_batches',
  {
    id: id(),
    orgId: orgRef(),
    legalEntityId: uuid('legal_entity_id').notNull(),
    paidOn: date('paid_on').notNull(),
    mode: text('mode').notNull(),
    reference: text('reference').notNull(),
    totalPaise: paise('total_paise').notNull(),
    claimCount: integer('claim_count').notNull(),
    paidBy: uuid('paid_by').notNull(),
    ...timestamps(),
  },
  (t) => [
    check(
      'expense_payment_batches_mode_ck',
      sql`${t.mode} in ('bank_transfer', 'upi', 'cheque', 'cash')`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** One claim's payment, with its figures at the time. One per claim. */
export const expensePayments = pgTable(
  'expense_payments',
  {
    id: id(),
    orgId: orgRef(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => expenseClaims.id),
    batchId: uuid('batch_id').references(() => expensePaymentBatches.id),
    personId: personRef(),
    legalEntityId: uuid('legal_entity_id').notNull(),
    departmentId: uuid('department_id'),
    route: text('route').notNull(),
    mode: text('mode').notNull(),
    reference: text('reference').notNull(),
    paidOn: date('paid_on').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    taxablePaise: paise('taxable_paise')
      .notNull()
      .default(sql`0`),
    nonTaxablePaise: paise('non_taxable_paise')
      .notNull()
      .default(sql`0`),
    /** The payroll run that paid it, for the salary route. */
    payrollRunId: uuid('payroll_run_id'),
    paidBy: uuid('paid_by'),
    ...timestamps(),
  },
  (t) => [
    unique('expense_payments_claim_uq').on(t.claimId),
    index('expense_payments_date_idx').on(t.orgId, t.paidOn),
    check('expense_payments_route_ck', sql`${t.route} in (${list(EXPENSE_ROUTES)})`),
    check('expense_payments_mode_ck', sql`${t.mode} in (${list(EXPENSE_PAY_MODES)})`),
    check('expense_payments_amount_ck', sql`${t.amountPaise} >= 0`),
    orgIsolation(t.orgId),
  ],
);

/** Which payroll run holds a claim to be paid with salary (re-written on every compute of the run). */
export const expensePayrollLinks = pgTable(
  'expense_payroll_links',
  {
    id: id(),
    orgId: orgRef(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => expenseClaims.id),
    runId: uuid('run_id').notNull(),
    personId: personRef(),
    ...timestamps(),
  },
  (t) => [
    unique('expense_payroll_links_claim_uq').on(t.claimId),
    index('expense_payroll_links_run_idx').on(t.orgId, t.runId),
    orgIsolation(t.orgId),
  ],
);

/** The printable voucher of a claim: queued, then made by the worker as a core document. */
export const expenseVouchers = pgTable(
  'expense_vouchers',
  {
    id: id(),
    orgId: orgRef(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => expenseClaims.id),
    personId: personRef(),
    legalEntityId: uuid('legal_entity_id').notNull(),
    departmentId: uuid('department_id'),
    state: text('state').notNull().default('queued'),
    /** The claim's status when this voucher was asked for (the voucher shows it). */
    documentId: uuid('document_id'),
    error: text('error'),
    requestedBy: uuid('requested_by'),
    generatedAt: timestamp('generated_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    unique('expense_vouchers_claim_uq').on(t.claimId),
    check('expense_vouchers_state_ck', sql`${t.state} in (${list(EXPENSE_VOUCHER_STATES)})`),
    orgIsolation(t.orgId),
  ],
);

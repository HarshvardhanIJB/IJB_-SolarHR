import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { payAssignments } from './compensation';
import { departments, legalEntities, orgs } from './org';
import { employments, people } from './org-structure';
import { payrollRuns } from './payroll-run';

/*
 * Pay revisions, loans and salary advances, increment cycles (WP-38).
 *
 * A pay revision is a normal pay assignment (WP-30) with a row here that adds what a revision needs:
 * where the new pay sits in the grade band, the reason it is outside it, the revision it corrects and
 * the state of its letter. Pay itself stays in `pay_assignments` (sealed); nothing here holds a salary
 * figure. A wrong revision is corrected by a new one; rows are never edited or deleted.
 *
 * A loan has a schedule of instalments that add up to the principal. Payroll takes what is due through
 * the run's input-source seam; what a locked run took is appended to `loan_recoveries` (never changed).
 * Early closure, pause and write-off are `loan_changes`, each approved by a separate user.
 *
 * An increment cycle has a budget and a date; managers propose a percentage per person, HR approves
 * many at once, and each approval makes the pay revision. Increases are sealed like pay.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const personRef = () =>
  uuid('person_id')
    .notNull()
    .references(() => people.id);
const employmentRef = () =>
  uuid('employment_id')
    .notNull()
    .references(() => employments.id);
const scopeColumns = () => ({
  legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
  departmentId: uuid('department_id').references(() => departments.id),
});

// ------------------------------------------------------------------------------------ revisions

export const payRevisions = pgTable(
  'pay_revisions',
  {
    id: id(),
    orgId: orgRef(),
    employmentId: employmentRef(),
    personId: personRef(),
    ...scopeColumns(),
    /** The pending (later active) pay assignment this revision is. One revision per assignment. */
    assignmentId: uuid('assignment_id')
      .notNull()
      .references(() => payAssignments.id),
    /** The assignment in force when it was proposed (for the letter's "from"). */
    previousAssignmentId: uuid('previous_assignment_id').references(() => payAssignments.id),
    effectiveFrom: date('effective_from').notNull(),
    /** within | below | above | none (no band for the grade on that date). */
    bandState: text('band_state').notNull(),
    /** Why the pay is outside the grade band; required exactly when `bandState` is below or above. */
    exceptionNote: text('exception_note'),
    /** The earlier revision this one corrects. */
    correctsRevisionId: uuid('corrects_revision_id').references((): AnyPgColumn => payRevisions.id),
    /** The increment-cycle item that produced it, when it came from a cycle. */
    incrementItemId: uuid('increment_item_id'),
    /** waiting_approval | queued | waiting_for_template | ready | acknowledged | failed | none */
    letterStatus: text('letter_status').notNull().default('waiting_approval'),
    letterDocumentId: uuid('letter_document_id'),
    letterSigningRequestId: uuid('letter_signing_request_id'),
    letterAt: timestamp('letter_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('pay_revisions_assignment_uq').on(t.assignmentId),
    index('pay_revisions_employment_idx').on(t.employmentId, t.effectiveFrom),
    index('pay_revisions_letter_idx').on(t.letterStatus),
    check(
      'pay_revisions_band_ck',
      sql`${t.bandState} in ('within', 'below', 'above', 'none')
        and ((${t.bandState} in ('below', 'above')) = (${t.exceptionNote} is not null))`,
    ),
    orgIsolation(t.orgId),
  ],
);

// ---------------------------------------------------------------------------------------- loans

export const loanStatus = pgEnum('loan_status', [
  'requested',
  'approved',
  'disbursed',
  'repaying',
  'closed',
  'rejected',
  'withdrawn',
]);

export const loans = pgTable(
  'loans',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    employmentId: employmentRef(),
    ...scopeColumns(),
    /** Shown to people: LN-<first eight of the id, upper case>. */
    serial: text('serial').notNull(),
    /** loan | advance */
    kind: text('kind').notNull(),
    purpose: text('purpose').notNull(),
    principalPaise: bigint('principal_paise', { mode: 'bigint' }).notNull(),
    instalmentCount: integer('instalment_count').notNull(),
    /** First day of the month of the first instalment. */
    startMonth: date('start_month').notNull(),
    status: loanStatus('status').notNull().default('requested'),
    /** repaid | early | written_off, once closed. */
    closeReason: text('close_reason'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    approvedBy: uuid('approved_by'),
    /**
     * Everyone who had a hand in the approval: maker, submitter, each approver and, where one acted
     * for another, both. None of them may pay the loan out.
     */
    approvalPartyIds: jsonb('approval_party_ids').$type<string[]>(),
    disbursedOn: date('disbursed_on'),
    disbursedBy: uuid('disbursed_by'),
    disbursementReference: text('disbursement_reference'),
    closedOn: date('closed_on'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('loans_serial_uq').on(t.orgId, t.serial),
    index('loans_person_idx').on(t.personId, t.status),
    check('loans_principal_ck', sql`${t.principalPaise} > 0`),
    check('loans_count_ck', sql`${t.instalmentCount} between 1 and 120`),
    check('loans_kind_ck', sql`${t.kind} in ('loan', 'advance')`),
    check('loans_start_ck', sql`extract(day from ${t.startMonth}) = 1`),
    orgIsolation(t.orgId),
  ],
);

export const loanInstalments = pgTable(
  'loan_instalments',
  {
    id: id(),
    orgId: orgRef(),
    loanId: uuid('loan_id')
      .notNull()
      .references(() => loans.id),
    no: integer('no').notNull(),
    /** First day of the month the instalment falls due (moves only by an approved pause). */
    dueMonth: date('due_month').notNull(),
    amountPaise: bigint('amount_paise', { mode: 'bigint' }).notNull(),
    /** scheduled | recovered | short | cancelled */
    status: text('status').notNull().default('scheduled'),
    /** The locked run that asked for it (set once, never changed). */
    runId: uuid('run_id').references(() => payrollRuns.id),
    recoveredPaise: bigint('recovered_paise', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    /** Asked but not taken for want of net pay or room under the cap; payroll carries it forward. */
    carriedPaise: bigint('carried_paise', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    /** Why payroll carried it: DEDUCTION_CAP | NET_PAY_INSUFFICIENT | NEGATIVE_NET. */
    carriedReason: text('carried_reason'),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('loan_instalments_no_uq').on(t.loanId, t.no),
    index('loan_instalments_due_idx').on(t.orgId, t.status, t.dueMonth),
    check('loan_instalments_amount_ck', sql`${t.amountPaise} > 0`),
    check(
      'loan_instalments_status_ck',
      sql`${t.status} in ('scheduled', 'recovered', 'short', 'cancelled')`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Append-only ledger of every rupee that reduced what is owed: taken by a run, repaid early, written off. */
export const loanRecoveries = pgTable(
  'loan_recoveries',
  {
    id: id(),
    orgId: orgRef(),
    loanId: uuid('loan_id')
      .notNull()
      .references(() => loans.id),
    instalmentId: uuid('instalment_id').references(() => loanInstalments.id),
    runId: uuid('run_id').references(() => payrollRuns.id),
    /** instalment | carried | early_closure | write_off */
    kind: text('kind').notNull(),
    amountPaise: bigint('amount_paise', { mode: 'bigint' }).notNull(),
    onDate: date('on_date').notNull(),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('loan_recoveries_loan_idx').on(t.loanId, t.onDate),
    // A run takes from one instalment once, however often anything is tried again.
    uniqueIndex('loan_recoveries_run_uq')
      .on(t.runId, t.instalmentId, t.kind)
      .where(sql`${t.runId} is not null`),
    check('loan_recoveries_amount_ck', sql`${t.amountPaise} > 0`),
    check(
      'loan_recoveries_kind_ck',
      sql`${t.kind} in ('instalment', 'carried', 'early_closure', 'write_off')`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const loanChanges = pgTable(
  'loan_changes',
  {
    id: id(),
    orgId: orgRef(),
    loanId: uuid('loan_id')
      .notNull()
      .references(() => loans.id),
    /** pause | early_closure | write_off */
    kind: text('kind').notNull(),
    /** Months the schedule moves (pause only). */
    months: integer('months'),
    reason: text('reason').notNull(),
    /** Early closure: how the balance was repaid (cash, transfer, cheque reference). */
    reference: text('reference'),
    /** pending | approved | rejected | withdrawn */
    status: text('status').notNull().default('pending'),
    /** What was owed when it was asked (early closure and write-off): approval refuses if it moved. */
    askedPaise: bigint('asked_paise', { mode: 'bigint' }),
    /** The balance settled, set when approved (early closure and write-off). */
    settledPaise: bigint('settled_paise', { mode: 'bigint' }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('loan_changes_loan_idx').on(t.loanId),
    uniqueIndex('loan_changes_pending_uq')
      .on(t.loanId)
      .where(sql`${t.status} = 'pending'`),
    check('loan_changes_kind_ck', sql`${t.kind} in ('pause', 'early_closure', 'write_off')`),
    check(
      'loan_changes_status_ck',
      sql`${t.status} in ('pending', 'approved', 'rejected', 'withdrawn')`,
    ),
    check('loan_changes_months_ck', sql`(${t.kind} = 'pause') = (${t.months} is not null)`),
    orgIsolation(t.orgId),
  ],
);

// -------------------------------------------------------------------------------- increments

export const incrementCycles = pgTable(
  'increment_cycles',
  {
    id: id(),
    orgId: orgRef(),
    name: text('name').notNull(),
    /** The date every revision of the cycle takes effect. */
    effectiveFrom: date('effective_from').notNull(),
    /** Most the cycle may add to annual pay, in paise. */
    budgetPaise: bigint('budget_paise', { mode: 'bigint' }).notNull(),
    /** open | closed */
    status: text('status').notNull().default('open'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('increment_cycles_name_uq').on(t.orgId, t.name),
    check('increment_cycles_budget_ck', sql`${t.budgetPaise} >= 0`),
    check('increment_cycles_status_ck', sql`${t.status} in ('open', 'closed')`),
    orgIsolation(t.orgId),
  ],
);

export const incrementItems = pgTable(
  'increment_items',
  {
    id: id(),
    orgId: orgRef(),
    cycleId: uuid('cycle_id')
      .notNull()
      .references(() => incrementCycles.id),
    employmentId: employmentRef(),
    personId: personRef(),
    ...scopeColumns(),
    /** Proposed rise in basis points of annual pay (800 = 8 %). */
    basisPoints: integer('basis_points').notNull(),
    /**
     * Sealed (kind salary): the annual pay the percentage was worked on, the annual pay proposed,
     * and the rise. Approval refuses when the pay in force is no longer the one worked on.
     */
    baseAnnualEnc: text('base_annual_enc').notNull(),
    proposedAnnualEnc: text('proposed_annual_enc').notNull(),
    increaseEnc: text('increase_enc').notNull(),
    note: text('note'),
    /** The proposed pay is outside the grade band: it takes a reason and one more approval. */
    outOfBand: boolean('out_of_band').notNull().default(false),
    exceptionNote: text('exception_note'),
    /** pending | applied | rejected | withdrawn */
    status: text('status').notNull().default('pending'),
    revisionId: uuid('revision_id').references(() => payRevisions.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('increment_items_cycle_idx').on(t.cycleId, t.status),
    uniqueIndex('increment_items_open_uq')
      .on(t.cycleId, t.employmentId)
      .where(sql`${t.status} in ('pending', 'applied')`),
    check('increment_items_bp_ck', sql`${t.basisPoints} between 0 and 10000`),
    check(
      'increment_items_status_ck',
      sql`${t.status} in ('pending', 'applied', 'rejected', 'withdrawn')`,
    ),
    orgIsolation(t.orgId),
  ],
);

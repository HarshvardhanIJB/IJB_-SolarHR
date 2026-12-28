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
import { payrollRuns } from './payroll-run';

/*
 * What a locked payroll run produces (WP-34): payslips, the salary register, the bank payout files
 * with payment status, the accounting journal and the cost reports. Everything about one person's pay
 * is sealed text (never a plain column); plain columns hold ids, dates, states, counts and keyed
 * digests. Generated figures never change after they are written: the guards in the migration refuse
 * it, even for the table owner.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const OUTPUT_STATUS_VALUES = ['queued', 'running', 'ready', 'failed'] as const;
export const SLIP_STATUS_VALUES = ['queued', 'ready', 'failed'] as const;
export const OUTPUT_FILE_KIND_VALUES = [
  'register_xlsx',
  'register_pdf',
  'journal_xlsx',
  'journal_tally',
  'journal_csv',
  'payment_tally',
  'payment_csv',
  'settlement_tally',
  'settlement_csv',
] as const;
export const BANK_FILE_STATUS_VALUES = ['generated', 'released', 'void'] as const;
export const PAYMENT_STATUS_VALUES = [
  'prepared',
  'sent',
  'paid',
  'failed',
  'returned',
  'void',
] as const;

/** One row per locked run: whether its register and slips have been made. */
export const payrollOutputs = pgTable(
  'payroll_outputs',
  {
    id: id(),
    orgId: orgRef(),
    runId: uuid('run_id')
      .notNull()
      .references(() => payrollRuns.id),
    status: text('status').notNull().default('queued'),
    /** Stable code of why the last generation failed (no text, no amount). */
    errorCode: text('error_code'),
    peopleCount: integer('people_count').notNull().default(0),
    generatedAt: timestamp('generated_at', { withTimezone: true }),
    /** The run was paid after the slips were made: slips of released holds are now due. */
    slipsPending: boolean('slips_pending').notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    unique('payroll_outputs_run_uq').on(t.runId),
    index('payroll_outputs_status_idx').on(t.orgId, t.status),
    check('payroll_outputs_status_ck', sql`${t.status} in (${list(OUTPUT_STATUS_VALUES)})`),
    orgIsolation(t.orgId),
  ],
);

/** One person of a locked run as the register shows it. `rowEnc` is sealed JSON (lines, totals, days). */
export const payrollRegisterRows = pgTable(
  'payroll_register_rows',
  {
    id: id(),
    orgId: orgRef(),
    runId: uuid('run_id')
      .notNull()
      .references(() => payrollRuns.id),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id),
    employmentId: uuid('employment_id').notNull(),
    state: text('state').notNull(),
    mode: text('mode').notNull(),
    /** The seat's dimensions on the last day of the period (plain ids; no amount). */
    departmentId: uuid('department_id'),
    costCentreId: uuid('cost_centre_id'),
    gradeId: uuid('grade_id'),
    legalEntityId: uuid('legal_entity_id'),
    locationId: uuid('location_id'),
    rowEnc: text('row_enc').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('payroll_register_rows_uq').on(t.runId, t.personId),
    index('payroll_register_rows_run_idx').on(t.orgId, t.runId),
    check('payroll_register_rows_state_ck', sql`${t.state} in ('included', 'held')`),
    orgIsolation(t.orgId),
  ],
);

/**
 * A person's payslip for a run. `dataEnc` is the sealed assembled slip; the PDF is a core document.
 * A run gives a person at most two: the slip of what the run pays for its own period, and the slip of
 * held pay it releases (`releasedFromRunId`, the run the pay was held in, whose period the slip is for).
 */
export const payrollPayslips = pgTable(
  'payroll_payslips',
  {
    id: id(),
    orgId: orgRef(),
    runId: uuid('run_id')
      .notNull()
      .references(() => payrollRuns.id),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id),
    /** For a slip of released held pay: the run the pay was held in. Null for the run's own pay. */
    releasedFromRunId: uuid('released_from_run_id').references(() => payrollRuns.id),
    /** The person's login when the slip was made (the employee sees slips by this id). */
    userId: uuid('user_id'),
    legalEntityId: uuid('legal_entity_id').notNull(),
    kind: text('kind').notNull(),
    periodFrom: date('period_from').notNull(),
    periodTo: date('period_to').notNull(),
    lockedAt: timestamp('locked_at', { withTimezone: true }).notNull(),
    status: text('status').notNull().default('queued'),
    layoutVersion: integer('layout_version').notNull(),
    /** The company layout the file was drawn with; null for the product's own. */
    documentLayoutId: uuid('document_layout_id'),
    dataEnc: text('data_enc').notNull(),
    documentId: uuid('document_id'),
    errorCode: text('error_code'),
    readyAt: timestamp('ready_at', { withTimezone: true }),
    notifiedAt: timestamp('notified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('payroll_payslips_uq').on(t.runId, t.personId, t.releasedFromRunId).nullsNotDistinct(),
    index('payroll_payslips_user_idx').on(t.orgId, t.userId, t.periodFrom),
    index('payroll_payslips_status_idx').on(t.orgId, t.status),
    check('payroll_payslips_status_ck', sql`${t.status} in (${list(SLIP_STATUS_VALUES)})`),
    orgIsolation(t.orgId),
  ],
);

/** A generated file of a run: register (Excel, PDF) and journal (Excel, Tally). Counts only in `summary`. */
export const payrollOutputFiles = pgTable(
  'payroll_output_files',
  {
    id: id(),
    orgId: orgRef(),
    runId: uuid('run_id')
      .notNull()
      .references(() => payrollRuns.id),
    kind: text('kind').notNull(),
    documentId: uuid('document_id').notNull(),
    summary: jsonb('summary')
      .$type<Record<string, string | number>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    ...makers(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('payroll_output_files_run_idx').on(t.orgId, t.runId, t.kind),
    check('payroll_output_files_kind_ck', sql`${t.kind} in (${list(OUTPUT_FILE_KIND_VALUES)})`),
    orgIsolation(t.orgId),
  ],
);

/** A bank's file layout: data, not code (see the module's layout schema). */
export const payrollBankLayouts = pgTable(
  'payroll_bank_layouts',
  {
    id: id(),
    orgId: orgRef(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    definition: jsonb('definition').$type<Record<string, unknown>>().notNull(),
    version: integer('version').notNull().default(1),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [unique('payroll_bank_layouts_key_uq').on(t.orgId, t.key), orgIsolation(t.orgId)],
);

/** One bank file of a run (a debit account, a layout, a batch). The file is a restricted core document. */
export const payrollBankFiles = pgTable(
  'payroll_bank_files',
  {
    id: id(),
    orgId: orgRef(),
    runId: uuid('run_id')
      .notNull()
      .references(() => payrollRuns.id),
    layoutId: uuid('layout_id')
      .notNull()
      .references(() => payrollBankLayouts.id),
    /** The layout as it was when the file was made. */
    layoutSnapshot: jsonb('layout_snapshot').$type<Record<string, unknown>>().notNull(),
    debitAccountId: uuid('debit_account_id').notNull(),
    batchNo: integer('batch_no').notNull(),
    part: integer('part').notNull().default(1),
    kind: text('kind').notNull().default('original'),
    status: text('status').notNull().default('generated'),
    personCount: integer('person_count').notNull(),
    totalEnc: text('total_enc').notNull(),
    controlHash: text('control_hash').notNull(),
    fileSha256: text('file_sha256').notNull(),
    documentId: uuid('document_id').notNull(),
    valueDate: date('value_date').notNull(),
    madeBy: uuid('made_by').notNull(),
    madeAt: timestamp('made_at', { withTimezone: true }).notNull().defaultNow(),
    releasedBy: uuid('released_by'),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    voidReason: text('void_reason'),
    ...timestamps(),
  },
  (t) => [
    unique('payroll_bank_files_batch_uq').on(t.runId, t.batchNo, t.part),
    index('payroll_bank_files_run_idx').on(t.orgId, t.runId),
    check('payroll_bank_files_status_ck', sql`${t.status} in (${list(BANK_FILE_STATUS_VALUES)})`),
    check('payroll_bank_files_kind_ck', sql`${t.kind} in ('original', 'reissue')`),
    check(
      'payroll_bank_files_release_ck',
      sql`${t.status} <> 'released' or (${t.releasedBy} is not null and ${t.releasedBy} <> ${t.madeBy})`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** One payment to one person in one file (an attempt). The amount is sealed. */
export const payrollPayments = pgTable(
  'payroll_payments',
  {
    id: id(),
    orgId: orgRef(),
    runId: uuid('run_id')
      .notNull()
      .references(() => payrollRuns.id),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id),
    bankFileId: uuid('bank_file_id')
      .notNull()
      .references(() => payrollBankFiles.id),
    reference: text('reference').notNull(),
    amountEnc: text('amount_enc').notNull(),
    /** The person's bank account row the money went to (an id; no number). */
    bankAccountId: uuid('bank_account_id').notNull(),
    attempt: integer('attempt').notNull().default(1),
    status: text('status').notNull().default('prepared'),
    reason: text('reason'),
    statusDate: date('status_date'),
    bankReference: text('bank_reference'),
    ...timestamps(),
  },
  (t) => [
    unique('payroll_payments_attempt_uq').on(t.runId, t.personId, t.attempt),
    uniqueIndex('payroll_payments_ref_uq').on(t.orgId, t.reference),
    index('payroll_payments_file_idx').on(t.orgId, t.bankFileId),
    check('payroll_payments_status_ck', sql`${t.status} in (${list(PAYMENT_STATUS_VALUES)})`),
    orgIsolation(t.orgId),
  ],
);

/** Every change of a payment's status: append-only. */
export const payrollPaymentEvents = pgTable(
  'payroll_payment_events',
  {
    id: id(),
    orgId: orgRef(),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payrollPayments.id),
    status: text('status').notNull(),
    reason: text('reason'),
    eventDate: date('event_date'),
    source: text('source').notNull(),
    actorId: uuid('actor_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('payroll_payment_events_idx').on(t.orgId, t.paymentId, t.createdAt),
    check('payroll_payment_events_source_ck', sql`${t.source} in ('system', 'manual', 'import')`),
    orgIsolation(t.orgId),
  ],
);

/** Pay line code to ledger name, effective-dated. A change is a new row; nothing is overwritten. */
export const payrollLedgerMappings = pgTable(
  'payroll_ledger_mappings',
  {
    id: id(),
    orgId: orgRef(),
    key: text('key').notNull(),
    /** The words for the key when it was mapped (the screens show these, never the key). */
    label: text('label'),
    ledgerName: text('ledger_name').notNull(),
    splitDepartment: boolean('split_department').notNull().default(false),
    splitCostCentre: boolean('split_cost_centre').notNull().default(false),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('payroll_ledger_mappings_uq').on(t.orgId, t.key, t.effectiveFrom),
    index('payroll_ledger_mappings_key_idx').on(t.orgId, t.key, t.effectiveFrom),
    check(
      'payroll_ledger_mappings_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Organisation-level settings of the outputs: the smallest group a cost report may show. */
/** Days a leaver can sign in to read released held pay's slip, until an organisation sets its own. */
export const RELEASE_ACCESS_DAYS_DEFAULT = 14;

export const payrollOutputSettings = pgTable(
  'payroll_output_settings',
  {
    id: id(),
    orgId: orgRef(),
    costMinGroup: integer('cost_min_group').notNull(),
    /**
     * Held pay released to someone who has left: for how many days, from the day its payslip is
     * ready, they can sign in to read it at least.
     */
    releaseAccessDays: integer('release_access_days')
      .notNull()
      .default(RELEASE_ACCESS_DAYS_DEFAULT),
    /** The company name inside Tally, by legal entity id; absent: the entity's name is written. */
    tallyCompanies: jsonb('tally_companies')
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** What a journal's cost centre is: as each ledger is mapped, the department, or the site. */
    journalCostBasis: text('journal_cost_basis').notNull().default('as_mapped'),
    /** Whether a final settlement is posted inside the run's journal or as its own voucher. */
    settlementPosting: text('settlement_posting').notNull().default('with_run'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('payroll_output_settings_org_uq').on(t.orgId),
    check('payroll_output_settings_min_ck', sql`${t.costMinGroup} between 1 and 50`),
    check(
      'payroll_output_settings_release_access_ck',
      sql`${t.releaseAccessDays} between 1 and 90`,
    ),
    check(
      'payroll_output_settings_cost_basis_ck',
      sql`${t.journalCostBasis} in ('as_mapped', 'department', 'site')`,
    ),
    check(
      'payroll_output_settings_settlement_ck',
      sql`${t.settlementPosting} in ('with_run', 'separate')`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const DOCUMENT_LAYOUT_VALUES = ['payslip', 'register', 'settlement'] as const;
export const DOCUMENT_LAYOUT_STATUS_VALUES = [
  'pending',
  'approved',
  'rejected',
  'withdrawn',
] as const;

/**
 * A company's own layout of the payslip, the salary register or the settlement statement, as data,
 * from a date. One person proposes it and another approves it; a version is never edited (the
 * guard in the migration), a new one is proposed instead.
 */
export const payrollDocumentLayouts = pgTable(
  'payroll_document_layouts',
  {
    id: id(),
    orgId: orgRef(),
    document: text('document').notNull(),
    /** Null: every legal entity that has none of its own. */
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    effectiveFrom: date('effective_from').notNull(),
    layout: jsonb('layout').$type<Record<string, unknown>>().notNull(),
    note: text('note'),
    status: text('status').notNull().default('pending'),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('payroll_document_layouts_idx').on(t.orgId, t.document, t.status, t.effectiveFrom),
    check(
      'payroll_document_layouts_document_ck',
      sql`${t.document} in (${list(DOCUMENT_LAYOUT_VALUES)})`,
    ),
    check(
      'payroll_document_layouts_status_ck',
      sql`${t.status} in (${list(DOCUMENT_LAYOUT_STATUS_VALUES)})`,
    ),
    orgIsolation(t.orgId),
  ],
);

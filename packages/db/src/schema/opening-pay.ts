import { sql } from 'drizzle-orm';
import {
  bigint,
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
 * Opening pay and tax figures at go-live: what a person was paid, and what was deducted, in the
 * months of a tax year before this product paid them. Held per person, legal entity (its TAN) and
 * tax year, as versions: an approved version is never edited (migration guards), a correction is a
 * new one approved again, and the pay run reads the latest approved one. Every amount is sealed; the
 * months covered are not. A statement that there was no earlier pay this year is a version with no
 * figures. Beyond org isolation, restrictive policies (hand-written in the migration) show a record
 * only to payroll at its scope; a pay calculation reads through two functions that check the caller.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const OPENING_PAY_KINDS = ['figures', 'no_earlier_pay'] as const;
export const OPENING_PAY_BATCH_STATUSES = [
  'dry_run_errors',
  'dry_run_clean',
  'awaiting_approval',
  'committed',
  'rejected',
] as const;
export const OPENING_PAY_RECORD_STATUSES = ['pending', 'approved', 'rejected'] as const;

/** How far a figure may differ from the salary on record before the approver is told. */
export const openingPaySettings = pgTable(
  'opening_pay_settings',
  {
    id: id(),
    orgId: orgRef(),
    tolerancePercent: integer('tolerance_percent').notNull().default(5),
    /** A difference of less than this is never flagged, in paise. */
    toleranceFloorPaise: bigint('tolerance_floor_paise', { mode: 'bigint' })
      .notNull()
      .default(sql`10000`),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('opening_pay_settings_org_uq').on(t.orgId),
    check('opening_pay_settings_percent_ck', sql`${t.tolerancePercent} between 0 and 100`),
    check('opening_pay_settings_floor_ck', sql`${t.toleranceFloorPaise} >= 0`),
    orgIsolation(t.orgId),
  ],
);

export interface OpeningPayIssue {
  severity: 'error' | 'warning';
  row: number;
  column?: string;
  code: string;
  message: string;
}

/** One uploaded file, or one set of "no earlier pay" statements: what a second person approves. */
export const openingPayBatches = pgTable(
  'opening_pay_batches',
  {
    id: id(),
    orgId: orgRef(),
    /** The income_tax pack's label of the tax year ("2026-27"), with its first and last day. */
    taxYear: text('tax_year').notNull(),
    taxYearStart: date('tax_year_start').notNull(),
    taxYearEnd: date('tax_year_end').notNull(),
    kind: text('kind', { enum: OPENING_PAY_KINDS }).notNull(),
    status: text('status', { enum: OPENING_PAY_BATCH_STATUSES }).notNull(),
    /** Null for statements made on screen. */
    fileName: text('file_name'),
    fileSha256: text('file_sha256'),
    rowCount: integer('row_count').notNull().default(0),
    peopleCount: integer('people_count').notNull().default(0),
    /** Row problems of the dry run. No amount is ever in a message. */
    issues: jsonb('issues').$type<OpeningPayIssue[]>().notNull().default([]),
    /** Why: asked for a statement, optional for a file. */
    note: text('note'),
    /**
     * What the approver typed from the returns already filed, per legal entity and quarter, beside
     * the totals brought in at that time. Sealed: these are sums of pay and tax.
     */
    returnCheckEnc: text('return_check_enc'),
    approvalRequestId: uuid('approval_request_id'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    approvedBy: uuid('approved_by'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('opening_pay_batches_org_idx').on(t.orgId, t.createdAt),
    check('opening_pay_batches_kind_ck', sql`${t.kind} in (${list(OPENING_PAY_KINDS)})`),
    check(
      'opening_pay_batches_status_ck',
      sql`${t.status} in (${list(OPENING_PAY_BATCH_STATUSES)})`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** One person's figures, or statement, for one legal entity and tax year, as one version. */
export const openingPayRecords = pgTable(
  'opening_pay_records',
  {
    id: id(),
    orgId: orgRef(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => openingPayBatches.id),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id),
    legalEntityId: uuid('legal_entity_id')
      .notNull()
      .references(() => legalEntities.id),
    taxYear: text('tax_year').notNull(),
    kind: text('kind', { enum: OPENING_PAY_KINDS }).notNull(),
    status: text('status', { enum: OPENING_PAY_RECORD_STATUSES }).notNull(),
    /** Set when approved: 1, 2, … per person, entity and year. */
    versionNo: integer('version_no'),
    /** The months the figures cover, as YYYY-MM; empty for a statement. */
    months: jsonb('months').$type<string[]>().notNull().default([]),
    /** Months of the version this one replaces that were taken out on purpose, each with why. */
    removals: jsonb('removals').$type<{ month: string; reason: string }[]>().notNull().default([]),
    /** The month rows with their amounts, sealed; null for a statement. */
    dataEnc: text('data_enc'),
    approvedBy: uuid('approved_by'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('opening_pay_records_batch_uq').on(t.batchId, t.personId, t.legalEntityId),
    uniqueIndex('opening_pay_records_version_uq')
      .on(t.orgId, t.personId, t.legalEntityId, t.taxYear, t.versionNo)
      .where(sql`${t.versionNo} is not null`),
    index('opening_pay_records_person_idx').on(t.orgId, t.personId, t.taxYear),
    check('opening_pay_records_kind_ck', sql`${t.kind} in (${list(OPENING_PAY_KINDS)})`),
    check(
      'opening_pay_records_status_ck',
      sql`${t.status} in (${list(OPENING_PAY_RECORD_STATUSES)})`,
    ),
    check('opening_pay_records_data_ck', sql`(${t.kind} = 'figures') = (${t.dataEnc} is not null)`),
    orgIsolation(t.orgId),
  ],
);

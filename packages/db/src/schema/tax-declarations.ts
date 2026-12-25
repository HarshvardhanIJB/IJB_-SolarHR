import { sql } from 'drizzle-orm';
import {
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
import { documents } from './documents';
import { orgs } from './org';
import { people } from './org-structure';

/*
 * The yearly tax declaration (TAX-01, TAX-02 and the declaration parts of TAX-04). One declaration
 * per person and tax year, kept as versions: a submitted version is never edited (migration guards),
 * a change is a new version and the pay run reads the latest submitted one. Amounts are sealed.
 * Proofs are documents attached per item; verification decisions are append-only and made by
 * someone else. Which heads, limits and rent rules exist comes from the income_tax rule pack, never
 * from these tables. A declaration shows rent, loans, insurance, medical spending and donations:
 * beyond org isolation, restrictive policies (hand-written in the migration) show these rows only to
 * the person, a payroll verifier, or the pay engine.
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

export const TAX_WINDOW_STATUSES = ['pending', 'active', 'rejected', 'superseded'] as const;
export const TAX_DECLARATION_STATUSES = ['draft', 'submitted'] as const;
export const TAX_REGIMES = ['new', 'old'] as const;
export const TAX_PROOF_OUTCOMES = ['accepted', 'rejected'] as const;
export const TAX_REOPEN_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'used',
] as const;

/** One row per organisation: settings that are not tied to a year. */
export const taxDeclarationSettings = pgTable(
  'tax_declaration_settings',
  {
    id: id(),
    orgId: orgRef(),
    /** How long a joiner may declare after their joining date, in days. */
    joinerDays: integer('joiner_days').notNull().default(30),
    /** Onboarding tax head key to the pack's deduction head it prefills (data, not statute). */
    onboardingHeads: jsonb('onboarding_heads')
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('tax_declaration_settings_org_uq').on(t.orgId),
    check('tax_declaration_settings_days_ck', sql`${t.joinerDays} between 0 and 366`),
    orgIsolation(t.orgId),
  ],
);

/**
 * The dates of one tax year. A change is a new row approved by another user (it moves the cut-off,
 * and so the tax every run deducts); the approved one is `active`.
 */
export const taxWindows = pgTable(
  'tax_windows',
  {
    id: id(),
    orgId: orgRef(),
    /** The pack's tax-year label, e.g. 2026-27, with its first and last day. */
    taxYear: text('tax_year').notNull(),
    yearStart: date('year_start').notNull(),
    yearEnd: date('year_end').notNull(),
    declareOpens: date('declare_opens').notNull(),
    declareCloses: date('declare_closes').notNull(),
    proofOpens: date('proof_opens').notNull(),
    proofCloses: date('proof_closes').notNull(),
    /** First day of the pay month from which a run counts verified amounts only. */
    verifiedOnlyFrom: date('verified_only_from').notNull(),
    status: text('status').notNull().default('pending'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('tax_windows_active_uq')
      .on(t.orgId, t.taxYear)
      .where(sql`${t.status} = 'active'`),
    uniqueIndex('tax_windows_pending_uq')
      .on(t.orgId, t.taxYear)
      .where(sql`${t.status} = 'pending'`),
    check('tax_windows_status_ck', sql`${t.status} in (${list(TAX_WINDOW_STATUSES)})`),
    check('tax_windows_declare_ck', sql`${t.declareOpens} <= ${t.declareCloses}`),
    check('tax_windows_proof_ck', sql`${t.proofOpens} <= ${t.proofCloses}`),
    check(
      'tax_windows_cutoff_ck',
      sql`extract(day from ${t.verifiedOnlyFrom}) = 1 and ${t.verifiedOnlyFrom} between ${t.yearStart} and ${t.yearEnd}`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const taxDeclarations = pgTable(
  'tax_declarations',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    taxYear: text('tax_year').notNull(),
    versionNo: integer('version_no').notNull(),
    status: text('status').notNull().default('draft'),
    /** Null until the person chooses: the pack's default applies. */
    regime: text('regime'),
    /** Sealed JSON of the declared amounts, rent and earlier employer. */
    dataEnc: text('data_enc'),
    /** The approved reopening this version used to change a locked regime. */
    reopenId: uuid('reopen_id'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    submittedBy: uuid('submitted_by'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('tax_declarations_version_uq').on(t.orgId, t.personId, t.taxYear, t.versionNo),
    uniqueIndex('tax_declarations_draft_uq')
      .on(t.orgId, t.personId, t.taxYear)
      .where(sql`${t.status} = 'draft'`),
    index('tax_declarations_year_idx').on(t.orgId, t.taxYear, t.status),
    check('tax_declarations_status_ck', sql`${t.status} in (${list(TAX_DECLARATION_STATUSES)})`),
    check(
      'tax_declarations_regime_ck',
      sql`${t.regime} is null or ${t.regime} in (${list(TAX_REGIMES)})`,
    ),
    check(
      'tax_declarations_submitted_ck',
      sql`(${t.status} = 'submitted') = (${t.submittedAt} is not null)`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const taxProofs = pgTable(
  'tax_proofs',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    taxYear: text('tax_year').notNull(),
    /** A deduction head, `self_occupied_interest`, `previous_employer` or `rent:<from>:<to>:<city>`. */
    itemKey: text('item_key').notNull(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id),
    uploadedBy: uuid('uploaded_by').notNull(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    unique('tax_proofs_document_uq').on(t.orgId, t.documentId),
    index('tax_proofs_person_idx').on(t.orgId, t.personId, t.taxYear),
    orgIsolation(t.orgId),
  ],
);

export const taxProofDecisions = pgTable(
  'tax_proof_decisions',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    taxYear: text('tax_year').notNull(),
    itemKey: text('item_key').notNull(),
    /** 1, 2, 3 … per item: the highest is in force. */
    decisionNo: integer('decision_no').notNull(),
    outcome: text('outcome').notNull(),
    /** Sealed accepted amount (paise); null when rejected. */
    amountEnc: text('amount_enc'),
    /** Why it was rejected: the employee sees it. */
    reason: text('reason'),
    /** The proofs that were looked at. */
    proofIds: jsonb('proof_ids').$type<string[]>().notNull().default([]),
    decidedBy: uuid('decided_by').notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('tax_proof_decisions_no_uq').on(t.orgId, t.personId, t.taxYear, t.itemKey, t.decisionNo),
    check('tax_proof_decisions_outcome_ck', sql`${t.outcome} in (${list(TAX_PROOF_OUTCOMES)})`),
    check(
      'tax_proof_decisions_shape_ck',
      sql`(${t.outcome} = 'accepted' and ${t.amountEnc} is not null) or (${t.outcome} = 'rejected' and ${t.reason} is not null and ${t.amountEnc} is null)`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Payroll's request to let one person change a locked regime, approved by another user. */
export const taxRegimeReopens = pgTable(
  'tax_regime_reopens',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    taxYear: text('tax_year').notNull(),
    reason: text('reason').notNull(),
    requestedBy: uuid('requested_by').notNull(),
    status: text('status').notNull().default('pending'),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('tax_regime_reopens_open_uq')
      .on(t.orgId, t.personId, t.taxYear)
      .where(sql`${t.status} in ('pending', 'approved')`),
    check('tax_regime_reopens_status_ck', sql`${t.status} in (${list(TAX_REOPEN_STATUSES)})`),
    orgIsolation(t.orgId),
  ],
);

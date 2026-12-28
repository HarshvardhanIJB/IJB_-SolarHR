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
import { legalEntities } from './org';
import { people } from './org-structure';

/*
 * Statutory filings and the compliance calendar (WP-36). A filing is one obligation of one legal
 * entity (and one state where the law is by state) for one month. Its members and amounts are sealed
 * text (identifiers and wages never sit in a plain column); plain columns hold ids, dates, states,
 * counts and digests. A file's layout is data. Recording that a filing was filed or paid is a money
 * record that a second person confirms (the database refuses a confirmation by its recorder).
 * Registrations (PF, ESI, PT, LWF numbers) are read from core's `legal_entity_registrations`.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const entityRef = () =>
  uuid('legal_entity_id')
    .notNull()
    .references(() => legalEntities.id);
const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const OBLIGATION_KIND_VALUES = [
  'pf',
  'esi',
  'pt',
  'lwf',
  'tds_deposit',
  'tds_quarterly',
] as const;
export const FILING_STATUS_VALUES = ['open', 'prepared', 'filed', 'paid'] as const;
export const LAYOUT_KIND_VALUES = ['pf_ecr', 'esi_sheet', 'pt_statement', 'lwf_statement'] as const;
export const CHALLAN_STATUS_VALUES = ['pending', 'confirmed', 'rejected', 'withdrawn'] as const;
export const REGISTER_KIND_VALUES = [
  'wage',
  'attendance',
  'deductions',
  'leave',
  'overtime',
] as const;

/** One obligation for one entity (and state) for one period month. Made on demand; due dates are read from the packs. */
export const statutoryObligations = pgTable(
  'statutory_obligations',
  {
    id: id(),
    orgId: orgRef(),
    legalEntityId: entityRef(),
    kind: text('kind').notNull(),
    /** Two-letter state code for professional tax and labour welfare fund, else null. */
    stateCode: text('state_code'),
    /** First day of the month the obligation is for. */
    periodFrom: date('period_from').notNull(),
    /** A named owner for this obligation only (overrides the entity's owner). */
    ownerType: text('owner_type'),
    ownerRef: text('owner_ref'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('statutory_obligations_uq').on(
      t.orgId,
      t.legalEntityId,
      t.kind,
      sql`coalesce(${t.stateCode}, '')`,
      t.periodFrom,
    ),
    index('statutory_obligations_entity_idx').on(t.orgId, t.legalEntityId, t.periodFrom),
    check('statutory_obligations_kind_ck', sql`${t.kind} in (${list(OBLIGATION_KIND_VALUES)})`),
    check(
      'statutory_obligations_owner_ck',
      sql`(${t.ownerType} is null and ${t.ownerRef} is null) or (${t.ownerType} in ('role', 'user') and ${t.ownerRef} is not null)`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** A filing built from locked runs. `payloadEnc` holds the sealed members, amounts and problems. */
export const statutoryFilings = pgTable(
  'statutory_filings',
  {
    id: id(),
    orgId: orgRef(),
    obligationId: uuid('obligation_id')
      .notNull()
      .references(() => statutoryObligations.id),
    legalEntityId: entityRef(),
    kind: text('kind').notNull(),
    stateCode: text('state_code'),
    periodFrom: date('period_from').notNull(),
    periodTo: date('period_to').notNull(),
    status: text('status').notNull().default('open'),
    memberCount: integer('member_count').notNull().default(0),
    payloadEnc: text('payload_enc'),
    totalsEnc: text('totals_enc'),
    /** Digest of the totals and member count (never an identifier), kept in audit entries. */
    payloadHash: text('payload_hash'),
    preparedBy: uuid('prepared_by'),
    preparedAt: timestamp('prepared_at', { withTimezone: true }),
    filedBy: uuid('filed_by'),
    filedAt: timestamp('filed_at', { withTimezone: true }),
    paidBy: uuid('paid_by'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('statutory_filings_obligation_uq').on(t.obligationId),
    index('statutory_filings_entity_idx').on(t.orgId, t.legalEntityId, t.periodFrom),
    check('statutory_filings_kind_ck', sql`${t.kind} in ('pf', 'esi', 'pt', 'lwf')`),
    check('statutory_filings_status_ck', sql`${t.status} in (${list(FILING_STATUS_VALUES)})`),
    check(
      'statutory_filings_prepared_ck',
      sql`${t.status} = 'open' or (${t.payloadEnc} is not null and ${t.totalsEnc} is not null)`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** The locked runs a filing was prepared from, and how each was treated. */
export const statutoryFilingRuns = pgTable(
  'statutory_filing_runs',
  {
    id: id(),
    orgId: orgRef(),
    filingId: uuid('filing_id')
      .notNull()
      .references(() => statutoryFilings.id),
    runId: uuid('run_id').notNull(),
    runKind: text('run_kind').notNull(),
    /** included in the file | listed only (shown with its treatment, not in the file). */
    treatment: text('treatment').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('statutory_filing_runs_uq').on(t.filingId, t.runId),
    check('statutory_filing_runs_treatment_ck', sql`${t.treatment} in ('included', 'listed')`),
    orgIsolation(t.orgId),
  ],
);

/** A file layout (data): versioned and effective-dated, marked unverified until a consultant confirms it. */
export const statutoryLayouts = pgTable(
  'statutory_layouts',
  {
    id: id(),
    orgId: orgRef(),
    key: text('key').notNull(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    /** For state statements; null = applies to any state. */
    stateCode: text('state_code'),
    version: integer('version').notNull().default(1),
    definition: jsonb('definition').$type<Record<string, unknown>>().notNull(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    verified: boolean('verified').notNull().default(false),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('statutory_layouts_key_version_uq').on(t.orgId, t.key, t.version),
    check('statutory_layouts_kind_ck', sql`${t.kind} in (${list(LAYOUT_KIND_VALUES)})`),
    check(
      'statutory_layouts_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** One generated return file of a filing. The file is a restricted core document (identifiers and wages). */
export const statutoryFilingFiles = pgTable(
  'statutory_filing_files',
  {
    id: id(),
    orgId: orgRef(),
    filingId: uuid('filing_id')
      .notNull()
      .references(() => statutoryFilings.id),
    layoutId: uuid('layout_id')
      .notNull()
      .references(() => statutoryLayouts.id),
    layoutSnapshot: jsonb('layout_snapshot').$type<Record<string, unknown>>().notNull(),
    layoutVersion: integer('layout_version').notNull(),
    documentId: uuid('document_id').notNull(),
    fileName: text('file_name').notNull(),
    fileSha256: text('file_sha256').notNull(),
    /** Digest over the file's counts and totals, for comparison with the portal's acknowledgement. */
    controlHash: text('control_hash').notNull(),
    memberCount: integer('member_count').notNull(),
    totalsEnc: text('totals_enc').notNull(),
    /** generated | void (the filing was prepared again). */
    status: text('status').notNull().default('generated'),
    madeBy: uuid('made_by').notNull(),
    madeAt: timestamp('made_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('statutory_filing_files_filing_idx').on(t.orgId, t.filingId),
    check('statutory_filing_files_status_ck', sql`${t.status} in ('generated', 'void')`),
    orgIsolation(t.orgId),
  ],
);

/**
 * A record that an obligation was filed or paid, with the challan or acknowledgement. A money record:
 * pending until a second person confirms it; the recorder can never be the confirmer.
 */
export const statutoryChallans = pgTable(
  'statutory_challans',
  {
    id: id(),
    orgId: orgRef(),
    obligationId: uuid('obligation_id')
      .notNull()
      .references(() => statutoryObligations.id),
    legalEntityId: entityRef(),
    /** filed | paid */
    kind: text('kind').notNull(),
    eventDate: date('event_date').notNull(),
    /** Challan, CRN or acknowledgement number as the portal or bank shows it. */
    referenceNo: text('reference_no').notNull(),
    bankReference: text('bank_reference'),
    /** Paise paid (kind paid) or acknowledged. */
    amountPaise: bigint('amount_paise', { mode: 'bigint' }),
    /** Paise the filing said was due when this was recorded (null for TDS entries). */
    dueAmountPaise: bigint('due_amount_paise', { mode: 'bigint' }),
    differenceReason: text('difference_reason'),
    proofDocumentId: uuid('proof_document_id'),
    status: text('status').notNull().default('pending'),
    recordedBy: uuid('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionComment: text('decision_comment'),
    ...timestamps(),
  },
  (t) => [
    index('statutory_challans_obligation_idx').on(t.orgId, t.obligationId),
    // One live record per obligation and kind: a rejected or withdrawn one may be recorded again.
    uniqueIndex('statutory_challans_live_uq')
      .on(t.obligationId, t.kind)
      .where(sql`${t.status} in ('pending', 'confirmed')`),
    check('statutory_challans_kind_ck', sql`${t.kind} in ('filed', 'paid')`),
    check('statutory_challans_status_ck', sql`${t.status} in (${list(CHALLAN_STATUS_VALUES)})`),
    check(
      'statutory_challans_paid_amount_ck',
      sql`${t.kind} <> 'paid' or ${t.amountPaise} is not null`,
    ),
    // The person who recorded it cannot be the one who confirmed it.
    check(
      'statutory_challans_confirmer_ck',
      sql`${t.status} <> 'confirmed' or (${t.decidedBy} is not null and ${t.decidedBy} <> ${t.recordedBy})`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Who owns an entity's obligations: a role or a named person; `kind` null = every kind. */
export const statutoryOwners = pgTable(
  'statutory_owners',
  {
    id: id(),
    orgId: orgRef(),
    legalEntityId: entityRef(),
    kind: text('kind'),
    ownerType: text('owner_type').notNull(),
    ownerRef: text('owner_ref').notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('statutory_owners_uq').on(t.orgId, t.legalEntityId, sql`coalesce(${t.kind}, '')`),
    check('statutory_owners_type_ck', sql`${t.ownerType} in ('role', 'user')`),
    orgIsolation(t.orgId),
  ],
);

/** The organisation's calendar settings: reminder lead days and the fallback role. One row per organisation. */
export const statutorySettings = pgTable(
  'statutory_settings',
  {
    id: id(),
    orgId: orgRef(),
    leadDays: jsonb('lead_days')
      .$type<number[]>()
      .notNull()
      .default(sql`'[7, 3, 1]'::jsonb`),
    dueSoonDays: integer('due_soon_days').notNull().default(7),
    fallbackRoleKey: text('fallback_role_key').notNull().default('hr_admin'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('statutory_settings_org_uq').on(t.orgId),
    check('statutory_settings_due_soon_ck', sql`${t.dueSoonDays} between 0 and 60`),
    orgIsolation(t.orgId),
  ],
);

/** A reminder that was sent (or skipped because a closer one superseded it): the job's memory, so it fires once. */
export const statutoryReminders = pgTable(
  'statutory_reminders',
  {
    id: id(),
    orgId: orgRef(),
    obligationId: uuid('obligation_id')
      .notNull()
      .references(() => statutoryObligations.id),
    /** Days before the due date; 0 = the due date itself (and overdue). */
    leadDays: integer('lead_days').notNull(),
    tier: text('tier').notNull(),
    recipientUserId: uuid('recipient_user_id').notNull(),
    outcome: text('outcome').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('statutory_reminders_uq').on(t.obligationId, t.leadDays, t.tier, t.recipientUserId),
    check('statutory_reminders_tier_ck', sql`${t.tier} in ('owner', 'fallback')`),
    check('statutory_reminders_outcome_ck', sql`${t.outcome} in ('sent', 'skipped')`),
    orgIsolation(t.orgId),
  ],
);

/** A register's format: data, per kind and (optionally) state; unverified until a consultant confirms it. */
export const statutoryRegisterTemplates = pgTable(
  'statutory_register_templates',
  {
    id: id(),
    orgId: orgRef(),
    key: text('key').notNull(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    stateCode: text('state_code'),
    version: integer('version').notNull().default(1),
    definition: jsonb('definition').$type<Record<string, unknown>>().notNull(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    verified: boolean('verified').notNull().default(false),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('statutory_register_templates_uq').on(t.orgId, t.key, t.version),
    check(
      'statutory_register_templates_kind_ck',
      sql`${t.kind} in (${list(REGISTER_KIND_VALUES)})`,
    ),
    orgIsolation(t.orgId),
  ],
);

/**
 * A register made for one entity and month (Excel or PDF), a restricted core document. An Excel file is
 * made at once; a PDF is queued and drawn by the worker (the web process has no PDF renderer).
 */
export const statutoryRegisterFiles = pgTable(
  'statutory_register_files',
  {
    id: id(),
    orgId: orgRef(),
    legalEntityId: entityRef(),
    kind: text('kind').notNull(),
    month: date('month').notNull(),
    templateId: uuid('template_id')
      .notNull()
      .references(() => statutoryRegisterTemplates.id),
    templateVersion: integer('template_version').notNull(),
    format: text('format').notNull(),
    status: text('status').notNull().default('queued'),
    errorCode: text('error_code'),
    documentId: uuid('document_id'),
    fileSha256: text('file_sha256'),
    rowCount: integer('row_count'),
    madeBy: uuid('made_by').notNull(),
    madeAt: timestamp('made_at', { withTimezone: true }).notNull().defaultNow(),
    readyAt: timestamp('ready_at', { withTimezone: true }),
  },
  (t) => [
    index('statutory_register_files_entity_idx').on(t.orgId, t.legalEntityId, t.month),
    index('statutory_register_files_status_idx').on(t.orgId, t.status),
    check('statutory_register_files_kind_ck', sql`${t.kind} in (${list(REGISTER_KIND_VALUES)})`),
    check('statutory_register_files_format_ck', sql`${t.format} in ('xlsx', 'pdf')`),
    check('statutory_register_files_status_ck', sql`${t.status} in ('queued', 'ready', 'failed')`),
    check(
      'statutory_register_files_ready_ck',
      sql`${t.status} <> 'ready' or ${t.documentId} is not null`,
    ),
    orgIsolation(t.orgId),
  ],
);

/**
 * The layout of a company's monthly muster: header, parameter block, legend, columns and totals, as
 * data. A change is a new version; a version is never edited (migration guard).
 */
export const statutoryMusterLayouts = pgTable(
  'statutory_muster_layouts',
  {
    id: id(),
    orgId: orgRef(),
    key: text('key').notNull(),
    version: integer('version').notNull(),
    name: text('name').notNull(),
    definition: jsonb('definition').$type<Record<string, unknown>>().notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('statutory_muster_layouts_org_key_version_uq').on(t.orgId, t.key, t.version),
    orgIsolation(t.orgId),
  ],
);

/** Free values a company keeps per person per cycle for its muster (remarks, owner, and so on). */
export const statutoryMusterNotes = pgTable(
  'statutory_muster_notes',
  {
    id: id(),
    orgId: orgRef(),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id),
    cycleFrom: date('cycle_from').notNull(),
    field: text('field').notNull(),
    value: text('value').notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('statutory_muster_notes_uq').on(t.orgId, t.personId, t.cycleFrom, t.field),
    orgIsolation(t.orgId),
  ],
);

/**
 * A muster that was asked for: the table as it was when asked (so the PDF drawn later is the same
 * one), and the file made from it.
 */
export const statutoryMusterFiles = pgTable(
  'statutory_muster_files',
  {
    id: id(),
    orgId: orgRef(),
    legalEntityId: entityRef(),
    periodFrom: date('period_from').notNull(),
    periodTo: date('period_to').notNull(),
    layoutId: uuid('layout_id')
      .notNull()
      .references(() => statutoryMusterLayouts.id),
    layoutVersion: integer('layout_version').notNull(),
    provisional: boolean('provisional').notNull(),
    format: text('format').notNull(),
    status: text('status').notNull().default('queued'),
    errorCode: text('error_code'),
    document: jsonb('document').$type<Record<string, unknown>>().notNull(),
    documentId: uuid('document_id'),
    fileSha256: text('file_sha256'),
    rowCount: integer('row_count').notNull(),
    /** Whose rows are in the file: only someone who may see all of them may open it. */
    personIds: uuid('person_ids').array().notNull(),
    madeBy: uuid('made_by').notNull(),
    madeAt: timestamp('made_at', { withTimezone: true }).notNull().defaultNow(),
    readyAt: timestamp('ready_at', { withTimezone: true }),
  },
  (t) => [
    index('statutory_muster_files_entity_idx').on(t.orgId, t.legalEntityId, t.periodFrom),
    index('statutory_muster_files_status_idx').on(t.orgId, t.status),
    check('statutory_muster_files_format_ck', sql`${t.format} in ('xlsx', 'pdf')`),
    check('statutory_muster_files_status_ck', sql`${t.status} in ('queued', 'ready', 'failed')`),
    check(
      'statutory_muster_files_ready_ck',
      sql`${t.status} <> 'ready' or ${t.documentId} is not null`,
    ),
    orgIsolation(t.orgId),
  ],
);

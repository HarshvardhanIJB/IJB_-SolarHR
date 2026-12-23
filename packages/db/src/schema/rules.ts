import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { orgs } from './org';

/*
 * Rule packs in the database (WP-06). The engine (`@solarhr/rules`) defines what a pack and a
 * version are; these tables are its storage, one copy per org:
 *
 *   rule_packs              pack definitions (the shape: fields and their kinds)
 *   rule_versions           effective-dated, scoped versions: the values are the engine's JSON
 *   rule_field_provenance   per-field source, confidence and verification state
 *   rule_pins               the version ids a calculation used, so it can be replayed
 *   rule_revisions          one counter per org that moves whenever the approved set changes
 *
 * Versions are never deleted: a draft that is abandoned and a version that is replaced are retired.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);

export const ruleVersionStatus = pgEnum('rule_version_status', ['draft', 'approved', 'retired']);

/** Where a draft is in the approval path. Only `none`, `sent_back` and `rejected` can be edited. */
export const ruleSubmissionState = pgEnum('rule_submission_state', [
  'none',
  'pending',
  'sent_back',
  'rejected',
]);

export const ruleVerification = pgEnum('rule_verification', ['unverified', 'verified']);

export const rulePacks = pgTable(
  'rule_packs',
  {
    id: id(),
    orgId: orgRef(),
    key: text('key').notNull(),
    label: text('label').notNull(),
    description: text('description'),
    regimeAware: boolean('regime_aware').notNull(),
    /** The engine's PackDefinition (fields and their kinds). */
    definition: jsonb('definition').notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [unique('rule_packs_org_key_uq').on(t.orgId, t.key), orgIsolation(t.orgId)],
);

export const ruleVersions = pgTable(
  'rule_versions',
  {
    id: id(),
    orgId: orgRef(),
    /** The engine's version id (`pf.IN.2026-09-17`): what pins and bundle files refer to. */
    versionKey: text('version_key').notNull(),
    /** Pack key, or `<key>:regime` for a regime selector. */
    packKey: text('pack_key').notNull(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    scopeCountry: text('scope_country').notNull(),
    scopeState: text('scope_state'),
    scopeEntity: text('scope_entity'),
    scopeGrade: text('scope_grade'),
    /** `old_act` / `new_code`, only on versions of regime-aware packs. */
    regime: text('regime'),
    status: ruleVersionStatus('status').notNull().default('draft'),
    /** True when every field is verified. Set only by the sign-off service. */
    verified: boolean('verified').notNull().default(false),
    source: text('source').notNull().default(''),
    changeNote: text('change_note').notNull().default(''),
    /** The engine's `values` (field name → typed value). */
    values: jsonb('values').notNull(),
    /** Draft only: where it is in the approval path. */
    submission: ruleSubmissionState('submission').notNull().default('none'),
    /** Where the version came from: `seed`, `edit`, `excel`, `bundle`. */
    origin: text('origin').notNull().default('edit'),
    /** The version this one was copied from or corrects. */
    basedOnId: uuid('based_on_id'),
    /** True when approving this version retires the one it is based on (a correction). */
    replacesBase: boolean('replaces_base').notNull().default(false),
    approvedBy: uuid('approved_by'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    approvalRequestId: uuid('approval_request_id'),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('rule_versions_org_key_uq').on(t.orgId, t.versionKey),
    index('rule_versions_pack_idx').on(t.orgId, t.packKey, t.effectiveFrom),
    index('rule_versions_status_idx').on(t.orgId, t.status),
    check(
      'rule_versions_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/**
 * Source, confidence and sign-off of each field of each version. `entered_by` is the person who
 * entered or last changed the value (null for seed data): they cannot verify it.
 */
export const ruleFieldProvenance = pgTable(
  'rule_field_provenance',
  {
    id: id(),
    orgId: orgRef(),
    versionId: uuid('version_id')
      .notNull()
      .references(() => ruleVersions.id),
    field: text('field').notNull(),
    /** Source references (title, url, kind, accessed). */
    sources: jsonb('sources')
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** assumed | secondary_only | primary_confirmed */
    confidence: text('confidence').notNull().default('assumed'),
    /** What the reviewer must confirm. */
    review: text('review').notNull().default(''),
    note: text('note'),
    verification: ruleVerification('verification').notNull().default('unverified'),
    verifiedBy: uuid('verified_by'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    verificationNote: text('verification_note'),
    /**
     * A shipped (seed) value on a site that requires verified rules is verified by two different
     * people: the first is recorded here and the field stays unverified until the second.
     */
    firstVerifiedBy: uuid('first_verified_by'),
    firstVerifiedAt: timestamp('first_verified_at', { withTimezone: true }),
    enteredBy: uuid('entered_by'),
    enteredAt: timestamp('entered_at', { withTimezone: true }),
    /** SHA-256 of the field's value: a changed value starts unverified again. */
    valueHash: text('value_hash').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('rule_field_provenance_uq').on(t.versionId, t.field),
    index('rule_field_provenance_org_idx').on(t.orgId, t.verification),
    orgIsolation(t.orgId),
  ],
);

/**
 * The versions a calculation used (a payroll run, a tax computation). Append-only: a pin is
 * evidence of what applied, and an effective date cannot move earlier than a pinned period.
 */
export const rulePins = pgTable(
  'rule_pins',
  {
    id: id(),
    orgId: orgRef(),
    /** What recorded it, for example `payroll.run`. */
    refType: text('ref_type').notNull(),
    refId: text('ref_id').notNull(),
    label: text('label').notNull().default(''),
    /** Engine version ids (`rule_versions.version_key`). */
    versionKeys: jsonb('version_keys').notNull(),
    /** The period the calculation covered (inclusive). */
    periodFrom: date('period_from').notNull(),
    periodTo: date('period_to').notNull(),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('rule_pins_ref_uq').on(t.orgId, t.refType, t.refId),
    check('rule_pins_period_ck', sql`${t.periodTo} >= ${t.periodFrom}`),
    orgIsolation(t.orgId),
  ],
);

/** Moves whenever the set of approved or retired versions changes; readers cache by it. */
export const ruleRevisions = pgTable(
  'rule_revisions',
  {
    orgId: orgRef().primaryKey(),
    revision: bigint('revision', { mode: 'number' }).notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [orgIsolation(t.orgId)],
);

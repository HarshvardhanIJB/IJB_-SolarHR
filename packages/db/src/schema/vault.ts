import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { orgs } from './org';
import { employmentType } from './people';

/*
 * The vault: what makes the documents the product holds ready for an audit or a dispute. Which
 * signature methods count, legal holds, what a person's file should contain, and the bundles
 * exported from it. The migration that creates these also creates the view `document_persons`, the
 * function `document_is_held`, the trigger that refuses a purge under a hold and the guards below.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);

/**
 * A proposed change of which signature methods count. The latest approved row is the policy; with
 * none, all three count. One person proposes, another approves. A signature already given is never
 * touched by a later change.
 */
export const signaturePolicyChanges = pgTable(
  'signature_policy_changes',
  {
    id: id(),
    orgId: orgRef(),
    typedAccepted: boolean('typed_accepted').notNull(),
    drawnAccepted: boolean('drawn_accepted').notNull(),
    paperAccepted: boolean('paper_accepted').notNull(),
    /** pending | approved | rejected | withdrawn */
    status: text('status').notNull().default('pending'),
    reason: text('reason').notNull(),
    approvalRequestId: uuid('approval_request_id'),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('signature_policy_changes_status_idx').on(t.orgId, t.status, t.decidedAt),
    uniqueIndex('signature_policy_changes_open_uq')
      .on(t.orgId)
      .where(sql`${t.status} = 'pending'`),
    check(
      'signature_policy_changes_status_ck',
      sql`${t.status} in ('pending', 'approved', 'rejected', 'withdrawn')`,
    ),
    // Offers, letters and handovers can only be signed on screen.
    check('signature_policy_changes_online_ck', sql`${t.typedAccepted} or ${t.drawnAccepted}`),
    check(
      'signature_policy_changes_second_ck',
      sql`${t.status} <> 'approved' or (${t.decidedBy} is not null and ${t.decidedBy} is distinct from ${t.createdBy})`,
    ),
    orgIsolation(t.orgId),
  ],
);

/**
 * A legal hold on a person, a case or one document. While it stands (not released) nothing it
 * covers is offered for purging, purged or deleted. Releasing it takes a second user.
 */
export const legalHolds = pgTable(
  'legal_holds',
  {
    id: id(),
    orgId: orgRef(),
    /** person | document | onboarding_case | exit_case */
    targetKind: text('target_kind').notNull(),
    targetId: uuid('target_id').notNull(),
    /** Whom it is about, as person ids: they never see it, whatever they may otherwise do. */
    personIds: uuid('person_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** Users who are parties to a held case (who raised an exit): they never release it. */
    partyUserIds: uuid('party_user_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** For the overview per legal entity; null for a record with none. */
    legalEntityId: uuid('legal_entity_id'),
    /** A name for lists: the person, the case, or the document's title. */
    label: text('label').notNull(),
    reason: text('reason').notNull(),
    placedBy: uuid('placed_by').notNull(),
    placedAt: timestamp('placed_at', { withTimezone: true }).notNull().defaultNow(),
    /** none | pending */
    releaseStatus: text('release_status').notNull().default('none'),
    releaseReason: text('release_reason'),
    releaseRequestedBy: uuid('release_requested_by'),
    releaseRequestedAt: timestamp('release_requested_at', { withTimezone: true }),
    releaseApprovalId: uuid('release_approval_id'),
    releasedBy: uuid('released_by'),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    index('legal_holds_target_idx').on(t.orgId, t.targetKind, t.targetId),
    index('legal_holds_open_idx')
      .on(t.orgId)
      .where(sql`${t.releasedAt} is null`),
    check(
      'legal_holds_kind_ck',
      sql`${t.targetKind} in ('person', 'document', 'onboarding_case', 'exit_case')`,
    ),
    check('legal_holds_release_status_ck', sql`${t.releaseStatus} in ('none', 'pending')`),
    check(
      'legal_holds_second_ck',
      sql`${t.releasedAt} is null or (${t.releasedBy} is not null and ${t.releaseRequestedBy} is not null and ${t.releasedBy} <> ${t.releaseRequestedBy})`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** One thing a company expects in the file of every person of one kind of employment. */
export const fileChecklistItems = pgTable(
  'file_checklist_items',
  {
    id: id(),
    orgId: orgRef(),
    employmentType: employmentType('employment_type').notNull(),
    label: text('label').notNull(),
    /** document_type | onboarding_item | onboarding_form */
    sourceKind: text('source_kind')
      .$type<'document_type' | 'onboarding_item' | 'onboarding_form'>()
      .notNull(),
    /** A document type key, an onboarding item key or a form kind. */
    sourceKey: text('source_key').notNull(),
    needsSignature: boolean('needs_signature').notNull().default(false),
    needsVerification: boolean('needs_verification').notNull().default(false),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('file_checklist_items_uq').on(t.orgId, t.employmentType, t.sourceKind, t.sourceKey),
    orgIsolation(t.orgId),
  ],
);

export interface VaultExportFile {
  path: string;
  sha256: string;
  sizeBytes: number;
  documentId: string | null;
  part: number;
}

export interface VaultExportManifest {
  files: VaultExportFile[];
  /** Records held that the requester could not open, counted by group. Never titles. */
  omitted: Record<string, number>;
  /** Approved files that were gone or made again before the bundle was made. */
  gone: number;
  signatures: number;
  /** The requester's rights when it was made: a change to them retires the bundle. */
  rights: string;
}

export interface VaultPlannedFile {
  documentId: string;
  group: string;
  title: string;
  typeName: string;
  /** Removed from the file, still held. */
  removed: boolean;
  versions: { id: string; versionNo: number; sha256: string }[];
}

/** The list drawn up when the export is asked for: what the second user approves. */
export interface VaultExportPlan {
  at: string;
  files: VaultPlannedFile[];
  /** Left out of a masked export because it carries numbers in full. */
  withheld: { title: string; typeName: string; group: string; sha256: string[] }[];
  /** Held but not openable by the requester, by group. */
  omitted: Record<string, number>;
}

export interface VaultExportPart {
  documentId: string;
  fileName: string;
  sha256: string;
  sizeBytes: number;
}

/**
 * A bundle asked for: one person's file, or one period's statutory records of a legal entity. A
 * second user approves every one; the worker then makes it with the requester's rights as they are
 * at that moment, and it is removed when it expires.
 */
export const vaultExports = pgTable(
  'vault_exports',
  {
    id: id(),
    orgId: orgRef(),
    /** person | period */
    kind: text('kind').notNull(),
    personId: uuid('person_id'),
    legalEntityId: uuid('legal_entity_id'),
    periodFrom: date('period_from'),
    periodTo: date('period_to'),
    /** Identifiers printed in full in the index, where the requester may reveal them. */
    inFull: boolean('in_full').notNull().default(false),
    reason: text('reason').notNull(),
    plan: jsonb('plan').$type<VaultExportPlan>().notNull(),
    /** A name for lists: the person, or the entity and the months. */
    label: text('label').notNull(),
    /** pending | approved | running | ready | failed | rejected | withdrawn | expired */
    status: text('status').notNull().default('pending'),
    requestedBy: uuid('requested_by').notNull(),
    approvalRequestId: uuid('approval_request_id'),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    readyAt: timestamp('ready_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    errorCode: text('error_code'),
    manifest: jsonb('manifest').$type<VaultExportManifest>(),
    parts: jsonb('parts').$type<VaultExportPart[]>(),
    ...timestamps(),
  },
  (t) => [
    index('vault_exports_status_idx').on(t.orgId, t.status),
    index('vault_exports_requester_idx').on(t.orgId, t.requestedBy),
    check('vault_exports_kind_ck', sql`${t.kind} in ('person', 'period')`),
    check(
      'vault_exports_status_ck',
      sql`${t.status} in ('pending', 'approved', 'running', 'ready', 'failed', 'rejected', 'withdrawn', 'expired')`,
    ),
    check(
      'vault_exports_target_ck',
      sql`(${t.kind} = 'person' and ${t.personId} is not null) or (${t.kind} = 'period' and ${t.legalEntityId} is not null and ${t.periodFrom} is not null and ${t.periodTo} is not null)`,
    ),
    check(
      'vault_exports_second_ck',
      sql`${t.status} in ('pending', 'rejected', 'withdrawn') or (${t.decidedBy} is not null and ${t.decidedBy} <> ${t.requestedBy})`,
    ),
    orgIsolation(t.orgId),
  ],
);

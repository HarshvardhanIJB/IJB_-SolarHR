import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { orgs } from './org';

/*
 * Document store (CORE-08, WP-04). Files live in S3-compatible storage; these tables hold the
 * metadata. A document has immutable versions: a new upload is a new version, nothing is
 * overwritten. Document types are data per org (allowed media types, size, expiry, retention,
 * sensitivity, consent). Migration 0008 adds the guards (append-only versions, purge rules).
 */

/** Per-org document type: what may be stored, how long, who may read it. */
export const documentTypes = pgTable(
  'document_types',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    key: text('key').notNull(),
    name: text('name').notNull(),
    allowedMediaTypes: text('allowed_media_types').array().notNull(),
    maxSizeBytes: integer('max_size_bytes').notNull(),
    /** True when documents of this type carry an `expires_on` date. */
    expires: boolean('expires').notNull().default(false),
    /** Days before expiry at which a reminder goes out (each lead time fires once). */
    reminderLeadDays: integer('reminder_lead_days')
      .array()
      .notNull()
      .default(sql`'{}'::integer[]`),
    /** Days after creation (or the supplied start) a document is kept; null keeps it indefinitely. */
    retentionDays: integer('retention_days'),
    /** Identity-document class: needs `documents.sensitive.read` and every view is audited. */
    sensitive: boolean('sensitive').notNull().default(false),
    /** Permission also required (in scope) to read documents of this type, on top of the base read. */
    readPermission: text('read_permission'),
    consentRequired: boolean('consent_required').notNull().default(false),
    consentPurpose: text('consent_purpose'),
    /** Version of the consent text in force; a consent recorded for another version does not count. */
    consentTextVersion: text('consent_text_version'),
    active: boolean('active').notNull().default(true),
    /** The product itself files documents under this type (shipped as reference data): it is never removed. */
    shipped: boolean('shipped').notNull().default(false),
    ...makers(),
    ...timestamps(),
  },
  (t) => [unique('document_types_org_key_uq').on(t.orgId, t.key), orgIsolation(t.orgId)],
);

export const documentStatus = pgEnum('document_status', [
  'active',
  'deleted',
  'purge_due',
  'purged',
]);

/** One logical document. Its content is in `document_versions`. */
export const documents = pgTable(
  'documents',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    documentTypeId: uuid('document_type_id')
      .notNull()
      .references(() => documentTypes.id),
    /** The record this document belongs to, e.g. `recruitment.candidate` / uuid. */
    ownerEntityType: text('owner_entity_type').notNull(),
    ownerEntityId: uuid('owner_entity_id').notNull(),
    /** The person the document is about (self scope and consent attach here). */
    subjectUserId: uuid('subject_user_id'),
    /** Scope columns copied from the owner record by the caller. */
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    title: text('title').notNull(),
    status: documentStatus('status').notNull().default('active'),
    currentVersionId: uuid('current_version_id'),
    expiresOn: date('expires_on'),
    retentionUntil: date('retention_until'),
    /** A subject's request to correct this personal document, open until resolved. */
    correctionRequestedAt: timestamp('correction_requested_at', { withTimezone: true }),
    correctionRequestedBy: uuid('correction_requested_by'),
    correctionNote: text('correction_note'),
    purgeMarkedAt: timestamp('purge_marked_at', { withTimezone: true }),
    purgedAt: timestamp('purged_at', { withTimezone: true }),
    purgedBy: uuid('purged_by'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('documents_owner_idx').on(t.orgId, t.ownerEntityType, t.ownerEntityId),
    index('documents_subject_idx').on(t.orgId, t.subjectUserId),
    index('documents_expiry_idx')
      .on(t.orgId, t.expiresOn)
      .where(sql`${t.expiresOn} is not null`),
    index('documents_retention_idx')
      .on(t.orgId, t.retentionUntil)
      .where(sql`${t.retentionUntil} is not null`),
    orgIsolation(t.orgId),
  ],
);

export const documentVersionSource = pgEnum('document_version_source', [
  'upload',
  'generated',
  'signed',
]);
export const scanStatus = pgEnum('document_scan_status', ['not_scanned', 'clean', 'infected']);

/** Immutable content record. Only `purged_at` may change, once (migration 0008). */
export const documentVersions = pgTable(
  'document_versions',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id),
    versionNo: integer('version_no').notNull(),
    /** Object-storage key. Never sent to a client. */
    storageKey: text('storage_key').notNull(),
    fileName: text('file_name').notNull(),
    mediaType: text('media_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    /** Hex SHA-256 of the content, verified on every read. */
    sha256: text('sha256').notNull(),
    source: documentVersionSource('source').notNull().default('upload'),
    scanStatus: scanStatus('scan_status').notNull().default('not_scanned'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    purgedAt: timestamp('purged_at', { withTimezone: true }),
  },
  (t) => [
    unique('document_versions_doc_no_uq').on(t.documentId, t.versionNo),
    index('document_versions_doc_idx').on(t.documentId),
    // The same file claimed twice is looked for by its hash.
    index('document_versions_sha_idx').on(t.orgId, t.sha256),
    orgIsolation(t.orgId),
  ],
);

export const uploadIntentStatus = pgEnum('document_upload_status', [
  'pending',
  'completed',
  'rejected',
  'expired',
]);

/** A signed upload URL that was issued; completed after the server has checked the object. */
export const documentUploadIntents = pgTable(
  'document_upload_intents',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    documentTypeId: uuid('document_type_id')
      .notNull()
      .references(() => documentTypes.id),
    /** Set when the upload adds a version to an existing document. */
    documentId: uuid('document_id'),
    /** Pre-generated ids so the object key is final before the upload. */
    newDocumentId: uuid('new_document_id').notNull(),
    versionId: uuid('version_id').notNull(),
    storageKey: text('storage_key').notNull(),
    ownerEntityType: text('owner_entity_type').notNull(),
    ownerEntityId: uuid('owner_entity_id').notNull(),
    subjectUserId: uuid('subject_user_id'),
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    title: text('title').notNull(),
    fileName: text('file_name').notNull(),
    declaredMediaType: text('declared_media_type').notNull(),
    declaredSizeBytes: integer('declared_size_bytes').notNull(),
    expiresOn: date('expires_on'),
    status: uploadIntentStatus('status').notNull().default('pending'),
    rejectionCode: text('rejection_code'),
    requestedBy: uuid('requested_by').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (t) => [index('document_upload_intents_status_idx').on(t.orgId, t.status), orgIsolation(t.orgId)],
);

/** What a person agreed to when a personal document was collected. */
export const documentConsents = pgTable(
  'document_consents',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    subjectUserId: uuid('subject_user_id').notNull(),
    documentTypeId: uuid('document_type_id')
      .notNull()
      .references(() => documentTypes.id),
    purpose: text('purpose').notNull(),
    textVersion: text('text_version').notNull(),
    /** Hash of the exact text shown, so a later edit of the wording cannot rewrite history. */
    textSha256: text('text_sha256').notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }).notNull(),
    /** Who recorded it (the person themselves, or HR on their behalf). */
    recordedBy: uuid('recorded_by').notNull(),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    index('document_consents_subject_idx').on(t.orgId, t.subjectUserId, t.documentTypeId),
    orgIsolation(t.orgId),
  ],
);

export const documentReminderKind = pgEnum('document_reminder_kind', ['lead', 'expired']);

/** One row per reminder sent; the unique key makes the expiry job idempotent. */
export const documentReminders = pgTable(
  'document_reminders',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id),
    kind: documentReminderKind('kind').notNull(),
    /** Lead time in days (0 for `expired`). */
    leadDays: integer('lead_days').notNull(),
    /** The expiry date the reminder was for: a renewed document gets fresh reminders. */
    forExpiryOn: date('for_expiry_on').notNull(),
    /** False when the lead time was already passed by a tighter one and only recorded. */
    notified: boolean('notified').notNull().default(true),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('document_reminders_once_uq').on(t.documentId, t.kind, t.leadDays, t.forExpiryOn),
    orgIsolation(t.orgId),
  ],
);

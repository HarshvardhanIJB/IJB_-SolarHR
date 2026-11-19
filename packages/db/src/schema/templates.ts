import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { documents, documentTypes, documentVersions } from './documents';
import { orgs } from './org';

/*
 * Templates (CORE-09, WP-04): letters, emails and forms with declared merge fields. Versions are
 * draft → pending_approval → published (through the approval engine) → retired. A published
 * version is frozen (migration 0008). A generated document records the exact version and a keyed
 * hash of the merge data.
 */

export const templateKind = pgEnum('template_kind', ['letter', 'email', 'form']);

export const documentTemplates = pgTable(
  'document_templates',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    key: text('key').notNull(),
    kind: templateKind('kind').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    /** Sequence kind (see `nextNumber`) used for letter numbers, e.g. `offer`; null: no number. */
    numberKind: text('number_kind'),
    /** Document type the generated PDF is filed under. */
    documentTypeKey: text('document_type_key'),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [unique('document_templates_org_key_uq').on(t.orgId, t.key), orgIsolation(t.orgId)],
);

export const templateVersionStatus = pgEnum('template_version_status', [
  'draft',
  'pending_approval',
  'published',
  'retired',
]);

export const documentTemplateVersions = pgTable(
  'document_template_versions',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    templateId: uuid('template_id')
      .notNull()
      .references(() => documentTemplates.id),
    versionNo: integer('version_no').notNull(),
    status: templateVersionStatus('status').notNull().default('draft'),
    /** Subject line (email) or document title (letter, form); may contain merge fields. */
    subject: text('subject'),
    /** Restricted HTML with `{{field}}` placeholders; validated on save. */
    bodyHtml: text('body_html').notNull(),
    /** Declared merge fields: `[{ key, label, type, required, sensitive, ... }]`. */
    fields: jsonb('fields').notNull(),
    /** Layout options, e.g. `{ "letterhead": true }`. */
    options: jsonb('options').notNull().default({}),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    publishedBy: uuid('published_by'),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('document_template_versions_no_uq').on(t.templateId, t.versionNo),
    index('document_template_versions_status_idx').on(t.templateId, t.status),
    orgIsolation(t.orgId),
  ],
);

/** The record that a document was produced from a template version with certain data. */
export const generatedDocuments = pgTable(
  'generated_documents',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    templateVersionId: uuid('template_version_id')
      .notNull()
      .references(() => documentTemplateVersions.id),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id),
    documentVersionId: uuid('document_version_id')
      .notNull()
      .references(() => documentVersions.id),
    legalEntityId: uuid('legal_entity_id'),
    subjectUserId: uuid('subject_user_id'),
    letterNumber: text('letter_number'),
    /** Keyed HMAC-SHA-256 of the canonical merge data (not reversible, safe to store). */
    mergeDataHash: text('merge_data_hash').notNull(),
    generatedBy: uuid('generated_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('generated_documents_template_idx').on(t.templateVersionId),
    index('generated_documents_document_idx').on(t.documentId),
    orgIsolation(t.orgId),
  ],
);

export const renderRequestStatus = pgEnum('render_request_status', [
  'queued',
  'running',
  'done',
  'failed',
]);

/**
 * A request to generate a PDF. The web app queues it; the worker (which has the browser) renders
 * it. The merge data is encrypted at rest and removed once the document exists.
 */
export const documentRenderRequests = pgTable(
  'document_render_requests',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    templateVersionId: uuid('template_version_id')
      .notNull()
      .references(() => documentTemplateVersions.id),
    status: renderRequestStatus('status').notNull().default('queued'),
    dataEnc: text('data_enc'),
    /** Whether the requester could reveal sensitive fields at request time. */
    revealSensitive: boolean('reveal_sensitive').notNull().default(false),
    legalEntityId: uuid('legal_entity_id').notNull(),
    departmentId: uuid('department_id'),
    subjectUserId: uuid('subject_user_id'),
    ownerEntityType: text('owner_entity_type').notNull(),
    ownerEntityId: uuid('owner_entity_id').notNull(),
    documentTypeId: uuid('document_type_id').references(() => documentTypes.id),
    title: text('title').notNull(),
    issueDate: date('issue_date').notNull(),
    requestedBy: uuid('requested_by').notNull(),
    resultDocumentId: uuid('result_document_id'),
    letterNumber: text('letter_number'),
    errorCode: text('error_code'),
    attempts: integer('attempts').notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    index('document_render_requests_status_idx').on(t.status, t.createdAt),
    orgIsolation(t.orgId),
  ],
);

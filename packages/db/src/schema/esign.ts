import {
  customType,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { documents, documentVersions } from './documents';
import { orgs } from './org';

/*
 * In-house electronic signature (CORE-10, WP-04). Not a government or third-party e-sign: the
 * signer signs as their authenticated self and the platform keeps the evidence. Signatures are
 * append-only (migration 0008).
 */

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

export const signingRequestStatus = pgEnum('signing_request_status', [
  'pending',
  'completed',
  'declined',
  'expired',
  'cancelled',
]);

export const signerStatus = pgEnum('signer_status', [
  'waiting',
  'pending',
  'signed',
  'declined',
  'expired',
  'cancelled',
]);

export const signingRequests = pgTable(
  'signing_requests',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    /** Human-visible reference printed on the certificate page. */
    reference: text('reference').notNull(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id),
    /** The version the first signer sees; later signers see the previous signed version. */
    baseVersionId: uuid('base_version_id')
      .notNull()
      .references(() => documentVersions.id),
    /** Latest version produced by this request (the signed document once completed). */
    resultVersionId: uuid('result_version_id').references(() => documentVersions.id),
    title: text('title').notNull(),
    status: signingRequestStatus('status').notNull().default('pending'),
    /** The sentence each signer sees and accepts; stored so the evidence is exact. */
    consentText: text('consent_text').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    closedReason: text('closed_reason'),
    /** Where signature blocks go: the foot of the last page, or a page of their own. */
    blockPlacement: text('block_placement').notNull().default('last_page'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('signing_requests_ref_uq').on(t.orgId, t.reference),
    index('signing_requests_document_idx').on(t.documentId),
    orgIsolation(t.orgId),
  ],
);

export const signingRequestSigners = pgTable(
  'signing_request_signers',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    requestId: uuid('request_id')
      .notNull()
      .references(() => signingRequests.id),
    userId: uuid('user_id').notNull(),
    /** Signing order, from 1. Signers sign one after another in this order. */
    orderNo: integer('order_no').notNull(),
    /** Capacity shown in the signature block, e.g. "Employee" or "HR". */
    roleLabel: text('role_label').notNull(),
    status: signerStatus('status').notNull().default('waiting'),
    declineReason: text('decline_reason'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    unique('signing_request_signers_order_uq').on(t.requestId, t.orderNo),
    unique('signing_request_signers_user_uq').on(t.requestId, t.userId),
    index('signing_request_signers_user_idx').on(t.orgId, t.userId, t.status),
    orgIsolation(t.orgId),
  ],
);

export const signatureMethod = pgEnum('signature_method', ['typed', 'drawn']);

/** The evidence of one signature. Append-only. */
export const signatures = pgTable(
  'signatures',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    requestId: uuid('request_id')
      .notNull()
      .references(() => signingRequests.id),
    signerRowId: uuid('signer_row_id')
      .notNull()
      .references(() => signingRequestSigners.id),
    signerUserId: uuid('signer_user_id').notNull(),
    signedAt: timestamp('signed_at', { withTimezone: true }).notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    consentText: text('consent_text').notNull(),
    method: signatureMethod('method').notNull(),
    typedName: text('typed_name'),
    /** PNG of a drawn signature. */
    artefactPng: bytea('artefact_png'),
    /** SHA-256 of the typed name or the PNG bytes. */
    artefactSha256: text('artefact_sha256').notNull(),
    /** Version the signer saw, and its SHA-256 before and the version produced after signing. */
    versionBeforeId: uuid('version_before_id')
      .notNull()
      .references(() => documentVersions.id),
    docSha256Before: text('doc_sha256_before').notNull(),
    versionAfterId: uuid('version_after_id')
      .notNull()
      .references(() => documentVersions.id),
    docSha256After: text('doc_sha256_after').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('signatures_signer_uq').on(t.signerRowId),
    index('signatures_request_idx').on(t.requestId),
    orgIsolation(t.orgId),
  ],
);

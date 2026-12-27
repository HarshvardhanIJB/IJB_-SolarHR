import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { salaryStructureVersions } from './compensation';
import { documents } from './documents';
import { signingRequests } from './esign';
import { documentTemplateVersions } from './templates';
import { departments, legalEntities, locations, orgs } from './org';
import { grades, positions } from './org-structure';
import { candidates } from './pipeline';
import { applications, jobOpenings, requisitions } from './recruitment';
import { users } from './auth';

/*
 * Offers (WP-16). An offer belongs to one application and holds append-only versions. A version is
 * the salary proposal: structure, annual pay (sealed, kind `salary`), joining date, place and
 * terms, with the checks as they stood when it was saved (band place, budget place, wage rule).
 * A version is a draft while it is built; once submitted its content never changes (guard in the
 * migration): a changed proposal is a new version. States and transitions are pure code in the
 * module (`state.ts`); the checks here keep the database honest about the same set. Amounts exist
 * only as encrypted envelopes. History rows are written once and never changed.
 *
 * HR may reword the letter of one version (sealed: typed text can hold amounts). Submitting freezes
 * what will be printed (wording and merge values) with a keyed hash; the PDF's own hash is checked
 * again when it is sent and when it is signed. A sent offer's validity date can be extended, with
 * its own approval; the approved date stays on the version and the new one sits beside it.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);

export const OFFER_STATES = [
  'draft',
  'pending_approval',
  'rejected',
  'approved',
  'sent',
  'revision_requested',
  'accepted',
  'declined',
  'expired',
  'withdrawal_pending',
  'withdrawn',
  'did_not_join',
] as const;
export type OfferState = (typeof OFFER_STATES)[number];

export const OFFER_VERSION_STATUSES = [
  'draft',
  'pending',
  'approved',
  'returned',
  'rejected',
  'superseded',
] as const;
export type OfferVersionStatus = (typeof OFFER_VERSION_STATUSES)[number];

const list = (values: readonly string[]) => values.map((v) => `'${v}'`).join(', ');

/** One offer per application. Scope columns are copied from the application. */
export const offers = pgTable(
  'offers',
  {
    id: id(),
    orgId: orgRef(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => candidates.id),
    /** The candidate's account: the only account that may read or sign the offer. */
    candidateUserId: uuid('candidate_user_id').references(() => users.id),
    openingId: uuid('opening_id')
      .notNull()
      .references(() => jobOpenings.id),
    requisitionId: uuid('requisition_id')
      .notNull()
      .references(() => requisitions.id),
    positionId: uuid('position_id')
      .notNull()
      .references(() => positions.id),
    gradeId: uuid('grade_id')
      .notNull()
      .references(() => grades.id),
    departmentId: uuid('department_id')
      .notNull()
      .references(() => departments.id),
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    state: text('state').notNull().default('draft'),
    /** The state an accepted offer returns to when its withdrawal is turned down. */
    stateBeforeWithdrawal: text('state_before_withdrawal'),
    currentVersionNo: integer('current_version_no').notNull().default(1),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    firstViewedAt: timestamp('first_viewed_at', { withTimezone: true }),
    respondedAt: timestamp('responded_at', { withTimezone: true }),
    acceptedVersionId: uuid('accepted_version_id'),
    /** Staff reason for a withdrawal (never an amount). */
    withdrawReason: text('withdraw_reason'),
    /** Set when the person accepted and then did not join (the organisation's date). */
    didNotJoinOn: date('did_not_join_on'),
    didNotJoinBy: uuid('did_not_join_by').references(() => users.id),
    didNotJoinReason: text('did_not_join_reason'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('offers_application_uq').on(t.applicationId),
    index('offers_state_idx').on(t.orgId, t.state),
    index('offers_candidate_user_idx').on(t.orgId, t.candidateUserId),
    check('offers_state_ck', sql.raw(`"state" in (${list(OFFER_STATES)})`)),
    orgIsolation(t.orgId),
  ],
);

/** A proposal. Append-only: content is frozen when the version leaves draft. */
export const offerVersions = pgTable(
  'offer_versions',
  {
    id: id(),
    orgId: orgRef(),
    offerId: uuid('offer_id')
      .notNull()
      .references(() => offers.id, { onDelete: 'cascade' }),
    versionNo: integer('version_no').notNull(),
    status: text('status').notNull().default('draft'),
    structureVersionId: uuid('structure_version_id')
      .notNull()
      .references(() => salaryStructureVersions.id),
    /** Annual pay in paise, sealed (kind `salary`). */
    annualPayEnc: text('annual_pay_enc').notNull(),
    /** The candidate's stated current pay, sealed; optional. */
    currentPayEnc: text('current_pay_enc'),
    /** The worked breakdown the proposal was checked with, sealed (it holds amounts). */
    breakdownEnc: text('breakdown_enc').notNull(),
    joiningDate: date('joining_date').notNull(),
    validUntil: date('valid_until').notNull(),
    locationId: uuid('location_id').references(() => locations.id),
    /** Work state for the statutory checks (from the location). */
    workState: text('work_state'),
    probationMonths: integer('probation_months'),
    noticeDays: integer('notice_days'),
    /** Where the pay sat in the grade's band and in the requisition's budget when saved. */
    bandState: text('band_state').notNull().default('none'),
    budgetState: text('budget_state').notNull().default('none'),
    bandException: boolean('band_exception').notNull().default(false),
    budgetException: boolean('budget_exception').notNull().default(false),
    exceptionReason: text('exception_reason'),
    wageOk: boolean('wage_ok').notNull().default(false),
    /** What changed from the version before, in words and directions, never amounts. */
    changeSummary: jsonb('change_summary').$type<OfferChange[]>().notNull().default([]),
    returnedComment: text('returned_comment'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    // The letter (made by the worker once the version is approved).
    letterState: text('letter_state').notNull().default('none'),
    letterAttempts: integer('letter_attempts').notNull().default(0),
    letterDocumentId: uuid('letter_document_id').references(() => documents.id),
    signingRequestId: uuid('signing_request_id').references(() => signingRequests.id),
    /** The letter body as reworded for this version, sealed; null prints the standard template. */
    wordingEnc: text('wording_enc'),
    /** The template version the letter is printed from (and the rewording started from). */
    wordingTemplateVersionId: uuid('wording_template_version_id').references(
      () => documentTemplateVersions.id,
    ),
    wordingBy: uuid('wording_by').references(() => users.id),
    wordingAt: timestamp('wording_at', { withTimezone: true }),
    /** What was submitted for approval (body and merge values), sealed, and its keyed hash. */
    letterSourceEnc: text('letter_source_enc'),
    letterHash: text('letter_hash'),
    /** SHA-256 of the PDF that is sent and signed. */
    letterSha256: text('letter_sha256'),
    /** The validity date after an approved extension; `valid_until` keeps the approved one. */
    extendedUntil: date('extended_until'),
    extensionNo: integer('extension_no').notNull().default(0),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('offer_versions_no_uq').on(t.offerId, t.versionNo),
    index('offer_versions_offer_idx').on(t.orgId, t.offerId),
    index('offer_versions_letter_idx').on(t.letterState),
    check('offer_versions_status_ck', sql.raw(`"status" in (${list(OFFER_VERSION_STATUSES)})`)),
    check(
      'offer_versions_letter_ck',
      sql`${t.letterState} in ('none', 'queued', 'rendering', 'ready', 'failed')`,
    ),
    check('offer_versions_band_ck', sql`${t.bandState} in ('none', 'below', 'within', 'above')`),
    check(
      'offer_versions_budget_ck',
      sql`${t.budgetState} in ('none', 'below', 'within', 'above')`,
    ),
    check(
      'offer_versions_probation_ck',
      sql`${t.probationMonths} is null or ${t.probationMonths} between 0 and 36`,
    ),
    check('offer_versions_notice_ck', sql`${t.noticeDays} is null or ${t.noticeDays} >= 0`),
    orgIsolation(t.orgId),
  ],
);

export interface OfferChange {
  /** `annualPay`, `currentPay`, `structure`, `joiningDate`, `validUntil`, `location`, `exception`. */
  field: string;
  /** Pay fields only say which way they moved. */
  direction?: 'up' | 'down';
  /** Non-sensitive fields: the values before and after, as text. */
  from?: string | null;
  to?: string | null;
}

/** Everything that happens to an offer, written once. Notes are the writer's own words. */
export const offerEvents = pgTable(
  'offer_events',
  {
    id: id(),
    orgId: orgRef(),
    offerId: uuid('offer_id')
      .notNull()
      .references(() => offers.id, { onDelete: 'cascade' }),
    versionId: uuid('version_id').references(() => offerVersions.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    actorId: uuid('actor_id'),
    actorKind: text('actor_kind').notNull().default('staff'),
    note: text('note'),
    detail: jsonb('detail').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('offer_events_offer_idx').on(t.orgId, t.offerId, t.createdAt),
    check('offer_events_actor_ck', sql`${t.actorKind} in ('staff', 'candidate', 'system')`),
    orgIsolation(t.orgId),
  ],
);

/** One row per reminder lead time already handled for a version, so a job never repeats itself. */
export const offerReminders = pgTable(
  'offer_reminders',
  {
    id: id(),
    orgId: orgRef(),
    offerId: uuid('offer_id')
      .notNull()
      .references(() => offers.id, { onDelete: 'cascade' }),
    versionId: uuid('version_id')
      .notNull()
      .references(() => offerVersions.id, { onDelete: 'cascade' }),
    leadDays: integer('lead_days').notNull(),
    /** Which validity date the reminder was for: 0 the approved one, then one per extension. */
    extensionNo: integer('extension_no').notNull().default(0),
    /** False when a later lead time was the one actually sent. */
    sent: boolean('sent').notNull().default(true),
    handledOn: date('handled_on').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('offer_reminders_uq').on(t.versionId, t.leadDays, t.extensionNo),
    orgIsolation(t.orgId),
  ],
);

/** Offer settings of the organisation: how long an offer stays open and when reminders go. */
export const offerSettings = pgTable(
  'offer_settings',
  {
    id: id(),
    orgId: orgRef(),
    validityDays: integer('validity_days').notNull(),
    /** The longest an offer may be given; null means only the database's own limit. */
    maxValidityDays: integer('max_validity_days'),
    /** Days before the validity date on which a reminder goes (largest first). */
    reminderDays: smallint('reminder_days').array().notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('offer_settings_org_uq').on(t.orgId),
    check('offer_settings_validity_ck', sql`${t.validityDays} between 1 and 90`),
    check(
      'offer_settings_max_validity_ck',
      sql`${t.maxValidityDays} is null or ${t.maxValidityDays} between ${t.validityDays} and 90`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Appointment letters issued after joining (made by the worker, like the offer letter). */
export const appointmentLetters = pgTable(
  'appointment_letters',
  {
    id: id(),
    orgId: orgRef(),
    offerId: uuid('offer_id')
      .notNull()
      .references(() => offers.id, { onDelete: 'cascade' }),
    versionId: uuid('version_id')
      .notNull()
      .references(() => offerVersions.id),
    status: text('status').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    /** Non-sensitive inputs from joining: employee code, reporting line, issue date. */
    params: jsonb('params').$type<Record<string, string>>().notNull().default({}),
    documentId: uuid('document_id').references(() => documents.id),
    issueDate: date('issue_date').notNull(),
    issuedBy: uuid('issued_by'),
    ...timestamps(),
  },
  (t) => [
    index('appointment_letters_offer_idx').on(t.orgId, t.offerId),
    index('appointment_letters_status_idx').on(t.status),
    check(
      'appointment_letters_status_ck',
      sql`${t.status} in ('queued', 'rendering', 'ready', 'failed', 'cancelled')`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const OFFER_EXTENSION_STATUSES = [
  'pending',
  'approved',
  'rendering',
  'applied',
  'rejected',
  'cancelled',
  'failed',
] as const;
export type OfferExtensionStatus = (typeof OFFER_EXTENSION_STATUSES)[number];

/**
 * A later validity date asked for a sent offer. Approved, the worker prints the approved letter
 * with the new date and swaps the signing request; the letter and request it replaced are kept here.
 */
export const offerExtensions = pgTable(
  'offer_extensions',
  {
    id: id(),
    orgId: orgRef(),
    offerId: uuid('offer_id')
      .notNull()
      .references(() => offers.id, { onDelete: 'cascade' }),
    versionId: uuid('version_id')
      .notNull()
      .references(() => offerVersions.id, { onDelete: 'cascade' }),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    previousDocumentId: uuid('previous_document_id').references(() => documents.id),
    previousSigningRequestId: uuid('previous_signing_request_id').references(
      () => signingRequests.id,
    ),
    previousSha256: text('previous_sha256'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('offer_extensions_offer_idx').on(t.orgId, t.offerId),
    index('offer_extensions_status_idx').on(t.status),
    uniqueIndex('offer_extensions_open_uq')
      .on(t.offerId)
      .where(sql`${t.status} in ('pending', 'approved', 'rendering', 'failed')`),
    check('offer_extensions_status_ck', sql.raw(`"status" in (${list(OFFER_EXTENSION_STATUSES)})`)),
    check('offer_extensions_date_ck', sql`${t.toDate} > ${t.fromDate}`),
    orgIsolation(t.orgId),
  ],
);

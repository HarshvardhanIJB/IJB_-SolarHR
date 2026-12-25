import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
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
import { id, orgIsolation, timestamps } from './_shared';
import { orgs } from './org';

/*
 * A bill's photo (row 41): where and when it was captured, what a reader proposed from it and what
 * the person confirmed, and the company switch for sending bill images to a model provider.
 * A capture belongs to one uploaded version of a bill file. It is made before the line it becomes
 * (`owner_id` is the reserved id of the expense bill or petty cash draft), so no line is ever
 * half filled. Coordinates are personal data: who may see them is decided by the services, and the
 * company may remove them earlier than the claim (the row then says they were removed).
 * The application role never deletes any of these rows (migration guards).
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const at = (name: string) => timestamp(name, { withTimezone: true });
const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const BILL_CAPTURE_OWNERS = ['expense_bill', 'petty_draft'] as const;
export const BILL_LOCATION_STATES = ['recorded', 'none', 'removed'] as const;
/** Why there is no location: the person refused, the device had none, or the upload did not ask. */
export const BILL_NO_LOCATION_REASONS = ['refused', 'unavailable', 'not_asked'] as const;
export const BILL_READ_STATES = [
  'queued',
  'running',
  'done',
  'failed',
  'timed_out',
  'skipped',
  'abandoned',
] as const;
export const BILL_READER_REQUEST_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'sent_back',
  'withdrawn',
] as const;

export const billCaptures = pgTable(
  'bill_captures',
  {
    id: id(),
    orgId: orgRef(),
    documentId: uuid('document_id').notNull(),
    versionNo: integer('version_no').notNull(),
    ownerKind: text('owner_kind').notNull(),
    ownerId: uuid('owner_id').notNull(),
    claimId: uuid('claim_id'),
    floatId: uuid('float_id'),
    /** The claimant, or the petty cash custodian: the person the scope is judged by. */
    personId: uuid('person_id').notNull(),
    legalEntityId: uuid('legal_entity_id').notNull(),
    capturedBy: uuid('captured_by').notNull(),
    mediaType: text('media_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    locationState: text('location_state').notNull(),
    noLocationReason: text('no_location_reason'),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    accuracyM: doublePrecision('accuracy_m'),
    /** Read from the photo's own metadata, which is then blanked in the stored file. */
    photoLat: doublePrecision('photo_lat'),
    photoLng: doublePrecision('photo_lng'),
    photoTakenAt: at('photo_taken_at'),
    coordinatesRemovedAt: at('coordinates_removed_at'),
    discardedAt: at('discarded_at'),
    capturedAt: at('captured_at').notNull().defaultNow(),
  },
  (t) => [
    unique('bill_captures_version_uq').on(t.orgId, t.documentId, t.versionNo),
    index('bill_captures_owner_idx').on(t.orgId, t.ownerId),
    index('bill_captures_claim_idx').on(t.orgId, t.claimId),
    check('bill_captures_owner_ck', sql`${t.ownerKind} in (${list(BILL_CAPTURE_OWNERS)})`),
    check('bill_captures_state_ck', sql`${t.locationState} in (${list(BILL_LOCATION_STATES)})`),
    check(
      'bill_captures_reason_ck',
      sql`(${t.locationState} = 'none') = (${t.noLocationReason} is not null)
        and (${t.noLocationReason} is null or ${t.noLocationReason} in (${list(BILL_NO_LOCATION_REASONS)}))`,
    ),
    check(
      'bill_captures_place_ck',
      sql`case when ${t.locationState} = 'recorded'
          then ${t.lat} is not null and ${t.lng} is not null and ${t.accuracyM} is not null
          else ${t.lat} is null and ${t.lng} is null and ${t.accuracyM} is null end`,
    ),
    check(
      'bill_captures_range_ck',
      sql`(${t.lat} is null or ${t.lat} between -90 and 90) and (${t.lng} is null or ${t.lng} between -180 and 180)
        and (${t.photoLat} is null or ${t.photoLat} between -90 and 90) and (${t.photoLng} is null or ${t.photoLng} between -180 and 180)
        and (${t.accuracyM} is null or ${t.accuracyM} >= 0)`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const billReads = pgTable(
  'bill_reads',
  {
    id: id(),
    orgId: orgRef(),
    captureId: uuid('capture_id')
      .notNull()
      .references(() => billCaptures.id),
    state: text('state').notNull().default('queued'),
    /** `stand_in` or `claude`, and the model, set when a reader takes the read. */
    provider: text('provider'),
    model: text('model'),
    errorCode: text('error_code'),
    /** What the reader proposed: `{ field: { value, confidence } }`. Never changed once set. */
    proposed: jsonb('proposed').$type<Record<string, { value: string; confidence: number }>>(),
    /** What the person confirmed for the line made from it. */
    confirmed: jsonb('confirmed').$type<Record<string, string>>(),
    requestedBy: uuid('requested_by').notNull(),
    requestedAt: at('requested_at').notNull().defaultNow(),
    startedAt: at('started_at'),
    finishedAt: at('finished_at'),
    confirmedAt: at('confirmed_at'),
  },
  (t) => [
    unique('bill_reads_capture_uq').on(t.captureId),
    index('bill_reads_state_idx').on(t.state, t.requestedAt),
    check('bill_reads_state_ck', sql`${t.state} in (${list(BILL_READ_STATES)})`),
    orgIsolation(t.orgId),
  ],
);

/** One row per organisation; absent means everything off and coordinates kept with the claim. */
export const billReaderSettings = pgTable(
  'bill_reader_settings',
  {
    orgId: uuid('org_id')
      .primaryKey()
      .references(() => orgs.id),
    enabled: boolean('enabled').notNull().default(false),
    /** Who proposed switching on, and who approved it: two different people. */
    enabledBy: uuid('enabled_by'),
    approvedBy: uuid('approved_by'),
    enabledAt: at('enabled_at'),
    disabledBy: uuid('disabled_by'),
    disabledAt: at('disabled_at'),
    /** Days after which a bill's coordinates are removed; null keeps them with the claim. */
    coordinateRetentionDays: integer('coordinate_retention_days'),
    ...timestamps(),
  },
  (t) => [
    check(
      'bill_reader_settings_two_ck',
      sql`not ${t.enabled} or (${t.enabledBy} is not null and ${t.approvedBy} is not null and ${t.enabledBy} <> ${t.approvedBy})`,
    ),
    check(
      'bill_reader_settings_days_ck',
      sql`${t.coordinateRetentionDays} is null or ${t.coordinateRetentionDays} between 30 and 3650`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** A request to switch the reader on: the statement shown to both people is kept with it. */
export const billReaderRequests = pgTable(
  'bill_reader_requests',
  {
    id: id(),
    orgId: orgRef(),
    status: text('status').notNull().default('pending'),
    statement: text('statement').notNull(),
    requestedBy: uuid('requested_by').notNull(),
    decidedBy: uuid('decided_by'),
    decidedAt: at('decided_at'),
    approvalRequestId: uuid('approval_request_id'),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('bill_reader_requests_open_uq')
      .on(t.orgId)
      .where(sql`${t.status} = 'pending'`),
    check(
      'bill_reader_requests_status_ck',
      sql`${t.status} in (${list(BILL_READER_REQUEST_STATUSES)})`,
    ),
    check(
      'bill_reader_requests_two_ck',
      sql`${t.status} <> 'approved' or (${t.decidedBy} is not null and ${t.decidedBy} <> ${t.requestedBy})`,
    ),
    orgIsolation(t.orgId),
  ],
);

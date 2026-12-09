import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { departments, legalEntities, locations, orgs } from './org';
import { designations, grades, people } from './org-structure';

/*
 * Assets (WP-55, AST-01): what the company gives its people and gets back. Three families of asset
 * type: equipment with an identity (a tag and a serial), issue items counted by quantity and size
 * (protective equipment), and system access (a system and a level; never a credential). A "holding"
 * is one thing one person has: it opens at issue and closes at return, so the rows are the history.
 * Exit recoveries are computed from the `asset_policy` rule pack and approved by a second person.
 * Migration 0029 holds the guards (history insert-only, closed rows frozen, no hard deletes).
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const personRef = (name = 'person_id') =>
  uuid(name)
    .notNull()
    .references(() => people.id);
/** Where the record sits, for entity and department scope. */
const scopeColumns = () => ({
  legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
  departmentId: uuid('department_id').references(() => departments.id),
});
const paise = (name: string) => bigint(name, { mode: 'bigint' });

export const assetFamily = pgEnum('asset_family', ['equipment', 'consumable', 'access']);

export const assetTypes = pgTable(
  'asset_types',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    family: assetFamily('family').notNull(),
    /** Equipment: a serial number must be recorded. */
    requiresSerial: boolean('requires_serial').notNull().default(false),
    /** Issue items: sizes offered (empty = not sized). */
    sizes: jsonb('sizes').$type<string[]>().notNull().default([]),
    /** Issue items: days after issue when a replacement is due (null = none). */
    replacementDays: integer('replacement_days'),
    /** Access: the system the permission belongs to. */
    systemName: text('system_name'),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('asset_types_org_code_uq').on(t.orgId, t.code),
    check('asset_types_interval_ck', sql`${t.replacementDays} is null or ${t.replacementDays} > 0`),
    orgIsolation(t.orgId),
  ],
);

export const assetStatus = pgEnum('asset_status', [
  'in_stock',
  'issued',
  'under_repair',
  'lost',
  'retired',
]);

/** One piece of equipment with an identity. */
export const assets = pgTable(
  'assets',
  {
    id: id(),
    orgId: orgRef(),
    typeId: uuid('type_id')
      .notNull()
      .references(() => assetTypes.id),
    tag: text('tag').notNull(),
    serialNo: text('serial_no'),
    name: text('name').notNull(),
    purchaseDate: date('purchase_date'),
    purchaseValuePaise: paise('purchase_value_paise'),
    warrantyEnd: date('warranty_end'),
    status: assetStatus('status').notNull().default('in_stock'),
    locationId: uuid('location_id').references(() => locations.id),
    ...scopeColumns(),
    /** Who is responsible for it now: the holder while issued. */
    custodianPersonId: uuid('custodian_person_id').references(() => people.id),
    note: text('note'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('assets_tag_uq').on(t.orgId, sql`lower(${t.tag})`),
    uniqueIndex('assets_serial_uq')
      .on(t.orgId, sql`lower(${t.serialNo})`)
      .where(sql`${t.serialNo} is not null`),
    index('assets_status_idx').on(t.orgId, t.status),
    check('assets_value_ck', sql`${t.purchaseValuePaise} is null or ${t.purchaseValuePaise} >= 0`),
    orgIsolation(t.orgId),
  ],
);

/** Everything that happened to a piece of equipment, in order. Insert-only. */
export const assetEvents = pgTable(
  'asset_events',
  {
    id: id(),
    orgId: orgRef(),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id),
    kind: text('kind').notNull(),
    onDate: date('on_date').notNull(),
    personId: uuid('person_id').references(() => people.id),
    actorId: uuid('actor_id'),
    detail: jsonb('detail').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('asset_events_asset_idx').on(t.assetId, t.createdAt), orgIsolation(t.orgId)],
);

/** The items given to a person at one time, which the person acknowledges by signing. */
export const assetHandovers = pgTable(
  'asset_handovers',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    issuedOn: date('issued_on').notNull(),
    /** `issued` (waiting for the signature), `acknowledged` or `cancelled`. */
    status: text('status').notNull().default('issued'),
    note: text('note'),
    kitId: uuid('kit_id'),
    documentId: uuid('document_id'),
    signingRequestId: uuid('signing_request_id'),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    ...scopeColumns(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('asset_handovers_person_idx').on(t.personId),
    check('asset_handovers_status_ck', sql`${t.status} in ('issued', 'acknowledged', 'cancelled')`),
    orgIsolation(t.orgId),
  ],
);

/** One thing one person holds, from issue to return. */
export const assetHoldings = pgTable(
  'asset_holdings',
  {
    id: id(),
    orgId: orgRef(),
    handoverId: uuid('handover_id')
      .notNull()
      .references(() => assetHandovers.id),
    personId: personRef(),
    typeId: uuid('type_id')
      .notNull()
      .references(() => assetTypes.id),
    family: assetFamily('family').notNull(),
    assetId: uuid('asset_id').references(() => assets.id),
    quantity: integer('quantity').notNull().default(1),
    size: text('size'),
    systemName: text('system_name'),
    accessLevel: text('access_level'),
    issuedOn: date('issued_on').notNull(),
    issueCondition: text('issue_condition').notNull().default('good'),
    issueNote: text('issue_note'),
    replacementDueOn: date('replacement_due_on'),
    /** `held` until it comes back (or is found not to). */
    outcome: text('outcome').notNull().default('held'),
    returnedOn: date('returned_on'),
    returnCondition: text('return_condition'),
    returnNote: text('return_note'),
    clearanceId: uuid('clearance_id'),
    ...scopeColumns(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('asset_holdings_person_idx').on(t.personId, t.outcome),
    index('asset_holdings_handover_idx').on(t.handoverId),
    uniqueIndex('asset_holdings_open_asset_uq')
      .on(t.assetId)
      .where(sql`${t.outcome} = 'held' and ${t.assetId} is not null`),
    check('asset_holdings_quantity_ck', sql`${t.quantity} > 0`),
    check(
      'asset_holdings_outcome_ck',
      sql`${t.outcome} in ('held', 'returned', 'returned_damaged', 'not_returned', 'cancelled')`,
    ),
    check(
      'asset_holdings_dates_ck',
      sql`${t.returnedOn} is null or ${t.returnedOn} >= ${t.issuedOn}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** A "standard kit": what a joiner of a designation or grade is given. */
export const assetKits = pgTable(
  'asset_kits',
  {
    id: id(),
    orgId: orgRef(),
    name: text('name').notNull(),
    designationId: uuid('designation_id').references(() => designations.id),
    gradeId: uuid('grade_id').references(() => grades.id),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [unique('asset_kits_org_name_uq').on(t.orgId, t.name), orgIsolation(t.orgId)],
);

export const assetKitItems = pgTable(
  'asset_kit_items',
  {
    id: id(),
    orgId: orgRef(),
    kitId: uuid('kit_id')
      .notNull()
      .references(() => assetKits.id, { onDelete: 'cascade' }),
    typeId: uuid('type_id')
      .notNull()
      .references(() => assetTypes.id),
    quantity: integer('quantity').notNull().default(1),
    accessLevel: text('access_level'),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [
    index('asset_kit_items_kit_idx').on(t.kitId),
    check('asset_kit_items_quantity_ck', sql`${t.quantity} > 0`),
    orgIsolation(t.orgId),
  ],
);

/** The holder says something is lost or damaged; asset staff close the report. */
export const assetReports = pgTable(
  'asset_reports',
  {
    id: id(),
    orgId: orgRef(),
    holdingId: uuid('holding_id')
      .notNull()
      .references(() => assetHoldings.id),
    personId: personRef(),
    kind: text('kind').notNull(),
    occurredOn: date('occurred_on').notNull(),
    description: text('description').notNull(),
    status: text('status').notNull().default('open'),
    resolution: text('resolution'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolvedBy: uuid('resolved_by'),
    ...scopeColumns(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('asset_reports_status_idx').on(t.orgId, t.status),
    uniqueIndex('asset_reports_open_uq')
      .on(t.holdingId)
      .where(sql`${t.status} = 'open'`),
    check('asset_reports_kind_ck', sql`${t.kind} in ('lost', 'damaged')`),
    check('asset_reports_status_ck', sql`${t.status} in ('open', 'closed')`),
    orgIsolation(t.orgId),
  ],
);

/** The assets side of one person's exit: each thing held marked, with the recovery proposed. */
export const assetClearances = pgTable(
  'asset_clearances',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    /** The day the values are worked out as of (normally the last working day). */
    clearanceDate: date('clearance_date').notNull(),
    status: text('status').notNull().default('draft'),
    note: text('note'),
    totalPaise: paise('total_paise')
      .notNull()
      .default(sql`0`),
    /** Why an approval put it back with the preparer instead of approving it. */
    returnedReason: text('returned_reason'),
    submittedBy: uuid('submitted_by'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...scopeColumns(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('asset_clearances_person_idx').on(t.personId),
    uniqueIndex('asset_clearances_open_uq')
      .on(t.personId)
      .where(sql`${t.status} in ('draft', 'pending')`),
    check(
      'asset_clearances_status_ck',
      sql`${t.status} in ('draft', 'pending', 'approved', 'cancelled')`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const assetClearanceLines = pgTable(
  'asset_clearance_lines',
  {
    id: id(),
    orgId: orgRef(),
    clearanceId: uuid('clearance_id')
      .notNull()
      .references(() => assetClearances.id),
    holdingId: uuid('holding_id')
      .notNull()
      .references(() => assetHoldings.id),
    /** What the thing was called when the line was made. */
    description: text('description').notNull(),
    outcome: text('outcome').notNull().default('pending'),
    note: text('note'),
    /** What the policy works out. */
    computedPaise: paise('computed_paise')
      .notNull()
      .default(sql`0`),
    /** What is to be recovered: the computed figure unless changed with a reason. */
    finalPaise: paise('final_paise')
      .notNull()
      .default(sql`0`),
    adjustReason: text('adjust_reason'),
    /** How the figure was worked out (amounts as digit strings). */
    basis: jsonb('basis').$type<Record<string, string>>().notNull().default({}),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('asset_clearance_lines_uq').on(t.clearanceId, t.holdingId),
    check(
      'asset_clearance_lines_outcome_ck',
      sql`${t.outcome} in ('pending', 'returned', 'returned_damaged', 'not_returned')`,
    ),
    check('asset_clearance_lines_amount_ck', sql`${t.computedPaise} >= 0 and ${t.finalPaise} >= 0`),
    check(
      'asset_clearance_lines_reason_ck',
      sql`${t.finalPaise} = ${t.computedPaise} or ${t.adjustReason} is not null`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Retiring or writing off equipment: a request a second person approves. */
export const assetWriteOffs = pgTable(
  'asset_write_offs',
  {
    id: id(),
    orgId: orgRef(),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id),
    toStatus: assetStatus('to_status').notNull(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('pending'),
    /** Writing off a thing somebody holds also decides what is recovered from them. */
    holdingId: uuid('holding_id').references(() => assetHoldings.id),
    computedPaise: paise('computed_paise'),
    recoveryPaise: paise('recovery_paise'),
    recoveryReason: text('recovery_reason'),
    recoveryBasis: jsonb('recovery_basis').$type<Record<string, string>>(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...scopeColumns(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('asset_write_offs_open_uq')
      .on(t.assetId)
      .where(sql`${t.status} = 'pending'`),
    check('asset_write_offs_to_ck', sql`${t.toStatus} in ('lost', 'retired')`),
    check(
      'asset_write_offs_status_ck',
      sql`${t.status} in ('pending', 'approved', 'rejected', 'withdrawn')`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Reminders already sent (the unique key is the claim, so a re-run sends nothing twice). */
export const assetReminders = pgTable(
  'asset_reminders',
  {
    id: id(),
    orgId: orgRef(),
    kind: text('kind').notNull(),
    refId: uuid('ref_id').notNull(),
    dueOn: date('due_on').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('asset_reminders_uq').on(t.orgId, t.kind, t.refId, t.dueOn),
    check('asset_reminders_kind_ck', sql`${t.kind} in ('warranty', 'replacement')`),
    orgIsolation(t.orgId),
  ],
);

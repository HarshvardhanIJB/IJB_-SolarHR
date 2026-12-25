import { sql } from 'drizzle-orm';
import {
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
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';

/** Tenant root. Its `id` is the `org_id` every other table carries. */
export const orgs = pgTable(
  'orgs',
  {
    id: id(),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    /** IANA zone used to turn instants into business dates for this org. */
    timezone: text('timezone').notNull(),
    /** Staff must enrol TOTP before any authenticated procedure works. */
    requireStaffMfa: boolean('require_staff_mfa').notNull().default(true),
    /**
     * A pay run cannot leave draft while it uses a rule version nobody has verified. Turned on by the
     * setup screen of a real site; tests and the demo leave it off.
     */
    requireVerifiedRules: boolean('require_verified_rules').notNull().default(false),
    /**
     * The company pays no overtime (it gives comp off): no overtime is worked out, approved or paid,
     * and its screen is switched off. Changes only under a company change approved by a second user
     * (the guard is in the migration).
     */
    overtimeNotUsed: boolean('overtime_not_used').notNull().default(false),
    /**
     * When a second person first held the administrator role, by any route. Set by a trigger on
     * role_assignments (migration 0041) and never cleared: while it is empty, the only administrator
     * may appoint one more alone ("first administrator, once").
     */
    firstAppointmentAt: timestamp('first_appointment_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [orgIsolation(t.id)],
);

/** Legal entity (company) with its own statutory registrations, letterhead and bank accounts. CORE-01 */
export const legalEntities = pgTable(
  'legal_entities',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    /** Short code used in document numbers, e.g. "ADS". */
    code: text('code').notNull(),
    legalName: text('legal_name').notNull(),
    tradeName: text('trade_name'),
    cin: text('cin'),
    /** Company PAN: encrypted envelope, keyed blind index, last four characters for display. */
    panEnc: text('pan_enc'),
    panBidx: text('pan_bidx'),
    panLast4: text('pan_last4'),
    addressLine1: text('address_line1').notNull(),
    addressLine2: text('address_line2'),
    city: text('city').notNull(),
    stateCode: text('state_code').notNull(),
    pincode: text('pincode').notNull(),
    /** Object-storage keys (S3) for the letterhead template and logo. */
    letterheadFileKey: text('letterhead_file_key'),
    logoFileKey: text('logo_file_key'),
    active: boolean('active').notNull().default(true),
    /** Last day the entity is in use; set when it is closed (an entity in use is never deleted). */
    closedOn: date('closed_on'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [unique('legal_entities_org_code_uq').on(t.orgId, t.code), orgIsolation(t.orgId)],
);

export const registrationKind = pgEnum('registration_kind', [
  'pf',
  'esi',
  'pt',
  'lwf',
  'gst',
  'tan',
  'shops_establishment',
  'other',
]);

/**
 * Statutory registrations of a legal entity (PF, ESI, PT, LWF, …). Effective-dated: a change is a
 * new row and the old row gets `effective_to`. PT, LWF and GST are per state, so `state_code` is set.
 */
export const legalEntityRegistrations = pgTable(
  'legal_entity_registrations',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    legalEntityId: uuid('legal_entity_id')
      .notNull()
      .references(() => legalEntities.id),
    kind: registrationKind('kind').notNull(),
    stateCode: text('state_code'),
    registrationNumber: text('registration_number').notNull(),
    /** Issuing office, e.g. the EPFO regional office or ESIC branch. */
    authority: text('authority'),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('legal_entity_registrations_entity_idx').on(t.legalEntityId, t.kind),
    check(
      'legal_entity_registrations_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const bankAccountPurpose = pgEnum('bank_account_purpose', [
  'salary',
  'statutory',
  'general',
]);

/** Bank accounts of a legal entity. The account number is encrypted. Effective-dated. */
export const legalEntityBankAccounts = pgTable(
  'legal_entity_bank_accounts',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    legalEntityId: uuid('legal_entity_id')
      .notNull()
      .references(() => legalEntities.id),
    purpose: bankAccountPurpose('purpose').notNull(),
    bankName: text('bank_name').notNull(),
    branch: text('branch'),
    ifsc: text('ifsc').notNull(),
    accountName: text('account_name').notNull(),
    accountNumberEnc: text('account_number_enc').notNull(),
    accountNumberBidx: text('account_number_bidx').notNull(),
    accountNumberLast4: text('account_number_last4').notNull(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('legal_entity_bank_accounts_entity_idx').on(t.legalEntityId),
    index('legal_entity_bank_accounts_bidx_idx').on(t.orgId, t.accountNumberBidx),
    check(
      'legal_entity_bank_accounts_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const locationKind = pgEnum('location_kind', ['head_office', 'branch', 'project_site']);

/** Head office, branch or project site. `geofence` is validated by `geofenceSchema` in core. CORE-02 */
export const locations = pgTable(
  'locations',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    legalEntityId: uuid('legal_entity_id')
      .notNull()
      .references(() => legalEntities.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    kind: locationKind('kind').notNull(),
    addressLine1: text('address_line1'),
    addressLine2: text('address_line2'),
    city: text('city').notNull(),
    /** Indian state / UT code (ISO 3166-2:IN suffix, e.g. "MH"); drives PT/LWF applicability. */
    stateCode: text('state_code').notNull(),
    pincode: text('pincode'),
    geofence: jsonb('geofence'),
    active: boolean('active').notNull().default(true),
    /** Last day the location is in use; set when it is closed (a location in use is never deleted). */
    closedOn: date('closed_on'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('locations_org_code_uq').on(t.orgId, t.code),
    index('locations_entity_idx').on(t.legalEntityId),
    orgIsolation(t.orgId),
  ],
);

/** Minimal department tree. WP-10 extends it (heads, cost centres, …). */
export const departments = pgTable(
  'departments',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    parentId: uuid('parent_id').references((): AnyPgColumn => departments.id),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('departments_org_code_uq').on(t.orgId, t.code),
    index('departments_parent_idx').on(t.parentId),
    orgIsolation(t.orgId),
  ],
);

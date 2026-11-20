import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { orgs } from './org';
import { employments, people } from './org-structure';

/*
 * Employee records (WP-12). Everything here hangs off a person (or, for the job facts, off one
 * employment): `people` and `employments` stay as WP-10 made them. Values that change over time
 * (addresses, nominations, statutory identifiers, bank accounts) are effective-dated rows. Aadhaar,
 * PAN, UAN, ESIC and bank account numbers exist only as encrypted envelopes with a keyed blind
 * index and the last four characters; a change to one is a `pending` row until a second person
 * approves it (approval entities `people.identifier_change` and `people.bank_change`).
 * Migration 0013 also holds the guards (no overlapping address rows, nominee totals, no deletes).
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);

const personRef = () =>
  uuid('person_id')
    .notNull()
    .references(() => people.id);

/** Personal details, one row per person. Personal data: never written to the audit log in full. */
export const personDetails = pgTable(
  'person_details',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    preferredName: text('preferred_name'),
    dateOfBirth: date('date_of_birth'),
    gender: text('gender'),
    maritalStatus: text('marital_status'),
    bloodGroup: text('blood_group'),
    nationality: text('nationality'),
    personalEmail: text('personal_email'),
    alternatePhone: text('alternate_phone'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [uniqueIndex('person_details_person_uq').on(t.personId), orgIsolation(t.orgId)],
);

export const addressKind = pgEnum('person_address_kind', ['current', 'permanent']);

/** Addresses: a change is a new row, the old one gets `effective_to`. */
export const personAddresses = pgTable(
  'person_addresses',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    kind: addressKind('kind').notNull(),
    line1: text('line1').notNull(),
    line2: text('line2'),
    city: text('city').notNull(),
    stateCode: text('state_code').notNull(),
    pincode: text('pincode').notNull(),
    country: text('country').notNull().default('IN'),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('person_addresses_person_idx').on(t.personId, t.kind, t.effectiveFrom),
    check(
      'person_addresses_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const familyMembers = pgTable(
  'family_members',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    relation: text('relation').notNull(),
    fullName: text('full_name').notNull(),
    dateOfBirth: date('date_of_birth'),
    isDependent: boolean('is_dependent').notNull().default(false),
    occupation: text('occupation'),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [index('family_members_person_idx').on(t.personId), orgIsolation(t.orgId)],
);

export const nominationType = pgEnum('nomination_type', ['pf', 'gratuity', 'insurance']);

/**
 * One nominee of one nomination type. The shares of the rows in force for a person and type total
 * 100 % (10 000 basis points): checked by the service and by a deferred constraint trigger. A new
 * nomination closes the old rows and opens new ones.
 */
export const nominees = pgTable(
  'person_nominees',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    nominationType: nominationType('nomination_type').notNull(),
    fullName: text('full_name').notNull(),
    relation: text('relation').notNull(),
    dateOfBirth: date('date_of_birth'),
    /** Share in basis points (100 % = 10 000), so thirds can be written without floats. */
    shareBp: integer('share_bp').notNull(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('person_nominees_person_idx').on(t.personId, t.nominationType),
    check('person_nominees_share_ck', sql`${t.shareBp} between 1 and 10000`),
    check(
      'person_nominees_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const emergencyContacts = pgTable(
  'emergency_contacts',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    fullName: text('full_name').notNull(),
    relation: text('relation').notNull(),
    phone: text('phone').notNull(),
    alternatePhone: text('alternate_phone'),
    priority: integer('priority').notNull().default(1),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [index('emergency_contacts_person_idx').on(t.personId), orgIsolation(t.orgId)],
);

export const educationRecords = pgTable(
  'education_records',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    level: text('level').notNull(),
    qualification: text('qualification').notNull(),
    institution: text('institution').notNull(),
    boardOrUniversity: text('board_or_university'),
    yearOfPassing: integer('year_of_passing'),
    result: text('result'),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [index('education_records_person_idx').on(t.personId), orgIsolation(t.orgId)],
);

export const priorExperiences = pgTable(
  'prior_experiences',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    employer: text('employer').notNull(),
    designation: text('designation').notNull(),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date'),
    reasonForLeaving: text('reason_for_leaving'),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('prior_experiences_person_idx').on(t.personId),
    check('prior_experiences_dates_ck', sql`${t.toDate} is null or ${t.toDate} >= ${t.fromDate}`),
    orgIsolation(t.orgId),
  ],
);

export const identifierKind = pgEnum('person_identifier_kind', ['aadhaar', 'pan', 'uan', 'esic']);

/**
 * `pending`: proposed, waiting for a second person to approve; `active`: the value in force;
 * `superseded`: replaced by a later approved value; `rejected` / `withdrawn`: never became current.
 */
export const changeStatus = pgEnum('person_change_status', [
  'pending',
  'active',
  'superseded',
  'rejected',
  'withdrawn',
]);

/** Statutory identifiers. The value is only ever stored through `sealSensitive`. */
export const personIdentifiers = pgTable(
  'person_identifiers',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    kind: identifierKind('kind').notNull(),
    valueEnc: text('value_enc').notNull(),
    valueBidx: text('value_bidx').notNull(),
    valueLast4: text('value_last4').notNull(),
    status: changeStatus('status').notNull().default('pending'),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    /** The recorded consent an Aadhaar number was collected under (document_consents). */
    consentId: uuid('consent_id'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('person_identifiers_person_idx').on(t.personId, t.kind),
    // A value is on file once, for one person (pending or in force): duplicates are found by index.
    uniqueIndex('person_identifiers_value_uq')
      .on(t.orgId, t.kind, t.valueBidx)
      .where(sql`${t.status} in ('pending', 'active')`),
    uniqueIndex('person_identifiers_active_uq')
      .on(t.personId, t.kind)
      .where(sql`${t.status} = 'active'`),
    uniqueIndex('person_identifiers_pending_uq')
      .on(t.personId, t.kind)
      .where(sql`${t.status} = 'pending'`),
    check(
      'person_identifiers_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Salary bank account of a person; the number is sealed like an identifier. */
export const personBankAccounts = pgTable(
  'person_bank_accounts',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    accountHolderName: text('account_holder_name').notNull(),
    bankName: text('bank_name').notNull(),
    branch: text('branch'),
    ifsc: text('ifsc').notNull(),
    accountType: text('account_type').notNull().default('savings'),
    accountEnc: text('account_enc').notNull(),
    accountBidx: text('account_bidx').notNull(),
    accountLast4: text('account_last4').notNull(),
    status: changeStatus('status').notNull().default('pending'),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('person_bank_accounts_person_idx').on(t.personId),
    index('person_bank_accounts_bidx_idx').on(t.orgId, t.accountBidx),
    uniqueIndex('person_bank_accounts_active_uq')
      .on(t.personId)
      .where(sql`${t.status} = 'active'`),
    uniqueIndex('person_bank_accounts_pending_uq')
      .on(t.personId)
      .where(sql`${t.status} = 'pending'`),
    check(
      'person_bank_accounts_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const employmentType = pgEnum('employment_type', [
  'permanent',
  'fixed_term',
  'probation',
  'intern',
  'consultant',
]);

/** Job facts of one employment: employee code, joining, type, confirmation and exit dates. */
export const employmentDetails = pgTable(
  'employment_details',
  {
    id: id(),
    orgId: orgRef(),
    employmentId: uuid('employment_id')
      .notNull()
      .references(() => employments.id),
    /** Issued once from the `employee_code` number sequence; never reused or renumbered. */
    employeeCode: text('employee_code'),
    dateOfJoining: date('date_of_joining'),
    employmentType: employmentType('employment_type').notNull().default('permanent'),
    confirmationDate: date('confirmation_date'),
    exitDate: date('exit_date'),
    exitReason: text('exit_reason'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('employment_details_employment_uq').on(t.employmentId),
    uniqueIndex('employment_details_code_uq')
      .on(t.orgId, t.employeeCode)
      .where(sql`${t.employeeCode} is not null`),
    check(
      'employment_details_exit_ck',
      sql`${t.exitDate} is null or ${t.dateOfJoining} is null or ${t.exitDate} >= ${t.dateOfJoining}`,
    ),
    orgIsolation(t.orgId),
  ],
);

import { sql } from 'drizzle-orm';
import {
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
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { users } from './auth';
import { departments, legalEntities, locations, orgs } from './org';

/*
 * Organisation structure (WP-10). Position, person and employment are three separate records:
 *
 *   positions + position_versions   a seat: title, department, grade, entity, location, cost centre,
 *                                   reports-to and planning status, as effective-dated versions
 *   people                          an individual (optionally linked to a staff login)
 *   employments                     one person in one position for a date range
 *
 * "Filled" and "vacant" are never stored: a vacancy is an active position with no employment
 * covering the date.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);

/** Grade master: code, rank (0 = most senior, C-Suite) and label. The policy matrix lives in rule packs. ORG-01 */
export const grades = pgTable(
  'grades',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    label: text('label').notNull(),
    rank: integer('rank').notNull(),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [unique('grades_org_code_uq').on(t.orgId, t.code), orgIsolation(t.orgId)],
);

export const designations = pgTable(
  'designations',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [unique('designations_org_code_uq').on(t.orgId, t.code), orgIsolation(t.orgId)],
);

export const costCentres = pgTable(
  'cost_centres',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [unique('cost_centres_org_code_uq').on(t.orgId, t.code), orgIsolation(t.orgId)],
);

/** The seat itself: identity only. Everything that changes is in `position_versions`. ORG-02 */
export const positions = pgTable(
  'positions',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    /** Where an imported seat came from (e.g. `hierarchy:12`); makes re-importing a file a no-op. */
    importRef: text('import_ref'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('positions_org_code_uq').on(t.orgId, t.code),
    uniqueIndex('positions_import_ref_uq')
      .on(t.orgId, t.importRef)
      .where(sql`${t.importRef} is not null`),
    orgIsolation(t.orgId),
  ],
);

export const positionStatus = pgEnum('position_status', ['active', 'frozen', 'planned', 'closed']);

/**
 * Effective-dated attributes of a position. A change closes the current row (`effective_to` the
 * day before) and opens a new one, so title, department, grade and reporting line each keep their
 * history. Read "as of" a date with `effective_from <= d and (effective_to is null or >= d)`.
 */
export const positionVersions = pgTable(
  'position_versions',
  {
    id: id(),
    orgId: orgRef(),
    positionId: uuid('position_id')
      .notNull()
      .references(() => positions.id),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    status: positionStatus('status').notNull().default('active'),
    title: text('title').notNull(),
    designationId: uuid('designation_id').references(() => designations.id),
    departmentId: uuid('department_id')
      .notNull()
      .references(() => departments.id),
    gradeId: uuid('grade_id')
      .notNull()
      .references(() => grades.id),
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    locationId: uuid('location_id').references(() => locations.id),
    costCentreId: uuid('cost_centre_id').references(() => costCentres.id),
    reportsToPositionId: uuid('reports_to_position_id').references((): AnyPgColumn => positions.id),
    /** True while the reporting line is a proposal nobody has confirmed (import heuristic). */
    reportsToInferred: boolean('reports_to_inferred').notNull().default(false),
    /** The seat that leads its department; at most one per department on any date. */
    isDepartmentHead: boolean('is_department_head').notNull().default(false),
    changeRequestId: uuid('change_request_id'),
    changeReason: text('change_reason'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('position_versions_start_uq').on(t.positionId, t.effectiveFrom),
    index('position_versions_position_idx').on(t.positionId, t.effectiveFrom),
    index('position_versions_department_idx').on(t.orgId, t.departmentId),
    index('position_versions_reports_to_idx').on(t.reportsToPositionId),
    check(
      'position_versions_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    check(
      'position_versions_not_self_ck',
      sql`${t.reportsToPositionId} is null or ${t.reportsToPositionId} <> ${t.positionId}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** A person: minimal here (WP-12 extends it). Not a login and not a job. */
export const people = pgTable(
  'people',
  {
    id: id(),
    orgId: orgRef(),
    fullName: text('full_name').notNull(),
    workEmail: text('work_email'),
    /** Personal data: masked for viewers without `org.person.contact.read`, never written to logs. */
    phone: text('phone'),
    /** The staff login of this person, once one exists (later package). */
    userId: uuid('user_id').references(() => users.id),
    importRef: text('import_ref'),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('people_user_uq')
      .on(t.orgId, t.userId)
      .where(sql`${t.userId} is not null`),
    uniqueIndex('people_import_ref_uq')
      .on(t.orgId, t.importRef)
      .where(sql`${t.importRef} is not null`),
    index('people_name_idx').on(t.orgId, t.fullName),
    orgIsolation(t.orgId),
  ],
);

/** One person in one position for a date range. A seat is held by one person at a time. */
export const employments = pgTable(
  'employments',
  {
    id: id(),
    orgId: orgRef(),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id),
    positionId: uuid('position_id')
      .notNull()
      .references(() => positions.id),
    startDate: date('start_date').notNull(),
    endDate: date('end_date'),
    endReason: text('end_reason'),
    source: text('source').notNull().default('manual'),
    /**
     * Set on the closed row of a seat a person has left by moving (WP-55): it names the live
     * employment, whose id, pay, job facts and probation carry on. The live row's `start_date`
     * then means "in this seat since"; the start of service is the earliest along the chain.
     */
    continuedByEmploymentId: uuid('continued_by_employment_id').references(
      (): AnyPgColumn => employments.id,
    ),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('employments_position_idx').on(t.positionId, t.startDate),
    index('employments_person_idx').on(t.personId, t.startDate),
    index('employments_continued_by_idx').on(t.continuedByEmploymentId),
    check('employments_dates_ck', sql`${t.endDate} is null or ${t.endDate} >= ${t.startDate}`),
    check(
      'employments_continued_closed_ck',
      sql`${t.continuedByEmploymentId} is null or ${t.endDate} is not null`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Roles and responsibilities per position, versioned and append-only. ORG-09 */
export const positionDescriptions = pgTable(
  'position_descriptions',
  {
    id: id(),
    orgId: orgRef(),
    positionId: uuid('position_id')
      .notNull()
      .references(() => positions.id),
    version: integer('version').notNull(),
    summary: text('summary').notNull(),
    responsibilities: jsonb('responsibilities').$type<string[]>().notNull().default([]),
    requirements: text('requirements'),
    effectiveFrom: date('effective_from').notNull(),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('position_descriptions_version_uq').on(t.positionId, t.version),
    orgIsolation(t.orgId),
  ],
);

export const positionChangeKind = pgEnum('position_change_kind', [
  'create',
  'update',
  'freeze',
  'unfreeze',
  'close',
  'move',
  'reporting_line',
]);

export const positionChangeStatus = pgEnum('position_change_status', [
  'pending',
  'approved',
  'rejected',
  'sent_back',
  'withdrawn',
]);

/** A proposed structure change. Applied (a new position version) only when approved. */
export const positionChangeRequests = pgTable(
  'position_change_requests',
  {
    id: id(),
    orgId: orgRef(),
    kind: positionChangeKind('kind').notNull(),
    status: positionChangeStatus('status').notNull().default('pending'),
    /** Null for `create` until approved. */
    positionId: uuid('position_id').references(() => positions.id),
    /** The new version's values (title, departmentId, …) as proposed. */
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    effectiveFrom: date('effective_from').notNull(),
    reason: text('reason'),
    /** Label for lists and approval titles (a position title; never a person). */
    label: text('label').notNull(),
    /** Scope columns, copied from the payload so lists can be scoped. */
    departmentId: uuid('department_id').references(() => departments.id),
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('position_change_requests_status_idx').on(t.orgId, t.status),
    index('position_change_requests_position_idx').on(t.positionId),
    orgIsolation(t.orgId),
  ],
);

export const orgImportStatus = pgEnum('org_import_status', [
  'draft',
  'submitted',
  'committed',
  'rejected',
]);

/**
 * A hierarchy import in progress: the parsed workbook rows, the mapping and the decisions of the
 * person preparing it, and (once approved) what was committed. Holds personal data from the file,
 * which is never written to the audit log.
 */
export const orgImportBatches = pgTable(
  'org_import_batches',
  {
    id: id(),
    orgId: orgRef(),
    specKey: text('spec_key').notNull().default('org.hierarchy'),
    status: orgImportStatus('status').notNull().default('draft'),
    fileName: text('file_name').notNull(),
    fileSha256: text('file_sha256').notNull(),
    rows: jsonb('rows').$type<unknown[]>().notNull(),
    mapping: jsonb('mapping').$type<Record<string, unknown>>().notNull().default({}),
    decisions: jsonb('decisions').$type<Record<string, unknown>>().notNull().default({}),
    summary: jsonb('summary').$type<Record<string, unknown>>(),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    committedAt: timestamp('committed_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('org_import_batches_committed_uq')
      .on(t.orgId, t.fileSha256)
      .where(sql`${t.status} = 'committed'`),
    index('org_import_batches_status_idx').on(t.orgId, t.status),
    orgIsolation(t.orgId),
  ],
);

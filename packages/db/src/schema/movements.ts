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
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { departments, legalEntities, orgs } from './org';
import { employments, people, positionChangeRequests, positions } from './org-structure';

/*
 * Transfers, promotions and redesignations (WP-55, PPL-07). A movement is a request: it goes
 * through an approval route held as data and is applied on its effective date as new position
 * versions (through the organisation's position-change path) and, when the seat changes, by moving
 * the same employment to the new seat, with the time in the old one kept as a closed row.
 * Nothing is overwritten. Pay is not changed here: a marker tells the salary-revision package.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const personRef = () =>
  uuid('person_id')
    .notNull()
    .references(() => people.id);
const scopeColumns = () => ({
  legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
  departmentId: uuid('department_id').references(() => departments.id),
});

export const movementKind = pgEnum('movement_kind', ['transfer', 'promotion', 'redesignation']);

/** What the move changes on the seat the person will hold. Absent = unchanged. */
export interface MovementChanges {
  title?: string;
  designationId?: string | null;
  departmentId?: string;
  gradeId?: string;
  legalEntityId?: string | null;
  locationId?: string | null;
  reportsToPositionId?: string | null;
}

/** Names of a job on a date, kept for the letter and the timeline. */
export interface JobSnapshot {
  positionCode: string;
  title: string;
  designation: string | null;
  department: string;
  grade: string;
  entity: string | null;
  location: string | null;
  manager: string | null;
}

export const movements = pgTable(
  'movements',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    kind: movementKind('kind').notNull(),
    status: text('status').notNull().default('pending'),
    effectiveOn: date('effective_on').notNull(),
    fromEmploymentId: uuid('from_employment_id')
      .notNull()
      .references(() => employments.id),
    fromPositionId: uuid('from_position_id')
      .notNull()
      .references(() => positions.id),
    /** Null when the person stays in their seat. */
    toPositionId: uuid('to_position_id').references(() => positions.id),
    changes: jsonb('changes').$type<MovementChanges>().notNull().default({}),
    before: jsonb('before').$type<JobSnapshot>().notNull(),
    after: jsonb('after').$type<JobSnapshot>().notNull(),
    /** What happens to the people who report to the person: `stay`, `follow` or `reassign`. */
    teamHandling: text('team_handling'),
    teamToPositionId: uuid('team_to_position_id').references(() => positions.id),
    payRevision: boolean('pay_revision').notNull().default(false),
    reason: text('reason').notNull(),
    approvedBy: uuid('approved_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    appliedAt: timestamp('applied_at', { withTimezone: true }),
    /** The position change that wrote the person's seat values, when the move changed any. */
    changeRequestId: uuid('change_request_id').references(() => positionChangeRequests.id),
    /** Tries that a passing database or connection trouble cut short. */
    applyAttempts: integer('apply_attempts').notNull().default(0),
    /** Why the scheduled move could not be applied (a translation key). */
    failureCode: text('failure_code'),
    ...scopeColumns(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('movements_person_idx').on(t.personId, t.effectiveOn),
    index('movements_status_idx').on(t.orgId, t.status, t.effectiveOn),
    uniqueIndex('movements_open_uq')
      .on(t.personId)
      .where(sql`${t.status} in ('pending', 'sent_back', 'scheduled')`),
    check(
      'movements_status_ck',
      sql`${t.status} in ('pending', 'sent_back', 'scheduled', 'applied', 'rejected', 'withdrawn', 'cancelled', 'failed')`,
    ),
    check(
      'movements_team_ck',
      sql`${t.teamHandling} is null or ${t.teamHandling} in ('stay', 'follow', 'reassign')`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** "This move needs a pay revision": picked up by the salary revision package. */
export const movementPayMarkers = pgTable(
  'movement_pay_markers',
  {
    id: id(),
    orgId: orgRef(),
    movementId: uuid('movement_id')
      .notNull()
      .references(() => movements.id),
    personId: personRef(),
    employmentId: uuid('employment_id')
      .notNull()
      .references(() => employments.id),
    effectiveOn: date('effective_on').notNull(),
    status: text('status').notNull().default('pending'),
    handledBy: uuid('handled_by'),
    handledAt: timestamp('handled_at', { withTimezone: true }),
    /** Where it was handled (for example a revision id). */
    handledRef: text('handled_ref'),
    ...scopeColumns(),
    ...timestamps(),
  },
  (t) => [
    unique('movement_pay_markers_movement_uq').on(t.movementId),
    check('movement_pay_markers_status_ck', sql`${t.status} in ('pending', 'handled')`),
    orgIsolation(t.orgId),
  ],
);

/** The letter of an applied move, made by the worker from a template and signed by the person. */
export const movementLetters = pgTable(
  'movement_letters',
  {
    id: id(),
    orgId: orgRef(),
    movementId: uuid('movement_id')
      .notNull()
      .references(() => movements.id),
    personId: personRef(),
    status: text('status').notNull().default('queued'),
    documentId: uuid('document_id'),
    signingRequestId: uuid('signing_request_id'),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    ...scopeColumns(),
    ...timestamps(),
  },
  (t) => [
    unique('movement_letters_movement_uq').on(t.movementId),
    check(
      'movement_letters_status_ck',
      sql`${t.status} in ('queued', 'waiting_for_template', 'ready', 'acknowledged')`,
    ),
    orgIsolation(t.orgId),
  ],
);

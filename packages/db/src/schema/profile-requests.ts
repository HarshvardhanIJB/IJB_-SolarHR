import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { departments, legalEntities, orgs } from './org';
import { people } from './org-structure';

/*
 * Profile change requests (WP-55, PPL-06): a person asks for a change to their own record; HR sees
 * before and after and decides. Sealed values are never stored here: a request for an identifier or
 * a bank account points at WP-12's pending sealed row, and holds only masked text.
 * Also the one preference of the celebrations list (PPL-10).
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const personRef = () =>
  uuid('person_id')
    .notNull()
    .references(() => people.id);

export const personChangeRequests = pgTable(
  'person_change_requests',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    section: text('section').notNull(),
    status: text('status').notNull().default('pending'),
    effectiveFrom: date('effective_from').notNull(),
    /** Which part of the record it is about: only one request per part waits at a time. */
    fieldKey: text('field_key').notNull(),
    /** What is asked for (no sealed value). */
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    /** What was on record when it was asked. */
    before: jsonb('before').$type<Record<string, unknown>>().notNull().default({}),
    /** The pending identifier or bank row holding the sealed value. */
    sealedRecordId: uuid('sealed_record_id'),
    note: text('note'),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionComment: text('decision_comment'),
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    departmentId: uuid('department_id').references(() => departments.id),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('person_change_requests_person_idx').on(t.personId, t.status),
    index('person_change_requests_status_idx').on(t.orgId, t.status),
    uniqueIndex('person_change_requests_pending_uq')
      .on(t.personId, t.fieldKey)
      .where(sql`${t.status} = 'pending'`),
    check(
      'person_change_requests_status_ck',
      sql`${t.status} in ('pending', 'sent_back', 'approved', 'rejected', 'withdrawn')`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** A person may keep their birthday off the celebrations card and list (shown by default). */
export const personCelebrationPreferences = pgTable(
  'person_celebration_preferences',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    hideBirthday: boolean('hide_birthday').notNull().default(false),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('person_celebration_preferences_person_uq').on(t.personId),
    orgIsolation(t.orgId),
  ],
);

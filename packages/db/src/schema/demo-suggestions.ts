import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation } from './_shared';
import { orgs } from './org';

/*
 * Suggestions left by reviewers on the hosted demo site (DEMO_MODE only; the table exists in every
 * deployment but nothing writes to it unless demo mode is on). The page address, the viewer's
 * role and the time are recorded automatically, never typed. Rows are never edited except to mark
 * one as noted.
 */
export const demoSuggestions = pgTable(
  'demo_suggestions',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    /** Path and query of the screen the viewer was on, e.g. /staff/leave?tab=requests. */
    pagePath: text('page_path').notNull(),
    /** The viewer's role key at the time (hr_admin, employee, candidate, …). */
    roleKey: text('role_key').notNull(),
    body: text('body').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    notedAt: timestamp('noted_at', { withTimezone: true }),
    notedBy: uuid('noted_by'),
    ...makers(),
  },
  (t) => [
    orgIsolation(t.orgId),
    index('demo_suggestions_org_created_idx').on(t.orgId, t.createdAt),
    index('demo_suggestions_org_page_idx').on(t.orgId, t.pagePath),
  ],
);

/*
 * "This database is a demo." Written once by the release step, only on a freshly migrated database
 * that holds no organisation, person or login (see packages/core/src/auth/demo-marker.ts). Demo
 * mode (DEMO_MODE=true) refuses to start, and the release step refuses to run, against a database
 * without it, so the demo switches can never be turned on against real data. `org_id` is the demo
 * organisation's stable id; it has no foreign key because the marker is written before that
 * organisation exists.
 */
export const demoDatabaseMarker = pgTable(
  'demo_database_marker',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(),
    markedAt: timestamp('marked_at', { withTimezone: true }).notNull().defaultNow(),
    note: text('note').notNull().default('demo database: invented data only'),
  },
  (t) => [orgIsolation(t.orgId)],
);

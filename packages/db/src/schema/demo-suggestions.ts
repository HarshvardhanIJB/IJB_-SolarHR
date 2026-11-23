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

import { pgEnum, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { orgIsolation } from './_shared';
import { orgs } from './org';

/*
 * Reference data ledger (packages/core/src/reference): one row per item of reference data a release
 * gave an organisation (a role-permission grant, a workflow, a template, a pack, a setting row, a
 * numbered reference change). A key that is here is never applied again, so whatever a person did to
 * that item since (edited, removed, verified) stays as they left it. Rows are only ever inserted.
 */
export const referenceOutcome = pgEnum('reference_outcome', ['applied', 'adopted']);

export const referenceLedger = pgTable(
  'reference_ledger',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    /** `<module>:<kind>:<name>`, e.g. `leave:grant:hr_admin:leave.request.approve`. */
    key: text('key').notNull(),
    module: text('module').notNull(),
    /** applied: this release made the item; adopted: the item was already there and was left as it was. */
    outcome: referenceOutcome('outcome').notNull(),
    appliedAt: timestamp('applied_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.key] }), orgIsolation(t.orgId)],
);

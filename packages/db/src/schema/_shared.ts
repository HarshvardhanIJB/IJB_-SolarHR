import { sql, type SQL } from 'drizzle-orm';
import { pgPolicy, pgRole, timestamp, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';

/**
 * Database role used by every scoped (user-driven) transaction. The connection's login role
 * (the migration owner) switches to it with `SET LOCAL ROLE`, so row-level security applies to
 * application queries while migrations, seed and trusted system jobs run as the owner.
 * Created by migration 0001; drizzle-kit must not try to manage it.
 */
export const appRole = pgRole('solarhr_app').existing();

/** The org id of the current scoped transaction, or NULL (which matches no row) when unset. */
export const currentOrgIdSql = sql`nullif(current_setting('app.org_id', true), '')::uuid`;

/**
 * Row-level security policy that confines `solarhr_app` to the current org.
 * Every table with `org_id` must include it: `(t) => [orgIsolation(t.orgId)]`.
 * A test in packages/core fails if a table with `org_id` has RLS disabled.
 */
export function orgIsolation(orgColumn: AnyPgColumn): ReturnType<typeof pgPolicy> {
  const check: SQL = sql`${orgColumn} = ${currentOrgIdSql}`;
  return pgPolicy('org_isolation', {
    as: 'permissive',
    for: 'all',
    to: appRole,
    using: check,
    withCheck: check,
  });
}

export const id = () => uuid('id').primaryKey().defaultRandom();

export const timestamps = () => ({
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

/** Maker columns: who created / last changed the row (maker-checker needs `createdBy`). */
export const makers = () => ({
  createdBy: uuid('created_by'),
  updatedBy: uuid('updated_by'),
});

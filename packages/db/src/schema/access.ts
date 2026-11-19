import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  pgEnum,
  pgTable,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { users } from './auth';
import { orgs } from './org';

/** all > entity > department > team > self. */
export const scopeType = pgEnum('scope_type', ['all', 'entity', 'department', 'team', 'self']);
/** A role permission can only narrow to a reference-free scope. */
export const scopeLimit = pgEnum('scope_limit', ['team', 'self']);

/** System roles are seeded; custom roles are created by admins. CORE-03 */
export const roles = pgTable(
  'roles',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    key: text('key').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    isSystem: boolean('is_system').notNull().default(false),
    ...makers(),
    ...timestamps(),
  },
  (t) => [unique('roles_org_key_uq').on(t.orgId, t.key), orgIsolation(t.orgId)],
);

/**
 * Permissions granted by a role. `permission` is a catalogue key (`core.department.read`) or a
 * wildcard (`core.*`, `*`). `scope_limit` narrows the assignment's scope for this permission only,
 * e.g. an "employee" role assigned at org level that may read users only at `self`.
 */
export const rolePermissions = pgTable(
  'role_permissions',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    permission: text('permission').notNull(),
    scopeLimit: scopeLimit('scope_limit'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('role_permissions_role_permission_uq').on(t.roleId, t.permission),
    orgIsolation(t.orgId),
  ],
);

/**
 * A user holds a role within a scope. `scope_ref` is the legal entity id (entity scope) or the
 * department id (department scope, includes child departments); null for all/team/self.
 * Effective-dated: revoke by setting `effective_to`.
 */
export const roleAssignments = pgTable(
  'role_assignments',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id),
    scopeType: scopeType('scope_type').notNull(),
    scopeRef: uuid('scope_ref'),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('role_assignments_user_idx').on(t.userId),
    check(
      'role_assignments_scope_ref_ck',
      sql`(${t.scopeType} in ('entity', 'department')) = (${t.scopeRef} is not null)`,
    ),
    check(
      'role_assignments_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedStatutoryRules } from '@solarhr/module-rules/seed';
import { seedCompensation } from './seed';

export { REVIEWER_EMAIL, DEMO_PAID_SEATS } from './seed';

/**
 * Adds the statutory rule packs (the demo structure is checked against them), permissions,
 * workflows, the policy packs and the demo structure to a seeded test database.
 */
export async function seedCompensationForTest(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  options: { demoData?: boolean } = {},
) {
  await t.client.db.transaction((tx) => seedStatutoryRules(tx, t.orgId));
  return seedCompensation(t.client.db, t.orgId, options);
}

import { randomBytes } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import { users } from '@solarhr/db';
import { loadActor, provisionStaffUser, systemActor, type Actor } from '@solarhr/core';

const digits = (n: number) => Array.from(randomBytes(n), (b) => b % 10).join('');

export interface TestStaff {
  id: string;
  name: string;
  email: string;
  actor: () => Promise<Actor>;
}

/** A new staff login (invented person) holding `roleKey` org-wide, or in one department / entity. */
export async function createCompStaff(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  input: {
    name: string;
    roleKey: string;
    scope?: 'all' | { department: string } | { entity: string };
    password?: string;
  },
): Promise<TestStaff> {
  const { db, pool } = t.client;
  const suffix = randomBytes(4).toString('hex');
  const email = `comp-${suffix}@demo.solarhr.test`;
  const { id } = await provisionStaffUser(db, systemActor(t.orgId), {
    name: input.name,
    email,
    phoneNumber: `+919${digits(9)}`,
    ...(input.password ? { password: input.password } : {}),
  });
  const scope = input.scope ?? 'all';
  const [scopeType, table, column] =
    scope === 'all'
      ? (['all', null, null] as const)
      : 'department' in scope
        ? (['department', 'departments', scope.department] as const)
        : (['entity', 'legal_entities', scope.entity] as const);
  await pool.query(
    `insert into role_assignments (org_id, user_id, role_id, scope_type, scope_ref, effective_from)
     select $1, $2, r.id, $3::scope_type,
            ${table ? `(select x.id from ${table} x where x.org_id = $1 and x.code = $5)` : 'null'},
            '2024-04-01'
       from roles r where r.org_id = $1 and r.key = $4`,
    table
      ? [t.orgId, id, scopeType, input.roleKey, column]
      : [t.orgId, id, scopeType, input.roleKey],
  );
  return {
    id,
    name: input.name,
    email,
    actor: () => loadActor(db, { orgId: t.orgId, userId: id }),
  };
}

/** The actor of a seeded user by e-mail (the compensation reviewer has no key in core's seed). */
export async function actorByEmail(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  email: string,
): Promise<Actor> {
  const [user] = await t.client.db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.orgId, t.orgId), eq(users.email, email)));
  if (!user) throw new Error(`No user ${email}`);
  return loadActor(t.client.db, { orgId: t.orgId, userId: user.id });
}

import { randomUUID } from 'node:crypto';
import { eq } from '@solarhr/db/orm';
import { people, roleAssignments, users } from '@solarhr/db';
import { loadActor, type Actor } from '@solarhr/core';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedStatutoryRules } from '@solarhr/module-rules/seed';
import { seedAttendance } from './seed';

export { SELFIE_CONSENT_TEXT } from './seed';

/**
 * Adds the statutory rule packs (working hours are read for flags), permissions, workflows, the
 * attendance policy with demo values, shifts and the default roster to a seeded test database.
 */
export async function seedAttendanceForTest(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  options: { demoData?: boolean } = {},
) {
  await t.client.db.transaction((tx) => seedStatutoryRules(tx, t.orgId));
  return seedAttendance(t.client.db, t.orgId, options);
}

/**
 * Gives a seeded login a role (org-wide) so its attendance grants apply. The seeded `employee`
 * and `manager` logins hold the people seats POS-0005 and POS-0004 but, by design of the base
 * seed, `employee` holds no role at all.
 */
export async function grantRole(
  t: Pick<SeededTestDatabase, 'client' | 'orgId' | 'id' | 'userId' | 'actor'>,
  userKey: string,
  roleKey: string,
  scope: { type: 'all' | 'department'; ref?: string } = { type: 'all' },
): Promise<Actor> {
  await t.client.db
    .insert(roleAssignments)
    .values({
      orgId: t.orgId,
      userId: t.userId(userKey),
      roleId: t.id(`role:${roleKey}`),
      scopeType: scope.type,
      scopeRef: scope.ref ?? null,
      effectiveFrom: '2024-04-01',
    })
    .onConflictDoNothing();
  return t.actor(userKey);
}

/** A new staff login with the employee role, linked to an existing person. */
export async function addEmployeeLogin(
  t: Pick<SeededTestDatabase, 'client' | 'orgId' | 'id'>,
  input: { name: string; personId: string; roleKey?: string },
): Promise<Actor> {
  const db = t.client.db;
  const id = randomUUID();
  await db.insert(users).values({
    id,
    orgId: t.orgId,
    name: input.name,
    email: `${id.slice(0, 8)}@demo.solarhr.test`,
    emailVerified: true,
    phoneNumber: `+91900009${String(Math.floor(Math.random() * 1e4)).padStart(4, '0')}`,
    phoneNumberVerified: true,
    userType: 'staff',
  });
  await db.insert(roleAssignments).values({
    orgId: t.orgId,
    userId: id,
    roleId: t.id(`role:${input.roleKey ?? 'employee'}`),
    scopeType: 'all',
    effectiveFrom: '2024-04-01',
  });
  await db.update(people).set({ userId: id }).where(eq(people.id, input.personId));
  return loadActor(db, { orgId: t.orgId, userId: id });
}

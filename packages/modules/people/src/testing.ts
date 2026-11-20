import { randomUUID } from 'node:crypto';
import { eq } from '@solarhr/db/orm';
import { people, roleAssignments, users } from '@solarhr/db';
import { loadActor, type Actor } from '@solarhr/core';
import { createSeededTestDatabase, type SeededTestDatabase } from '@solarhr/core/testing';

/**
 * Test helpers for this module: the seeded demo organisation (invented people with profile data,
 * see `packages/core/src/seed/people.ts`) in a throw-away database.
 */
export { createSeededTestDatabase, type SeededTestDatabase };

/** Seed id of the invented person who holds a seat (by seat code, e.g. `POS-0005`). */
export const seatPerson = (t: SeededTestDatabase, seatCode: string) => t.id(`person:${seatCode}`);

/**
 * A new staff user holding `role` in the given scope, linked to an existing person (so reporting
 * line and "self" scopes resolve). Returns the loaded actor. Test databases only.
 */
export async function addStaffUser(
  t: SeededTestDatabase,
  input: {
    name: string;
    role: string;
    scope: 'all' | 'entity' | 'department';
    ref?: string;
    /** Person row to link the login to; null for a login without a person. */
    personId: string | null;
  },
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
  const roleId = t.id(`role:${input.role}`);
  await db.insert(roleAssignments).values({
    orgId: t.orgId,
    userId: id,
    roleId,
    scopeType: input.scope,
    scopeRef: input.ref ?? null,
    effectiveFrom: '2024-04-01',
  });
  await db.insert(roleAssignments).values({
    orgId: t.orgId,
    userId: id,
    roleId: t.id('role:employee'),
    scopeType: 'all',
    effectiveFrom: '2024-04-01',
  });
  if (input.personId) {
    await db.update(people).set({ userId: id }).where(eq(people.id, input.personId));
  }
  return loadActor(db, { orgId: t.orgId, userId: id });
}

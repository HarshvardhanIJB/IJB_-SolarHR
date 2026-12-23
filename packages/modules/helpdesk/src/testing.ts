import { randomUUID } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  committeeChanges,
  committeeMembers,
  committees,
  roleAssignments,
  roles,
  users,
} from '@solarhr/db';
import { loadActor, type Actor } from '@solarhr/core';
import { nextTestPhone, type SeededTestDatabase } from '@solarhr/core/testing';
import { seedHelpdeskReference } from './seed';

export {
  addEmployeeLogin,
  createTeamFixture,
  removeTeamFixture,
  type TeamFixture,
} from '@solarhr/module-period-close/testing';

type Handle = Pick<SeededTestDatabase, 'client' | 'orgId' | 'id' | 'userId' | 'actor'>;

/** Adds the helpdesk reference data (permissions, committees, categories, packs, workflow) to a seeded test database. */
export async function seedHelpdeskForTest(t: Pick<SeededTestDatabase, 'client' | 'orgId'>) {
  return seedHelpdeskReference(t.client.db, t.orgId);
}

/** A new active staff login holding one role (organisation-wide). Not linked to a person. */
export async function addLogin(
  t: Handle,
  input: { name: string; roleKey: string },
): Promise<Actor & { userId: string }> {
  const id = randomUUID();
  const [role] = await t.client.db
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.orgId, t.orgId), eq(roles.key, input.roleKey)));
  await t.client.db.insert(users).values({
    id,
    orgId: t.orgId,
    name: input.name,
    email: `${id}@demo.solarhr.test`,
    emailVerified: true,
    phoneNumber: await nextTestPhone(t.client.pool),
    phoneNumberVerified: true,
    userType: 'staff',
  });
  await t.client.db.insert(roleAssignments).values({
    orgId: t.orgId,
    userId: id,
    roleId: role!.id,
    scopeType: 'all',
    effectiveFrom: '2024-04-01',
  });
  const actor = await loadActor(t.client.db, { orgId: t.orgId, userId: id });
  return actor as Actor & { userId: string };
}

/**
 * Puts a user on a committee the way a real change would be recorded: proposed by one user and
 * approved by another (the database refuses anything else). For tests that need a committee
 * without walking the approval engine.
 */
export async function seatMember(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  input: {
    kind: 'grievance' | 'posh';
    userId: string;
    role: 'presiding' | 'member' | 'external';
    proposedBy: string;
    decidedBy: string;
    joinedAt?: Date;
  },
): Promise<void> {
  const db = t.client.db;
  const [committee] = await db
    .select({ id: committees.id })
    .from(committees)
    .where(and(eq(committees.orgId, t.orgId), eq(committees.kind, input.kind)));
  const changeId = randomUUID();
  await db.insert(committeeChanges).values({
    id: changeId,
    orgId: t.orgId,
    committeeId: committee!.id,
    kind: 'add',
    userId: input.userId,
    memberRole: input.role,
    reason: 'Test committee',
    status: 'approved',
    proposedBy: input.proposedBy,
    decidedBy: input.decidedBy,
    decidedAt: new Date(),
  });
  await db.insert(committeeMembers).values({
    orgId: t.orgId,
    committeeId: committee!.id,
    userId: input.userId,
    role: input.role,
    changeId,
    ...(input.joinedAt ? { joinedAt: input.joinedAt } : {}),
  });
}

/** Gives a seeded login a role (organisation-wide) and returns the reloaded actor. */
export async function grantRole(t: Handle, userKey: string, roleKey: string): Promise<Actor> {
  await t.client.db
    .insert(roleAssignments)
    .values({
      orgId: t.orgId,
      userId: t.userId(userKey),
      roleId: t.id(`role:${roleKey}`),
      scopeType: 'all',
      effectiveFrom: '2024-04-01',
    })
    .onConflictDoNothing();
  return t.actor(userKey);
}

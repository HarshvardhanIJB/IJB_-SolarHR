import { hashPassword } from 'better-auth/crypto';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  accounts,
  orgs,
  roleAssignments,
  roles,
  sessions,
  users,
  type Database,
  type Executor,
} from '@solarhr/db';
import type { Actor } from '../access/actor';
import { writeAudit } from '../audit/audit';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { PHONE_E164 } from './auth';

export interface StaffUserInput {
  name: string;
  email: string;
  phoneNumber?: string | null;
  /** Initial password; omit to create the account without one (set via reset flow). */
  password?: string;
}

/**
 * Creates a staff login with an optional credential password, audited as `actor`.
 * Staff never self-register. Runs on the owner connection because the app role may not insert users.
 * Callers must have checked `core.user.manage` for the actor.
 */
export async function provisionStaffUser(
  db: Database,
  actor: Actor,
  input: StaffUserInput,
): Promise<{ id: string }> {
  const email = input.email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    throw new ValidationError('errors.core.user.email');
  if (input.phoneNumber && !PHONE_E164.test(input.phoneNumber)) {
    throw new ValidationError('errors.core.user.phone');
  }
  const passwordHash = input.password ? await hashPassword(input.password) : null;
  return db.transaction(async (tx) => {
    const [existing] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
    if (existing) throw new ConflictError('errors.core.user.exists');
    const [user] = await tx
      .insert(users)
      .values({
        orgId: actor.orgId,
        name: input.name,
        email,
        emailVerified: true,
        phoneNumber: input.phoneNumber ?? null,
        phoneNumberVerified: Boolean(input.phoneNumber),
        userType: 'staff',
      })
      .returning();
    if (passwordHash) {
      await tx.insert(accounts).values({
        orgId: actor.orgId,
        userId: user!.id,
        accountId: user!.id,
        providerId: 'credential',
        password: passwordHash,
      });
    }
    await writeAudit(tx, actor, {
      action: 'create',
      entityType: 'core.user',
      entityId: user!.id,
      after: user!,
    });
    return { id: user!.id };
  });
}

/** Org id for a slug (deployment configuration: AUTH_ORG_SLUG). */
export async function findOrgIdBySlug(db: Database, slug: string): Promise<string> {
  const [org] = await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.slug, slug));
  if (!org) throw new NotFoundError('errors.core.orgNotFound', `No org with slug "${slug}"`);
  return org.id;
}

export interface EmployeeLoginInput {
  name: string;
  email: string;
  /** The role the login gets (org-wide), for example the starter employee role. */
  roleKey: string;
  /** The date the role starts (YYYY-MM-DD). */
  effectiveFrom: string;
  /**
   * The candidate login of the same person, if any. Its phone number moves to the new staff login (a
   * number belongs to one login), and it is made inactive with its sessions ended, so the same phone
   * on the candidate sign-in never makes a second account.
   */
  candidateUserId?: string | null;
}

/**
 * Creates the staff login of a new employee on the caller's own transaction, so it commits or rolls back
 * with the work that asked for it (a conversion). It has no password: the person sets the first one with
 * the phone code through the reset flow, then enrols the second factor. The role is assigned from
 * `effectiveFrom`. Audited as `actor`. The caller must have checked authority, as for `provisionStaffUser`.
 *
 * The application role may not insert users, so this is the one place that switches to the table
 * owner's rights, for the work below only; the role is put back on every path, also when something fails.
 */
export async function provisionEmployeeLogin(
  tx: Executor,
  actor: Actor,
  input: EmployeeLoginInput,
): Promise<{ id: string; phoneNumber: string | null }> {
  const email = input.email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    throw new ValidationError('errors.core.user.email');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveFrom))
    throw new ValidationError('errors.core.badDate');
  await tx.execute(sql`reset role`);
  try {
    const [existing] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
    if (existing) throw new ConflictError('errors.core.user.exists');
    const [role] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, actor.orgId), eq(roles.key, input.roleKey)));
    if (!role) throw new NotFoundError('errors.core.roleNotFound');
    let phone: string | null = null;
    let phoneVerified = false;
    if (input.candidateUserId) {
      const [candidate] = await tx
        .select()
        .from(users)
        .where(
          and(
            eq(users.id, input.candidateUserId),
            eq(users.orgId, actor.orgId),
            eq(users.userType, 'candidate'),
          ),
        );
      if (!candidate) throw new NotFoundError();
      phone = candidate.phoneNumber;
      phoneVerified = candidate.phoneNumberVerified;
      await tx
        .update(users)
        .set({ phoneNumber: null, phoneNumberVerified: false, status: 'disabled' })
        .where(eq(users.id, candidate.id));
      await tx.delete(sessions).where(eq(sessions.userId, candidate.id));
      await writeAudit(tx, actor, {
        action: 'core.user.deactivate',
        entityType: 'core.user',
        entityId: candidate.id,
        before: { status: candidate.status },
        after: { status: 'disabled' },
        metadata: { reason: 'became_staff', phoneMoved: phone !== null },
      });
    }
    const [user] = await tx
      .insert(users)
      .values({
        orgId: actor.orgId,
        name: input.name,
        email,
        emailVerified: true,
        phoneNumber: phone,
        phoneNumberVerified: phone !== null && phoneVerified,
        userType: 'staff',
      })
      .returning();
    await tx.insert(roleAssignments).values({
      orgId: actor.orgId,
      userId: user!.id,
      roleId: role.id,
      scopeType: 'all',
      effectiveFrom: input.effectiveFrom,
    });
    await writeAudit(tx, actor, {
      action: 'create',
      entityType: 'core.user',
      entityId: user!.id,
      after: user!,
    });
    return { id: user!.id, phoneNumber: phone };
  } finally {
    await tx.execute(sql`set local role solarhr_app`).catch(() => undefined);
  }
}

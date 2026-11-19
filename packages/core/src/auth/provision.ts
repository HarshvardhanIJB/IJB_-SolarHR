import { hashPassword } from 'better-auth/crypto';
import { eq } from '@solarhr/db/orm';
import { accounts, orgs, users, type Database } from '@solarhr/db';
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

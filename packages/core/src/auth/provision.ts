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

/** A role assignment ended by an exit, with the end it had before, so a withdrawal can put it back. */
export interface ExitEndedAssignment {
  id: string;
  effectiveTo: string | null;
}

export type ExitAccessChange =
  | {
      /**
       * The person has left: every role assignment still running after `lastWorkingDay` ends on it,
       * the `formerRoleKey` role holds from the next day until `accessUntil`, and every session ends.
       */
      mode: 'leave';
      userId: string;
      lastWorkingDay: string;
      formerRoleKey: string;
      accessUntil: string;
    }
  | {
      /** The former-employee access is over: the login is disabled and its sessions end. */
      mode: 'disable';
      userId: string;
      formerRoleKey: string;
    }
  | {
      /**
       * The exit was withdrawn (or the employment reopened): the assignments `leave` ended get their
       * earlier end back, the former-employee role is taken away and a disabled login is active again.
       */
      mode: 'restore';
      userId: string;
      formerRoleKey: string;
      endedAssignments: readonly ExitEndedAssignment[];
    };

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const nextDay = (iso: string) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * The one place a login changes because its person left the organisation (WP-54). Runs on the
 * caller's transaction so it commits with the exit work that asked for it, audited as `actor`
 * (`core.user.exit_access`, mode, assignments and status before and after; never anything personal).
 * Like `provisionEmployeeLogin`, it switches to the table owner's rights for the work below only (the
 * application role may not change role assignments of other users), and puts the role back on every
 * path. The caller must have checked authority (offboarding: an approved exit case of this person).
 */
export async function changeExitAccess(
  tx: Executor,
  actor: Actor,
  change: ExitAccessChange,
): Promise<{ endedAssignments: ExitEndedAssignment[] }> {
  if (change.mode === 'leave') {
    if (!ISO_DAY.test(change.lastWorkingDay) || !ISO_DAY.test(change.accessUntil))
      throw new ValidationError('errors.core.badDate');
    if (change.accessUntil <= change.lastWorkingDay)
      throw new ValidationError('errors.core.badDate');
  }
  await tx.execute(sql`reset role`);
  try {
    const [user] = await tx
      .select()
      .from(users)
      .where(and(eq(users.id, change.userId), eq(users.orgId, actor.orgId)));
    if (!user || user.userType !== 'staff') throw new NotFoundError();
    const [former] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, actor.orgId), eq(roles.key, change.formerRoleKey)));
    if (!former) throw new NotFoundError('errors.core.roleNotFound');
    const held = await tx
      .select()
      .from(roleAssignments)
      .where(and(eq(roleAssignments.orgId, actor.orgId), eq(roleAssignments.userId, user.id)));
    const ended: ExitEndedAssignment[] = [];
    let status = user.status;

    if (change.mode === 'leave') {
      const lwd = change.lastWorkingDay;
      for (const row of held) {
        if (row.roleId === former.id) continue;
        if (row.effectiveTo !== null && row.effectiveTo <= lwd) continue;
        // An assignment that would only start after the exit ends the day it starts: it never holds
        // after the last working day it would have outlived.
        const end = row.effectiveFrom > lwd ? row.effectiveFrom : lwd;
        await tx
          .update(roleAssignments)
          .set({ effectiveTo: end, updatedBy: actor.userId })
          .where(eq(roleAssignments.id, row.id));
        ended.push({ id: row.id, effectiveTo: row.effectiveTo });
      }
      const from = nextDay(lwd);
      const open = held.find((r) => r.roleId === former.id && r.effectiveFrom === from);
      if (open)
        await tx
          .update(roleAssignments)
          .set({ effectiveTo: change.accessUntil, updatedBy: actor.userId })
          .where(eq(roleAssignments.id, open.id));
      else
        await tx.insert(roleAssignments).values({
          orgId: actor.orgId,
          userId: user.id,
          roleId: former.id,
          scopeType: 'all',
          effectiveFrom: from,
          effectiveTo: change.accessUntil,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
    } else if (change.mode === 'disable') {
      status = 'disabled';
      await tx.update(users).set({ status: 'disabled' }).where(eq(users.id, user.id));
    } else {
      for (const back of change.endedAssignments) {
        const row = held.find((r) => r.id === back.id);
        if (!row) continue;
        await tx
          .update(roleAssignments)
          .set({ effectiveTo: back.effectiveTo, updatedBy: actor.userId })
          .where(eq(roleAssignments.id, row.id));
      }
      // The former-employee role came only from the exit: it goes with it.
      await tx
        .delete(roleAssignments)
        .where(and(eq(roleAssignments.userId, user.id), eq(roleAssignments.roleId, former.id)));
      if (user.status === 'disabled') {
        status = 'active';
        await tx.update(users).set({ status: 'active' }).where(eq(users.id, user.id));
      }
    }
    if (change.mode !== 'restore') await tx.delete(sessions).where(eq(sessions.userId, user.id));
    await writeAudit(tx, actor, {
      action: 'core.user.exit_access',
      entityType: 'core.user',
      entityId: user.id,
      before: { status: user.status },
      after: { status },
      metadata: {
        mode: change.mode,
        assignments:
          change.mode === 'restore'
            ? change.endedAssignments.map((a) => a.id)
            : ended.map((a) => a.id),
        ...(change.mode === 'leave'
          ? { lastWorkingDay: change.lastWorkingDay, accessUntil: change.accessUntil }
          : {}),
      },
    });
    return { endedAssignments: ended };
  } finally {
    await tx.execute(sql`set local role solarhr_app`).catch(() => undefined);
  }
}

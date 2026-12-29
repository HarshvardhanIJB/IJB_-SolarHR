import { hashPassword } from 'better-auth/crypto';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  accounts,
  orgs,
  roleAssignments,
  rolePermissions,
  roles,
  sessions,
  users,
  type Database,
  type ExitAccessRecord,
  type Executor,
} from '@solarhr/db';
import { endCalendarFeed } from '../notifications/calendar-feed';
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

/** A role as data: what `ensureRole` creates when an organisation does not have it. */
export interface RoleSpec {
  key: string;
  name: string;
  description: string;
  /** Each permission with the scope it is limited to (null: the assignment's own). */
  permissions: readonly (readonly [string, 'team' | 'self' | null])[];
}

/**
 * The id of the role `spec.key`, creating the role with its permissions when the organisation does
 * not have it. An existing role is left exactly as it is. Needs the table owner's rights (a seed,
 * or `changeExitAccess`).
 */
export async function ensureRole(
  ex: Executor,
  orgId: string,
  spec: RoleSpec,
  ids?: { role: string; permission: (permission: string) => string },
): Promise<string> {
  const [created] = await ex
    .insert(roles)
    .values({
      ...(ids ? { id: ids.role } : {}),
      orgId,
      key: spec.key,
      name: spec.name,
      description: spec.description,
      isSystem: true,
    })
    .onConflictDoNothing()
    .returning({ id: roles.id });
  if (!created) {
    const [found] = await ex
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, spec.key)));
    if (!found) throw new NotFoundError('errors.core.roleNotFound');
    return found.id;
  }
  for (const [permission, scopeLimit] of spec.permissions)
    await ex
      .insert(rolePermissions)
      .values({
        ...(ids ? { id: ids.permission(permission) } : {}),
        orgId,
        roleId: created.id,
        permission,
        scopeLimit,
      })
      .onConflictDoNothing();
  return created.id;
}

/** The role whose holders give roles to others (the seed's "System administrator"). */
const ADMIN_ROLE_KEY = 'admin';

/**
 * One change to the organisation's administrators at a time (an exit, a removal, a disable): taken
 * before the last-administrator check, so two of them committed together cannot each still see the
 * other as an administrator. Released when the transaction ends.
 */
export async function lockAdministrators(tx: Executor, orgId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`solarhr:last-admin:${orgId}`}))`);
}

/**
 * True when the user is an administrator and nobody else would be one on `day`: their exit would
 * leave the organisation with no one able to give roles. Only another active administrator whose
 * role has no end date counts: one already due to end is no successor.
 */
export async function isOnlyAdministrator(
  ex: Executor,
  orgId: string,
  userId: string,
  day: string,
): Promise<boolean> {
  const held = await ex
    .select({
      userId: roleAssignments.userId,
      from: roleAssignments.effectiveFrom,
      to: roleAssignments.effectiveTo,
      status: users.status,
    })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .innerJoin(users, eq(users.id, roleAssignments.userId))
    .where(
      and(
        eq(roleAssignments.orgId, orgId),
        eq(roles.key, ADMIN_ROLE_KEY),
        eq(users.userType, 'staff'),
      ),
    );
  const before = previousDay(day);
  const mine = held.some((r) => r.userId === userId && (r.to === null || r.to >= before));
  const another = held.some(
    (r) => r.userId !== userId && r.status === 'active' && r.from <= day && r.to === null,
  );
  return mine && !another;
}

export type ExitAccessChange =
  | {
      /**
       * The person has left: every role assignment still running after `lastWorkingDay` ends on it,
       * those that would start later are removed and every session ends. Then `formerRole` (created
       * if missing) holds from the next day until `accessUntil`.
       */
      mode: 'leave';
      userId: string;
      lastWorkingDay: string;
      formerRole: RoleSpec;
      /** Null when how long the access lasts is not known: no former access is given. */
      accessUntil: string | null;
      /** A second try at the former access alone: assignments made since are not touched. */
      formerOnly?: boolean;
    }
  | {
      /**
       * The former-employee access is over: the login is disabled and its sessions end, unless the
       * person holds another role on `today` or later.
       */
      mode: 'disable';
      userId: string;
      formerRoleKey: string;
      today: string;
      /** A death: the sign-in closes whatever roles still run. */
      evenWithRoles?: boolean;
    }
  | {
      /**
       * The former-employee access lasts until `accessUntil` at least: the assignment that runs is
       * given that end when its own is earlier, else a new one starts on `from`. A disabled login is
       * opened only with `openLogin` (the exit itself closed it, never someone by hand). Refused
       * (nothing changes, `formerGranted` false) when any other role still runs, which opening the
       * login would give back too, or when it is disabled without `openLogin`.
       */
      mode: 'reopen';
      userId: string;
      formerRole: RoleSpec;
      from: string;
      accessUntil: string;
      openLogin: boolean;
    }
  | {
      /**
       * The exit was withdrawn (or the employment reopened): what the exit changed is put back,
       * and only that. An assignment changed by hand since is left as it is and reported.
       */
      mode: 'restore';
      userId: string;
      record: ExitAccessRecord;
    };

export interface ExitAccessResult {
  /** What this call changed: add it to what is already kept, never write it over that. */
  record: ExitAccessRecord;
  /** leave, reopen: false when the former access was not given (leave: everything else was done). */
  formerGranted: boolean;
  /** disable, reopen: true when the person holds roles again, so the login was left alone. */
  stillStaff: boolean;
  /** restore: the assignments left alone because they were changed since the exit. */
  skipped: string[];
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const shiftDay = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const nextDay = (iso: string) => shiftDay(iso, 1);
const previousDay = (iso: string) => shiftDay(iso, -1);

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
): Promise<ExitAccessResult> {
  if (change.mode === 'leave') {
    if (!ISO_DAY.test(change.lastWorkingDay)) throw new ValidationError('errors.core.badDate');
    if (
      change.accessUntil !== null &&
      (!ISO_DAY.test(change.accessUntil) || change.accessUntil <= change.lastWorkingDay)
    )
      throw new ValidationError('errors.core.badDate');
  }
  if (
    change.mode === 'reopen' &&
    (!ISO_DAY.test(change.from) ||
      !ISO_DAY.test(change.accessUntil) ||
      change.accessUntil < change.from)
  )
    throw new ValidationError('errors.core.badDate');
  const result: ExitAccessResult = {
    record: { ended: [], removed: [], former: null, disabled: false },
    formerGranted: false,
    stillStaff: false,
    skipped: [],
  };
  const { record, skipped } = result;
  await tx.execute(sql`reset role`);
  try {
    // The same lock as a removal of an administrator: an exit and a removal cannot both leave none.
    await lockAdministrators(tx, actor.orgId);
    const [user] = await tx
      .select()
      .from(users)
      .where(and(eq(users.id, change.userId), eq(users.orgId, actor.orgId)));
    if (!user || user.userType !== 'staff') throw new NotFoundError();
    const held = await tx
      .select()
      .from(roleAssignments)
      .where(and(eq(roleAssignments.orgId, actor.orgId), eq(roleAssignments.userId, user.id)));
    const roleIdOf = async (key: string) =>
      (
        await tx
          .select({ id: roles.id })
          .from(roles)
          .where(and(eq(roles.orgId, actor.orgId), eq(roles.key, key)))
      )[0]?.id;
    let status = user.status;

    if (change.mode === 'leave') {
      const lwd = change.lastWorkingDay;
      const from = nextDay(lwd);
      const formerId = await roleIdOf(change.formerRole.key);
      if (!change.formerOnly) {
        if (await isOnlyAdministrator(tx, actor.orgId, user.id, from))
          throw new ConflictError('errors.core.onlyAdministrator');
        // The part that must not fail on anything else: staff roles and sessions first.
        for (const row of held) {
          if (row.roleId === formerId) continue;
          if (row.effectiveFrom > lwd) {
            await tx.delete(roleAssignments).where(eq(roleAssignments.id, row.id));
            record.removed.push({
              id: row.id,
              roleId: row.roleId,
              scopeType: row.scopeType,
              scopeRef: row.scopeRef,
              effectiveFrom: row.effectiveFrom,
              effectiveTo: row.effectiveTo,
            });
            continue;
          }
          if (row.effectiveTo !== null && row.effectiveTo <= lwd) continue;
          await tx
            .update(roleAssignments)
            .set({ effectiveTo: lwd, updatedBy: actor.userId })
            .where(eq(roleAssignments.id, row.id));
          record.ended.push({ id: row.id, effectiveTo: row.effectiveTo, endedOn: lwd });
        }
      }
      await tx.delete(sessions).where(eq(sessions.userId, user.id));
      await endCalendarFeed(tx, actor, user.id, 'exit');
      const until = change.accessUntil;
      if (until !== null) {
        await tx.execute(sql`savepoint exit_former_access`);
        try {
          const roleId = await ensureRole(tx, actor.orgId, change.formerRole);
          const open = held.find((r) => r.roleId === roleId && r.effectiveFrom === from);
          let id = open?.id;
          if (open)
            await tx
              .update(roleAssignments)
              .set({ effectiveTo: until, updatedBy: actor.userId })
              .where(eq(roleAssignments.id, open.id));
          else {
            const [inserted] = await tx
              .insert(roleAssignments)
              .values({
                orgId: actor.orgId,
                userId: user.id,
                roleId,
                scopeType: 'all',
                effectiveFrom: from,
                effectiveTo: until,
                createdBy: actor.userId,
                updatedBy: actor.userId,
              })
              .returning({ id: roleAssignments.id });
            id = inserted!.id;
          }
          await tx.execute(sql`release savepoint exit_former_access`);
          record.former = { id: id!, effectiveTo: until };
          result.formerGranted = true;
        } catch {
          await tx.execute(sql`rollback to savepoint exit_former_access`);
        }
      }
    } else if (change.mode === 'disable') {
      const formerId = await roleIdOf(change.formerRoleKey);
      result.stillStaff =
        !change.evenWithRoles &&
        held.some(
          (r) => r.roleId !== formerId && (r.effectiveTo === null || r.effectiveTo >= change.today),
        );
      if (!result.stillStaff) {
        // No last-administrator check here, on purpose: a sign-in closes past running roles only at a
        // death (`evenWithRoles`), and a dead person's sign-in must close even if they were the last
        // administrator (the exit case records `only_administrator` and says who can act). Every
        // other disable comes after the roles ended, which the leave step refused for the last one.
        if (status !== 'disabled') {
          status = 'disabled';
          record.disabled = true;
          await tx.update(users).set({ status: 'disabled' }).where(eq(users.id, user.id));
        }
        await tx.delete(sessions).where(eq(sessions.userId, user.id));
        await endCalendarFeed(tx, actor, user.id, 'exit');
      }
    } else if (change.mode === 'reopen') {
      const formerId = await roleIdOf(change.formerRole.key);
      result.stillStaff = held.some(
        (r) => r.roleId !== formerId && (r.effectiveTo === null || r.effectiveTo >= change.from),
      );
      if (!result.stillStaff && (status !== 'disabled' || change.openLogin)) {
        const roleId = await ensureRole(tx, actor.orgId, change.formerRole);
        const running = held.find(
          (r) => r.roleId === roleId && r.effectiveTo !== null && r.effectiveTo >= change.from,
        );
        const until =
          running && running.effectiveTo! > change.accessUntil
            ? running.effectiveTo!
            : change.accessUntil;
        let id = running?.id;
        if (running)
          await tx
            .update(roleAssignments)
            .set({ effectiveTo: until, updatedBy: actor.userId })
            .where(eq(roleAssignments.id, running.id));
        else {
          const [given] = await tx
            .insert(roleAssignments)
            .values({
              orgId: actor.orgId,
              userId: user.id,
              roleId,
              scopeType: 'all',
              effectiveFrom: change.from,
              effectiveTo: change.accessUntil,
              createdBy: actor.userId,
              updatedBy: actor.userId,
            })
            .returning({ id: roleAssignments.id });
          id = given!.id;
        }
        if (status === 'disabled') {
          status = 'active';
          await tx.update(users).set({ status: 'active' }).where(eq(users.id, user.id));
        }
        record.former = { id: id!, effectiveTo: until };
        result.formerGranted = true;
      }
    } else {
      const kept = change.record;
      for (const back of kept.ended) {
        const row = held.find((r) => r.id === back.id);
        if (row && row.effectiveTo === back.effectiveTo) continue;
        if (!row || row.effectiveTo !== back.endedOn) {
          skipped.push(back.id);
          continue;
        }
        await tx
          .update(roleAssignments)
          .set({ effectiveTo: back.effectiveTo, updatedBy: actor.userId })
          .where(eq(roleAssignments.id, row.id));
      }
      for (const back of kept.removed) {
        if (held.some((r) => r.id === back.id)) continue;
        // The same role was given again since: that assignment stands.
        const again = held.some(
          (r) =>
            r.roleId === back.roleId &&
            r.scopeType === back.scopeType &&
            r.scopeRef === back.scopeRef &&
            (r.effectiveTo === null || r.effectiveTo >= back.effectiveFrom),
        );
        if (again) {
          skipped.push(back.id);
          continue;
        }
        await tx.insert(roleAssignments).values({
          ...back,
          orgId: actor.orgId,
          userId: user.id,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
      }
      // Only the former-employee assignment this exit gave, and only as it gave it.
      const former = held.find((r) => r.id === kept.former?.id);
      if (former && former.effectiveTo === kept.former!.effectiveTo)
        await tx.delete(roleAssignments).where(eq(roleAssignments.id, former.id));
      else if (former) skipped.push(former.id);
      if (kept.disabled && status === 'disabled') {
        status = 'active';
        await tx.update(users).set({ status: 'active' }).where(eq(users.id, user.id));
      }
    }
    const done = change.mode === 'restore' ? change.record : record;
    await writeAudit(tx, actor, {
      action: 'core.user.exit_access',
      entityType: 'core.user',
      entityId: user.id,
      before: { status: user.status },
      after: { status },
      metadata: {
        mode: change.mode,
        assignments: [...done.ended, ...done.removed].map((a) => a.id),
        ...(change.mode === 'leave'
          ? {
              lastWorkingDay: change.lastWorkingDay,
              accessUntil: change.accessUntil,
              formerGranted: result.formerGranted,
            }
          : {}),
        ...(change.mode === 'disable'
          ? { stillStaff: result.stillStaff, evenWithRoles: change.evenWithRoles ?? false }
          : {}),
        ...(change.mode === 'reopen'
          ? {
              from: change.from,
              accessUntil: change.accessUntil,
              formerGranted: result.formerGranted,
              stillStaff: result.stillStaff,
            }
          : {}),
        ...(change.mode === 'restore' ? { skipped } : {}),
      },
    });
    return result;
  } finally {
    await tx.execute(sql`set local role solarhr_app`).catch(() => undefined);
  }
}

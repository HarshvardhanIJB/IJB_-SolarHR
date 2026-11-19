import { and, desc, eq, gte, isNull, lte, or } from '@solarhr/db/orm';
import { approvalDelegations, orgs, users } from '@solarhr/db';
import { businessDate, hasPermission } from '../access/actor';
import type { ScopedSession } from '../access/scope';
import { AccessDeniedError, NotFoundError, ValidationError } from '../errors';
import { approvalPermissions } from './registry';

/*
 * Delegation: a user hands their pending approvals to another user for a date range (inclusive,
 * org business dates), optionally only for some entity types. Exactly one hop: a delegate acts
 * for the delegator, never for someone who delegated to the delegator. Maker-checker still
 * applies to the person acting (see engine.ts).
 */

export type DelegationRow = typeof approvalDelegations.$inferSelect;

/** Today's business date in the org's time zone at `at`. */
export async function orgBusinessDate(s: ScopedSession, at: Date): Promise<string> {
  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  return businessDate(org?.timezone ?? 'UTC', at);
}

/** Delegations to `delegateId` in force on `onDate`. */
export async function activeDelegationsTo(
  s: ScopedSession,
  delegateId: string,
  onDate: string,
): Promise<DelegationRow[]> {
  return s.tx
    .select()
    .from(approvalDelegations)
    .where(
      and(
        eq(approvalDelegations.orgId, s.actor.orgId),
        eq(approvalDelegations.delegateId, delegateId),
        isNull(approvalDelegations.revokedAt),
        lte(approvalDelegations.startsOn, onDate),
        gte(approvalDelegations.endsOn, onDate),
      ),
    );
}

/** True when the delegation covers requests of `entityType`. */
export function delegationCovers(delegation: DelegationRow, entityType: string): boolean {
  return !delegation.entityTypes || delegation.entityTypes.includes(entityType);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface DelegationInput {
  /** Defaults to the actor; someone else's needs approvals.delegation.manage. */
  delegatorId?: string;
  delegateId: string;
  startsOn: string;
  endsOn: string;
  entityTypes?: readonly string[] | null;
  reason?: string | null;
}

export async function createDelegation(
  s: ScopedSession,
  input: DelegationInput,
): Promise<DelegationRow> {
  const me = s.actor.userId;
  if (!me) throw new AccessDeniedError();
  const delegatorId = input.delegatorId ?? me;
  if (
    delegatorId !== me &&
    !hasPermission(s.actor, approvalPermissions['approvals.delegation.manage'])
  ) {
    throw new AccessDeniedError();
  }
  if (delegatorId === input.delegateId)
    throw new ValidationError('errors.approvals.selfDelegation');
  if (!DATE.test(input.startsOn) || !DATE.test(input.endsOn) || input.endsOn < input.startsOn) {
    throw new ValidationError('errors.approvals.delegationDates');
  }
  const people = await s.tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.orgId, s.actor.orgId),
        eq(users.status, 'active'),
        eq(users.userType, 'staff'),
        or(eq(users.id, delegatorId), eq(users.id, input.delegateId)),
      ),
    );
  if (people.length !== 2) throw new ValidationError('errors.approvals.delegateNotStaff');

  const [row] = await s.tx
    .insert(approvalDelegations)
    .values({
      orgId: s.actor.orgId,
      delegatorId,
      delegateId: input.delegateId,
      startsOn: input.startsOn,
      endsOn: input.endsOn,
      entityTypes: input.entityTypes?.length ? [...input.entityTypes] : null,
      reason: input.reason ?? null,
      createdBy: me,
      updatedBy: me,
    })
    .returning();
  await s.audit({
    action: 'approvals.delegation.create',
    entityType: 'approvals.delegation',
    entityId: row!.id,
    after: row as Record<string, unknown>,
  });
  return row!;
}

/** Ends a delegation now. The delegator (or a holder of approvals.delegation.manage) only. */
export async function revokeDelegation(s: ScopedSession, id: string): Promise<DelegationRow> {
  const me = s.actor.userId;
  const [before] = await s.tx
    .select()
    .from(approvalDelegations)
    .where(and(eq(approvalDelegations.orgId, s.actor.orgId), eq(approvalDelegations.id, id)))
    .for('update');
  const manager = hasPermission(s.actor, approvalPermissions['approvals.delegation.manage']);
  if (!before || (!manager && before.delegatorId !== me && before.delegateId !== me)) {
    throw new NotFoundError();
  }
  if (!manager && before.delegatorId !== me) throw new AccessDeniedError();
  if (before.revokedAt) return before;
  const [after] = await s.tx
    .update(approvalDelegations)
    .set({ revokedAt: new Date(), updatedBy: me, updatedAt: new Date() })
    .where(and(eq(approvalDelegations.orgId, s.actor.orgId), eq(approvalDelegations.id, id)))
    .returning();
  await s.audit({
    action: 'approvals.delegation.revoke',
    entityType: 'approvals.delegation',
    entityId: id,
    before: before as Record<string, unknown>,
    after: after as Record<string, unknown>,
  });
  return after!;
}

/** Delegations the actor gave or received, newest first. */
export async function listMyDelegations(s: ScopedSession): Promise<DelegationRow[]> {
  const me = s.actor.userId;
  if (!me) throw new AccessDeniedError();
  return s.tx
    .select()
    .from(approvalDelegations)
    .where(
      and(
        eq(approvalDelegations.orgId, s.actor.orgId),
        or(eq(approvalDelegations.delegatorId, me), eq(approvalDelegations.delegateId, me)),
      ),
    )
    .orderBy(desc(approvalDelegations.startsOn));
}

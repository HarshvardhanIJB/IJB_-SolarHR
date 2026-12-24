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
 * applies to the person acting (see engine.ts). Only between colleagues, on the day it is made and
 * on every day it is used (see `DelegationPartyCheck`).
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

/**
 * Who may hand approvals over and who may receive them. Core knows logins, not who works for the
 * company, so the rule is passed in: given some logins and a business date, it returns those that
 * are colleagues on that date. The people module registers it at start (a current employment, or
 * the colleague read every staff role holds), as the organisation module registers who is in whose
 * team (`registerSubjectResolver`).
 *
 * It is asked twice. When a delegation is made, both people must pass. And every time a delegation
 * is used (`activeDelegationsTo`, the one place the inbox, the decision and the right to see a
 * request read delegations from), so a delegation stops counting on the day either person stops
 * being a colleague, and counts again if they return within its dates. Nothing is moved when it
 * stops: an assignment always stays with its approver, so it is simply theirs alone again.
 *
 * With none registered (core on its own, as in core's tests) core's rule stands: both are active
 * staff logins when the delegation is made.
 */
export type DelegationPartyCheck = (
  s: ScopedSession,
  userIds: readonly string[],
  onDate: string,
) => Promise<ReadonlySet<string>>;

let partyCheck: DelegationPartyCheck | null = null;

export function registerDelegationPartyCheck(check: DelegationPartyCheck): void {
  partyCheck = check;
}

export function resetDelegationPartyCheck(): void {
  partyCheck = null;
}

/**
 * Delegations to `delegateId` in force on `onDate`: within their dates, not revoked, and between
 * two people who are both colleagues on that date (see `DelegationPartyCheck`).
 */
export async function activeDelegationsTo(
  s: ScopedSession,
  delegateId: string,
  onDate: string,
): Promise<DelegationRow[]> {
  const rows = await s.tx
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
  const check = partyCheck;
  if (!check || rows.length === 0) return rows;
  const colleagues = await check(s, [delegateId, ...rows.map((row) => row.delegatorId)], onDate);
  if (!colleagues.has(delegateId)) return [];
  return rows.filter((row) => colleagues.has(row.delegatorId));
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
  // Somebody who is not a colleague has no approvals to hand over. Refused before anything they
  // sent is looked at, so the answer says nothing about the login they named.
  const check = partyCheck;
  const today = check ? await orgBusinessDate(s, new Date()) : null;
  if (check && today && delegatorId === me && !(await check(s, [me], today)).has(me)) {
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
  // The same answer as for a login that does not exist: a colleague who names someone from outside
  // (an external committee member, a login with no role left) learns nothing about that login.
  if (check && today) {
    const colleagues = await check(s, [delegatorId, input.delegateId], today);
    if (!colleagues.has(delegatorId) || !colleagues.has(input.delegateId)) {
      throw new ValidationError('errors.approvals.delegateNotStaff');
    }
  }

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

import { and, eq, gte, isNull, ne, or, sql } from '@solarhr/db/orm';
import { employments, type exitCases, type ExitAccessProblem, type ExitCaseRow } from '@solarhr/db';
import { changeExitAccess, DomainError, type ScopedSession } from '@solarhr/core';
import { trustedSession } from './context';
import { personUser } from './load';
import { FORMER_ROLE, FORMER_ROLE_SPEC } from './permissions';
import { policyOn } from './policy';
import { mergeAccessRecord } from './pure/access';
import { addDays } from './pure/dates';

/*
 * The change to one leaver's login, as the daily job and the approval of a death both make it,
 * through core's one audited function. What it could not do is returned, never thrown.
 */

/** Another open job: the person was hired again (or holds a second one); their access is its. */
export async function hasOtherJob(
  s: ScopedSession,
  row: Pick<ExitCaseRow, 'personId' | 'employmentId'>,
  today: string,
): Promise<boolean> {
  const [other] = await trustedSession(s)
    .tx.select({ id: employments.id })
    .from(employments)
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        eq(employments.personId, row.personId),
        ne(employments.id, row.employmentId),
        isNull(employments.continuedByEmploymentId),
        or(isNull(employments.endDate), gte(employments.endDate, today)),
      ),
    )
    .limit(1);
  return Boolean(other);
}

type AccessOutcome = Pick<
  typeof exitCases.$inferInsert,
  'accessState' | 'accessUntil' | 'accessRecord' | 'accessChangedAt'
> & { accessProblem: ExitAccessProblem | null; failed?: boolean };

/**
 * A death: the sign-in is disabled and every session ended, whatever roles the person holds. Their
 * roles end too where that is allowed; the only administrator's stay, so that the organisation is not
 * silently left without the seat, and the case says so until someone else is given it.
 */
async function closeAtDeath(
  s: ScopedSession,
  row: ExitCaseRow,
  userId: string,
  lastDay: string,
  today: string,
  now: Date,
): Promise<AccessOutcome> {
  let record = row.accessRecord;
  let problem: ExitAccessProblem | null = null;
  await s.tx.execute(sql`savepoint offboarding_death_roles`);
  try {
    const out = await changeExitAccess(s.tx, s.actor, {
      mode: 'leave',
      userId,
      lastWorkingDay: lastDay,
      formerRole: FORMER_ROLE_SPEC,
      accessUntil: null,
    });
    await s.tx.execute(sql`release savepoint offboarding_death_roles`);
    record = mergeAccessRecord(record, out.record);
  } catch (error) {
    await s.tx.execute(sql`rollback to savepoint offboarding_death_roles`);
    const onlyAdmin =
      error instanceof DomainError && error.code === 'errors.core.onlyAdministrator';
    problem = onlyAdmin ? 'only_administrator' : 'not_changed';
  }
  // Not inside the savepoint: a sign-in that cannot be closed must fail loudly.
  const closed = await changeExitAccess(s.tx, s.actor, {
    mode: 'disable',
    userId,
    formerRoleKey: FORMER_ROLE,
    today,
    evenWithRoles: true,
  });
  return {
    accessState: 'disabled',
    accessUntil: null,
    accessRecord: mergeAccessRecord(record, closed.record),
    accessChangedAt: now,
    accessProblem: problem,
    failed: problem !== null,
  };
}

/** The account change of a person who has left (or died); what could not be done is said, not thrown. */
export async function changeAccess(
  s: ScopedSession,
  row: ExitCaseRow,
  lastDay: string,
  today: string,
  now: Date,
): Promise<AccessOutcome> {
  const userId = await personUser(s, row.personId);
  if (!userId) return { accessState: 'staff', accessProblem: null };
  if (row.reason === 'death') return closeAtDeath(s, row, userId, lastDay, today, now);
  if (await hasOtherJob(s, row, today))
    return { accessState: 'staff', accessUntil: null, accessProblem: 'still_employed' };
  // The staff roles were ended before; only the former-employee access is still owed.
  const formerOnly = row.accessProblem === 'former_access';
  let accessUntil: string | null = null;
  try {
    const policy = await policyOn(s, lastDay);
    accessUntil = addDays(lastDay, Math.max(1, policy.formerAccessDays));
  } catch (error) {
    // Without the number of days nobody gets former access; the staff roles still end.
    // A database error has spoilt the transaction and must surface; a missing pack must not.
    if ((error as { cause?: { code?: string } }).cause?.code) throw error;
  }
  await s.tx.execute(sql`savepoint offboarding_access`);
  try {
    const out = await changeExitAccess(s.tx, s.actor, {
      mode: 'leave',
      userId,
      lastWorkingDay: lastDay,
      formerRole: FORMER_ROLE_SPEC,
      accessUntil,
      formerOnly,
    });
    await s.tx.execute(sql`release savepoint offboarding_access`);
    return {
      accessState: 'former',
      accessUntil: out.formerGranted ? accessUntil : null,
      accessRecord: mergeAccessRecord(row.accessRecord, out.record),
      accessChangedAt: now,
      accessProblem: out.formerGranted ? null : 'former_access',
      failed: !out.formerGranted,
    };
  } catch (error) {
    await s.tx.execute(sql`rollback to savepoint offboarding_access`);
    if (formerOnly) return { accessProblem: 'former_access', failed: true };
    const onlyAdmin =
      error instanceof DomainError && error.code === 'errors.core.onlyAdministrator';
    return {
      accessState: 'staff',
      accessUntil: null,
      accessProblem: onlyAdmin ? 'only_administrator' : 'not_changed',
      failed: true,
    };
  }
}

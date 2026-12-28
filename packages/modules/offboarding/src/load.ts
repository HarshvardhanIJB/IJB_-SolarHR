import { and, eq, inArray, sql } from '@solarhr/db/orm';
import {
  employments,
  exitCaseChanges,
  exitCases,
  exitEvents,
  people,
  settlements,
  type ExitCaseRow,
  approvalRequests,
} from '@solarhr/db';
import {
  ConflictError,
  DomainError,
  isOnlyAdministrator,
  NotFoundError,
  type ScopedSession,
  ValidationError,
} from '@solarhr/core';
import { RulesError } from '@solarhr/rules';
import { employedOn } from '@solarhr/module-settlements';
import {
  employmentFactsList,
  gradePolicyFor,
  type EmploymentFacts,
} from '@solarhr/module-compensation';
import { delegated, trustedSession } from './context';
import { addDays } from './pure/dates';
import { noticeDaysOf } from './pure/notice';

/** The live employment of a person on a date (a closed seat period of a mover is never it). */
export async function liveJob(
  s: ScopedSession,
  personId: string,
  asOf: string,
): Promise<EmploymentFacts> {
  const facts = await employmentFactsList(
    delegated(s, ['compensation.payroll_input.read']),
    asOf,
    'compensation.payroll_input.read',
    // A closed seat period of a mover is no exit; service counts from the first seat (WP-55).
    sql`e.person_id = ${personId}::uuid and e.continued_by_employment_id is null
        and ${employedOn(asOf)}`,
  );
  const job = facts.sort((a, b) => (a.startDate < b.startDate ? 1 : -1))[0];
  if (!job) throw new NotFoundError('errors.offboarding.noEmployment');
  return job;
}

/** `liveJob` for several people in one read; who is not employed on the date is left out. */
export async function liveJobsOf(
  s: ScopedSession,
  personIds: readonly string[],
  asOf: string,
): Promise<Map<string, EmploymentFacts>> {
  if (personIds.length === 0) return new Map();
  const facts = await employmentFactsList(
    delegated(s, ['compensation.payroll_input.read']),
    asOf,
    'compensation.payroll_input.read',
    sql`e.person_id in (${sql.join(
      personIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )}) and e.continued_by_employment_id is null and ${employedOn(asOf)}`,
  );
  // The latest start wins, as for one person.
  const sorted = [...facts].sort((a, b) => (a.startDate < b.startDate ? -1 : 1));
  return new Map(sorted.map((f) => [f.personId, f]));
}

/** The facts of several employments on one date, in one read. */
export async function jobsOf(
  s: ScopedSession,
  employmentIds: readonly string[],
  asOf: string,
): Promise<Map<string, EmploymentFacts>> {
  if (employmentIds.length === 0) return new Map();
  const facts = await employmentFactsList(
    delegated(s, ['compensation.payroll_input.read']),
    asOf,
    'compensation.payroll_input.read',
    sql`e.id in (${sql.join(
      employmentIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`,
  );
  return new Map(facts.map((f) => [f.employmentId, f]));
}

/** The facts of one employment on a date. */
export async function jobOf(
  s: ScopedSession,
  employmentId: string,
  asOf: string,
): Promise<EmploymentFacts> {
  const [job] = await employmentFactsList(
    delegated(s, ['compensation.payroll_input.read']),
    asOf,
    'compensation.payroll_input.read',
    sql`e.id = ${employmentId}::uuid`,
  );
  if (!job) throw new NotFoundError();
  return job;
}

/**
 * Days of notice the grade policy requires (the same source `openSettlement` uses). Refused when
 * the policy gives none: nobody resigns, is raised or is shown a date on an assumed zero.
 */
export async function gradeNoticeDays(
  s: ScopedSession,
  gradeCode: string,
  asOf: string,
): Promise<number> {
  let value: string | null;
  try {
    value = (await gradePolicyFor(delegated(s, ['compensation.policy.read']), gradeCode, asOf))
      .noticeDays;
  } catch (error) {
    if (error instanceof DomainError || error instanceof RulesError)
      throw new ConflictError('errors.offboarding.noNotice');
    throw error;
  }
  const days = noticeDaysOf(value);
  if (days === null) throw new ConflictError('errors.offboarding.noNotice');
  return days;
}

/** A case by id as trusted code (the caller checks who may see it). */
export async function caseRow(
  s: ScopedSession,
  caseId: string,
  options: { lock?: boolean } = {},
): Promise<ExitCaseRow> {
  const q = trustedSession(s)
    .tx.select()
    .from(exitCases)
    .where(and(eq(exitCases.orgId, s.actor.orgId), eq(exitCases.id, caseId)));
  const [row] = options.lock ? await q.for('update') : await q;
  if (!row) throw new NotFoundError();
  return row;
}

/** The person's current login (read live: a login linked after the case was raised counts). */
export async function personUser(s: ScopedSession, personId: string): Promise<string | null> {
  const [row] = await trustedSession(s)
    .tx.select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, personId)));
  return row?.userId ?? null;
}

export async function settlementOf(
  s: ScopedSession,
  settlementId: string | null,
): Promise<typeof settlements.$inferSelect | null> {
  if (!settlementId) return null;
  const [row] = await trustedSession(s)
    .tx.select()
    .from(settlements)
    .where(and(eq(settlements.orgId, s.actor.orgId), eq(settlements.id, settlementId)));
  return row ?? null;
}

export async function pendingChangeOf(s: ScopedSession, caseId: string) {
  const [row] = await trustedSession(s)
    .tx.select()
    .from(exitCaseChanges)
    .where(
      and(
        eq(exitCaseChanges.orgId, s.actor.orgId),
        eq(exitCaseChanges.caseId, caseId),
        eq(exitCaseChanges.status, 'pending'),
      ),
    );
  return row ?? null;
}

/** Writes one trail entry (append-only), as the caller. */
export async function event(
  s: ScopedSession,
  row: Pick<ExitCaseRow, 'id' | 'personId'>,
  action: string,
  extra: { comment?: string | null; restricted?: boolean } = {},
): Promise<void> {
  await trustedSession(s)
    .tx.insert(exitEvents)
    .values({
      orgId: s.actor.orgId,
      caseId: row.id,
      personId: row.personId,
      action,
      actorId: s.actor.userId,
      restricted: extra.restricted ?? false,
      comment: extra.comment ?? null,
    });
}

export async function updateCase(
  s: ScopedSession,
  row: Pick<ExitCaseRow, 'id'>,
  patch: Partial<typeof exitCases.$inferInsert>,
): Promise<ExitCaseRow> {
  const [out] = await trustedSession(s)
    .tx.update(exitCases)
    .set({ ...patch, updatedBy: s.actor.userId })
    .where(and(eq(exitCases.orgId, s.actor.orgId), eq(exitCases.id, row.id)))
    .returning();
  return out!;
}

/** The employment row as it stands (end date and reason). */
export async function employmentRow(s: ScopedSession, employmentId: string) {
  const [row] = await trustedSession(s)
    .tx.select()
    .from(employments)
    .where(and(eq(employments.orgId, s.actor.orgId), eq(employments.id, employmentId)));
  if (!row) throw new NotFoundError();
  return row;
}

export const LIVE = ['proposed', 'pending', 'sent_back', 'approved', 'left'] as const;

/** The standing case of an employment, if any. */
export async function liveCaseOf(s: ScopedSession, employmentId: string) {
  const [row] = await trustedSession(s)
    .tx.select({ id: exitCases.id, stage: exitCases.stage })
    .from(exitCases)
    .where(
      and(
        eq(exitCases.orgId, s.actor.orgId),
        eq(exitCases.employmentId, employmentId),
        inArray(exitCases.stage, [...LIVE]),
      ),
    );
  return row ?? null;
}

/** True when this person leaving after `lastDay` would leave no administrator to give roles. */
export async function leavesNoAdministrator(
  s: ScopedSession,
  personId: string,
  lastDay: string,
): Promise<boolean> {
  const userId = await personUser(s, personId);
  if (!userId) return false;
  return isOnlyAdministrator(trustedSession(s).tx, s.actor.orgId, userId, addDays(lastDay, 1));
}

/** Who to write to about their own exit: nobody after a death. */
export const personToTell = async (
  s: ScopedSession,
  row: Pick<ExitCaseRow, 'personId' | 'reason'>,
): Promise<string | null> => (row.reason === 'death' ? null : personUser(s, row.personId));

/** A death is recorded with a day that has come: nothing about it lies ahead. */
export function refuseFutureDeath(reason: string, lastDay: string, today: string): void {
  if (reason === 'death' && lastDay > today)
    throw new ValidationError('errors.offboarding.badDate');
}

/**
 * Runs `work` under a savepoint of its own name, undone (its writes and its row locks) if it throws.
 * Named, because nested `tx.transaction` calls on one handle share a savepoint name.
 */
export async function inSavepoint<T>(
  s: ScopedSession,
  name: 'offboarding_locks' | 'offboarding_resign',
  work: () => Promise<T>,
): Promise<T> {
  await s.tx.execute(sql.raw(`savepoint ${name}`));
  try {
    const out = await work();
    await s.tx.execute(sql.raw(`release savepoint ${name}`));
    return out;
  } catch (error) {
    await s.tx.execute(sql.raw(`rollback to savepoint ${name}`));
    await s.tx.execute(sql.raw(`release savepoint ${name}`));
    throw error;
  }
}

/** What was read before a row was locked is no longer so: give the locks back and take them anew. */
export class RowMoved extends Error {}

/**
 * Runs `attempt` under a savepoint until it stops throwing `RowMoved`; rolling back to it releases
 * the row locks taken inside it. Each further try follows another transaction's committed
 * change, so this ends.
 */
export async function whileMoving<T>(s: ScopedSession, attempt: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      return await inSavepoint(s, 'offboarding_locks', attempt);
    } catch (error) {
      if (!(error instanceof RowMoved)) throw error;
    }
  }
}

/**
 * A case locked together with its approval request: the request first. A case taken up again has
 * another request, so it is compared once the case is held. Lock order: see the LOCK ORDER comment
 * in settlements/src/gates.ts.
 */
export async function lockWithRequest(s: ScopedSession, caseId: string): Promise<ExitCaseRow> {
  return whileMoving(s, async () => {
    const peek = await caseRow(s, caseId);
    if (peek.approvalRequestId)
      await trustedSession(s)
        .tx.select({ id: approvalRequests.id })
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.orgId, s.actor.orgId),
            eq(approvalRequests.id, peek.approvalRequestId),
          ),
        )
        .for('update');
    const row = await caseRow(s, caseId, { lock: true });
    if (row.approvalRequestId !== peek.approvalRequestId) throw new RowMoved();
    return row;
  });
}

/** A request that stepped aside for this employment's resignation, if one waits. */
export async function setAsideOf(s: ScopedSession, employmentId: string): Promise<ExitCaseRow[]> {
  return trustedSession(s)
    .tx.select()
    .from(exitCases)
    .where(
      and(
        eq(exitCases.orgId, s.actor.orgId),
        eq(exitCases.employmentId, employmentId),
        eq(exitCases.stage, 'set_aside'),
      ),
    );
}

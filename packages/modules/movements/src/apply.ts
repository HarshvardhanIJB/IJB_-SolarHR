import { and, desc, eq, gte, isNull, lte, or, sql } from '@solarhr/db/orm';
import {
  employments,
  movementLetters,
  movementPayMarkers,
  movements,
  orgs,
  type Database,
} from '@solarhr/db';
import {
  ConflictError,
  DELIVERY_MAX_ATTEMPTS,
  DomainError,
  getFieldCipher,
  ScopedSession,
  systemActor,
  withScope,
} from '@solarhr/core';
import { rescopeHeldAssets } from '@solarhr/module-assets';
import { applyDecidedChange, continuousServiceStarts, moveSeat } from '@solarhr/module-org';
import { ensureDateOfJoining } from '@solarhr/module-people';
import { jobOn, orgToday, trustedSession } from './context';
import { movementEvents, notifyQuietly } from './notify';
import { AUDIT } from './permissions';
import { movementInput, planMove } from './plan';
import { isTransientError } from './transient';

/*
 * Applying a move: the same employment goes to the new seat when the seat changes, the seat's values
 * and the team's reporting lines are written through the organisation's position-change path, a
 * letter is queued and,
 * when asked, a note that pay needs revising. Runs in the approval's transaction for a date of
 * today or earlier, or in the worker on the day.
 */

export type MovementRow = typeof movements.$inferSelect;

const day = (iso: string) => iso.split('-').reverse().join('-');

/**
 * Who now holds the seat the team was to report to, when the move reassigns it. The latest to
 * start is taken, so the answer does not depend on the order rows come back in.
 */
export async function teamPersonOf(
  t: ScopedSession,
  row: MovementRow,
  asOf: string,
): Promise<string | null> {
  if (row.teamHandling !== 'reassign' || !row.teamToPositionId) return null;
  const [holder] = await t.tx
    .select({ personId: employments.personId })
    .from(employments)
    .where(
      and(
        eq(employments.orgId, row.orgId),
        eq(employments.positionId, row.teamToPositionId),
        isNull(employments.continuedByEmploymentId),
        lte(employments.startDate, asOf),
        or(isNull(employments.endDate), gte(employments.endDate, asOf)),
      ),
    )
    .orderBy(desc(employments.startDate), employments.id)
    .limit(1);
  if (!holder) throw new ConflictError('errors.movements.changedSince');
  return holder.personId;
}

export async function applyMovement(
  s: ScopedSession,
  movementId: string,
  at: Date = new Date(),
): Promise<void> {
  const t = trustedSession(s);
  const [row] = await t.tx
    .select()
    .from(movements)
    .where(and(eq(movements.orgId, s.actor.orgId), eq(movements.id, movementId)))
    .for('update');
  if (!row || row.status !== 'scheduled') throw new ConflictError('errors.movements.notScheduled');
  const today = await orgToday(t.tx, s.actor.orgId, at);
  if (row.effectiveOn > today) throw new ConflictError('errors.movements.notYet');

  const input = movementInput.parse({
    personId: row.personId,
    kind: row.kind,
    effectiveOn: row.effectiveOn,
    toPositionId: row.toPositionId,
    changes: row.changes,
    teamHandling: row.teamHandling,
    teamToPersonId: null,
    payRevision: row.payRevision,
    reason: row.reason,
  });
  const job = await jobOn(t, row.personId, row.effectiveOn);
  if (job.employmentId !== row.fromEmploymentId || job.positionId !== row.fromPositionId)
    throw new ConflictError('errors.movements.changedSince');
  // The named manager was resolved to a seat when the move was proposed.
  const teamPerson = await teamPersonOf(t, row, row.effectiveOn > today ? row.effectiveOn : today);
  const plan = await planMove(t, { ...input, teamToPersonId: teamPerson });

  // The same employment moves to the new seat, so pay, probation and the employee code stay.
  const employmentId = row.fromEmploymentId;
  if (plan.seatChange) {
    const since = (await continuousServiceStarts(t.tx, row.orgId, [employmentId])).get(
      employmentId,
    )!;
    await ensureDateOfJoining(t, employmentId, since);
    await moveSeat(t, {
      employmentId,
      toPositionId: plan.targetPositionId,
      onDate: row.effectiveOn,
      reason: row.reason,
      decidedBy: { proposedBy: row.createdBy, approvedBy: row.approvedBy },
    });
  }
  const decided = { proposedBy: row.createdBy, approvedBy: row.approvedBy };
  let changeRequestId: string | null = null;
  if (Object.keys(plan.changes).length > 0) {
    ({ changeRequestId } = await applyDecidedChange(
      t,
      {
        kind: 'departmentId' in plan.changes ? 'move' : 'update',
        positionId: plan.targetPositionId,
        effectiveFrom: row.effectiveOn,
        reason: row.reason,
        values: plan.changes,
      },
      decided,
    ));
  }
  if (plan.teamToPositionId) {
    for (const report of plan.reports) {
      // The new manager's own seat keeps its line: nobody reports to themselves.
      if (report.positionId === plan.teamToPositionId) continue;
      await applyDecidedChange(
        t,
        {
          kind: 'reporting_line',
          positionId: report.positionId,
          effectiveFrom: row.effectiveOn,
          reason: row.reason,
          values: { reportsToPositionId: plan.teamToPositionId },
        },
        decided,
      );
    }
  }
  const metadata = { ...decided, movementId: row.id, changeRequestId };

  const scope = {
    legalEntityId: plan.result.legalEntityId,
    departmentId: plan.result.departmentId,
  };
  await t.tx
    .insert(movementLetters)
    .values({ orgId: row.orgId, movementId: row.id, personId: row.personId, ...scope });
  if (row.payRevision) {
    await t.tx.insert(movementPayMarkers).values({
      orgId: row.orgId,
      movementId: row.id,
      personId: row.personId,
      employmentId,
      effectiveOn: row.effectiveOn,
      ...scope,
    });
  }
  await rescopeHeldAssets(t, row.personId, row.effectiveOn);
  await t.tx
    .update(movements)
    .set({
      status: 'applied',
      appliedAt: new Date(),
      changeRequestId,
      failureCode: null,
    })
    .where(eq(movements.id, row.id));
  await s.audit({
    action: 'movements.move.apply',
    entityType: AUDIT,
    entityId: row.id,
    before: { ...row.before },
    after: { ...row.after },
    metadata: { ...metadata, personId: row.personId, effectiveOn: row.effectiveOn },
  });
  await notifyQuietly(
    s,
    movementEvents.applied,
    [job.userId],
    { kindName: row.kind, effectiveDate: day(row.effectiveOn) },
    `/staff/me/moves`,
  );
}

/** The same bound the platform uses for a message that will not go out. */
export const APPLY_MAX_ATTEMPTS = DELIVERY_MAX_ATTEMPTS;

/** Applies every approved move whose day has come. Safe to run again and again. */
export async function runDueMovements(
  db: Database,
  options: { now?: Date } = {},
): Promise<{ applied: number; failed: number }> {
  const result = { applied: 0, failed: 0 };
  const now = options.now ?? new Date();
  for (const org of await db.select({ id: orgs.id }).from(orgs)) {
    const today = await orgToday(db, org.id, now);
    const due = await db
      .select({ id: movements.id })
      .from(movements)
      .where(
        and(
          eq(movements.orgId, org.id),
          eq(movements.status, 'scheduled'),
          lte(movements.effectiveOn, today),
        ),
      )
      .orderBy(movements.effectiveOn);
    for (const { id } of due) {
      try {
        await withScope(db, systemActor(org.id), (s) => applyMovement(s, id, now));
        result.applied += 1;
      } catch (error) {
        if (!(error instanceof DomainError))
          console.warn(`[movements] apply failed: ${(error as Error).name}`);
        try {
          // Passing trouble is tried again on later runs, a few times; anything else fails now.
          if (isTransientError(error) && (await countAttempt(db, org.id, id)) < APPLY_MAX_ATTEMPTS)
            continue;
          // Once failed it is not tried again until a person sends it again.
          result.failed += 1;
          const code = error instanceof DomainError ? error.code : 'errors.movements.applyFailed';
          await markFailed(db, org.id, id, code);
        } catch (failure) {
          console.warn(`[movements] failure not recorded: ${(failure as Error).name}`);
        }
      }
    }
  }
  return result;
}

async function countAttempt(db: Database, orgId: string, id: string): Promise<number> {
  return withScope(db, systemActor(orgId), async (s) => {
    const [row] = await s.tx
      .update(movements)
      .set({ applyAttempts: sql`${movements.applyAttempts} + 1` })
      .where(and(eq(movements.id, id), eq(movements.status, 'scheduled')))
      .returning({ attempts: movements.applyAttempts });
    return row?.attempts ?? 0;
  });
}

/** Records why a scheduled move could not be applied and tells who proposed and approved it. */
async function markFailed(db: Database, orgId: string, id: string, code: string): Promise<void> {
  await withScope(db, systemActor(orgId), async (s) => {
    const [row] = await s.tx
      .update(movements)
      .set({ status: 'failed', failureCode: code })
      .where(and(eq(movements.id, id), eq(movements.status, 'scheduled')))
      .returning();
    if (!row) return;
    await s.audit({
      action: 'movements.move.failed',
      entityType: AUDIT,
      entityId: id,
      before: { status: 'scheduled' },
      after: { status: 'failed', failureCode: code },
    });
    const person = await s.tx.query.people.findFirst({
      where: (x, { eq: is }) => is(x.id, row.personId),
    });
    await notifyQuietly(
      new ScopedSession(s.tx, systemActor(orgId), getFieldCipher()),
      movementEvents.failed,
      [row.createdBy, row.approvedBy],
      { personName: person?.fullName ?? '', effectiveDate: day(row.effectiveOn) },
      `/staff/people/moves/${id}`,
    );
  });
}

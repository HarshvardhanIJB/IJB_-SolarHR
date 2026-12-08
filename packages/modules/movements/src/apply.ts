import { and, eq, lte } from '@solarhr/db/orm';
import {
  movementLetters,
  movementPayMarkers,
  movements,
  orgs,
  type Database,
} from '@solarhr/db';
import {
  ConflictError,
  DomainError,
  getFieldCipher,
  ScopedSession,
  systemActor,
  withScope,
} from '@solarhr/core';
import { rescopeHeldAssets } from '@solarhr/module-assets';
import { applySeatChange, transferEmployment } from '@solarhr/module-org';
import { carryEmploymentDetails } from '@solarhr/module-people';
import { jobOn, orgToday, trustedSession } from './context';
import { movementEvents, notifyQuietly } from './notify';
import { AUDIT } from './permissions';
import { movementInput, planMove } from './plan';

/*
 * Applying a move: a new version of the seat from its date, the end of one employment and the start
 * of the next when the seat changes, the team's reporting lines as chosen, a letter to make and,
 * when asked, a note that pay needs revising. Runs in the approval's transaction for a date of
 * today or earlier, or in the worker on the day.
 */

export type MovementRow = typeof movements.$inferSelect;

const day = (iso: string) => iso.split('-').reverse().join('-');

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
  let teamPerson: string | null = null;
  if (row.teamHandling === 'reassign') {
    const result = await t.tx.query.employments.findFirst({
      where: (e, { and: all, eq: is, or, isNull, gte }) =>
        all(
          is(e.positionId, row.teamToPositionId!),
          or(isNull(e.endDate), gte(e.endDate, row.effectiveOn)),
        ),
    });
    teamPerson = result?.personId ?? null;
    if (!teamPerson) throw new ConflictError('errors.movements.changedSince');
  }
  const plan = await planMove(t, { ...input, teamToPersonId: teamPerson });

  let employmentId = row.fromEmploymentId;
  if (plan.seatChange) {
    const next = await transferEmployment(t, {
      employmentId: row.fromEmploymentId,
      toPositionId: plan.targetPositionId,
      effectiveFrom: row.effectiveOn,
    });
    employmentId = next.id;
    await carryEmploymentDetails(t, {
      fromEmploymentId: row.fromEmploymentId,
      toEmploymentId: next.id,
    });
  }
  const metadata = { movementId: row.id, proposedBy: row.createdBy, approvedBy: row.approvedBy };
  if (Object.keys(plan.changes).length > 0) {
    await applySeatChange(t, {
      positionId: plan.targetPositionId,
      effectiveFrom: row.effectiveOn,
      values: plan.changes,
      reason: row.reason,
      metadata,
    });
  }
  if (plan.teamToPositionId) {
    for (const report of plan.reports) {
      // The new manager's own seat keeps its line: nobody reports to themselves.
      if (report.positionId === plan.teamToPositionId) continue;
      await applySeatChange(t, {
        positionId: report.positionId,
        effectiveFrom: row.effectiveOn,
        values: { reportsToPositionId: plan.teamToPositionId },
        reason: row.reason,
        metadata,
      });
    }
  }

  const scope = { legalEntityId: plan.result.legalEntityId, departmentId: plan.result.departmentId };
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
      appliedEmploymentId: employmentId,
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
        result.failed += 1;
        // A rule said no: record why and tell the proposer. Anything else is retried next run.
        if (!(error instanceof DomainError)) {
          console.warn(`[movements] apply failed: ${(error as Error).name}`);
          continue;
        }
        await withScope(db, systemActor(org.id), async (s) => {
          const [row] = await s.tx
            .update(movements)
            .set({ status: 'failed', failureCode: error.code })
            .where(and(eq(movements.id, id), eq(movements.status, 'scheduled')))
            .returning();
          if (!row) return;
          await s.audit({
            action: 'movements.move.failed',
            entityType: AUDIT,
            entityId: id,
            before: { status: 'scheduled' },
            after: { status: 'failed', failureCode: error.code },
          });
          const person = await s.tx.query.people.findFirst({
            where: (x, { eq: is }) => is(x.id, row.personId),
          });
          await notifyQuietly(
            new ScopedSession(s.tx, systemActor(org.id), getFieldCipher()),
            movementEvents.failed,
            [row.createdBy],
            { personName: person?.fullName ?? '', effectiveDate: day(row.effectiveOn) },
            `/staff/people/moves/${id}`,
          );
        });
      }
    }
  }
  return result;
}

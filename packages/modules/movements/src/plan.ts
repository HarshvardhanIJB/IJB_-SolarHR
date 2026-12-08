import { z } from 'zod';
import { and, eq, sql } from '@solarhr/db/orm';
import { employments, type MovementChanges } from '@solarhr/db';
import { ConflictError, ValidationError, type ScopedSession } from '@solarhr/core';
import { indexNodes, loadNodes, type PositionNode } from '@solarhr/module-org';
import { MOVEMENT_KINDS, TEAM_HANDLING } from './client';
import { jobOn, orgToday, type CurrentJob } from './context';
import { wouldLoop } from './tree';

/*
 * Turning what was asked into what will be written, and refusing what cannot be. Run when a move is
 * proposed and again when it is applied, because the organisation may have changed in between.
 */

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const movementInput = z.object({
  personId: z.uuid(),
  kind: z.enum(MOVEMENT_KINDS),
  effectiveOn: date,
  toPositionId: z.uuid().nullish(),
  changes: z
    .object({
      title: z.string().trim().min(1).max(160).optional(),
      designationId: z.uuid().nullable().optional(),
      departmentId: z.uuid().optional(),
      gradeId: z.uuid().optional(),
      legalEntityId: z.uuid().nullable().optional(),
      locationId: z.uuid().nullable().optional(),
      reportsToPositionId: z.uuid().nullable().optional(),
    })
    .default({}),
  teamHandling: z.enum(TEAM_HANDLING).nullish(),
  /** With `reassign`: whose seat the team reports to from now. */
  teamToPersonId: z.uuid().nullish(),
  payRevision: z.boolean().default(false),
  reason: z.string().trim().min(5).max(500),
});
export type MovementInput = z.input<typeof movementInput>;

export interface Plan {
  job: CurrentJob;
  seatChange: boolean;
  /** The seat the person will hold. */
  targetPositionId: string;
  /** The seat values after the move. */
  result: PositionNode;
  /** Only what differs on the target seat. */
  changes: MovementChanges;
  /** Seats reporting to the person's seat. */
  reports: PositionNode[];
  teamHandling: 'stay' | 'follow' | 'reassign' | null;
  teamToPositionId: string | null;
}

const later = (a: string, b: string) => (a > b ? a : b);

/**
 * The first date a move may take effect for a person: the day after the last pay period of theirs
 * whose run is approved, locked or paid, or null when there is none.
 */
export async function firstAllowedDate(s: ScopedSession, personId: string): Promise<string | null> {
  const result = await s.tx.execute<{ first: string | null }>(sql`
    select (max(r.period_to) + 1)::text as first
      from payroll_runs r
      join payroll_run_people rp on rp.run_id = r.id
     where r.org_id = ${s.actor.orgId}::uuid and rp.person_id = ${personId}::uuid
       and r.status in ('approved', 'locked', 'paid')`);
  return result.rows[0]?.first ?? null;
}

export async function planMove(
  s: ScopedSession,
  input: z.output<typeof movementInput>,
): Promise<Plan> {
  const orgId = s.actor.orgId;
  const today = await orgToday(s.tx, orgId);
  // An approved, locked or paid pay period is settled: the message names the first date open.
  const first = await firstAllowedDate(s, input.personId);
  if (first && input.effectiveOn < first)
    throw new ValidationError(`errors.movements.periodLocked.${first}`);
  const job = await jobOn(s, input.personId, input.effectiveOn);
  if (job.earlierSeat) throw new ValidationError('errors.movements.beforeStart');
  if (job.exitDate && job.exitDate < input.effectiveOn)
    throw new ValidationError('errors.movements.hasLeft');
  const nodes = await loadNodes(s.tx, orgId, later(input.effectiveOn, today));
  const index = indexNodes(nodes);
  const current = index.get(job.positionId);
  if (!current) throw new ConflictError('errors.movements.seatGone');

  const seatChange = Boolean(input.toPositionId && input.toPositionId !== job.positionId);
  const target = seatChange ? index.get(input.toPositionId!) : current;
  if (!target || target.status !== 'active') throw new ValidationError('errors.movements.badSeat');
  if (seatChange) {
    if (input.effectiveOn <= job.employmentStart)
      throw new ValidationError('errors.movements.beforeStart');
    const [holder] = await s.tx
      .select({ id: employments.id })
      .from(employments)
      .where(
        and(
          eq(employments.orgId, orgId),
          eq(employments.positionId, target.positionId),
          sql`coalesce(${employments.endDate}, 'infinity'::date) >= ${input.effectiveOn}::date`,
        ),
      );
    if (holder) throw new ConflictError('errors.movements.seatHeld');
  }

  const changes: MovementChanges = {};
  for (const [key, value] of Object.entries(input.changes) as [
    keyof MovementChanges,
    string | null | undefined,
  ][]) {
    if (value === undefined) continue;
    if ((target[key] ?? null) === (value ?? null)) continue;
    Object.assign(changes, { [key]: value });
  }
  const result: PositionNode = { ...target, ...changes } as PositionNode;
  // Another legal entity is another employer: payroll group, PF transfer and settlement are not
  // handled here, so such a move is refused.
  if (result.legalEntityId !== current.legalEntityId)
    throw new ValidationError('errors.movements.otherEmployer');

  const differs = (key: keyof PositionNode) => (result[key] ?? null) !== (current[key] ?? null);
  if (!seatChange && Object.keys(changes).length === 0)
    throw new ValidationError('errors.movements.nothingChanges');
  if (
    input.kind === 'promotion' &&
    !(differs('gradeId') || differs('designationId') || differs('title'))
  )
    throw new ValidationError('errors.movements.promotionNeedsGrade');
  if (
    input.kind === 'redesignation' &&
    (seatChange || differs('gradeId') || !(differs('title') || differs('designationId')))
  )
    throw new ValidationError('errors.movements.redesignationOnlyName');
  if (
    input.kind === 'transfer' &&
    !(
      seatChange ||
      differs('departmentId') ||
      differs('locationId') ||
      differs('legalEntityId') ||
      differs('reportsToPositionId')
    )
  )
    throw new ValidationError('errors.movements.transferNeedsPlace');

  if (result.reportsToPositionId) {
    const manager = index.get(result.reportsToPositionId);
    if (!manager || manager.status === 'closed')
      throw new ValidationError('errors.org.badReportsTo');
    if (result.reportsToPositionId === target.positionId)
      throw new ValidationError('errors.org.reportsToLoop');
    // A person cannot report to the seat they are leaving.
    if (seatChange && result.reportsToPositionId === job.positionId)
      throw new ValidationError('errors.movements.reportsToOldSeat');
  }

  const reports = nodes.filter(
    (n) => n.reportsToPositionId === job.positionId && n.status !== 'closed',
  );
  let teamHandling: Plan['teamHandling'] = null;
  let teamToPositionId: string | null = null;
  if (reports.length > 0) {
    if (!input.teamHandling) throw new ValidationError('errors.movements.teamRequired');
    teamHandling = input.teamHandling;
    if (teamHandling === 'follow' && !seatChange)
      throw new ValidationError('errors.movements.followNeedsSeat');
    if (teamHandling === 'follow') teamToPositionId = target.positionId;
    if (teamHandling === 'reassign') {
      if (!input.teamToPersonId || input.teamToPersonId === input.personId)
        throw new ValidationError('errors.movements.teamPerson');
      const manager = await jobOn(s, input.teamToPersonId, later(input.effectiveOn, today));
      teamToPositionId = manager.positionId;
    }
  }
  // The tree as it will be once everything is written, not as it is today.
  const loops = wouldLoop({
    current: new Map(nodes.map((n) => [n.positionId, n.reportsToPositionId])),
    target: {
      positionId: target.positionId,
      reportsToPositionId: result.reportsToPositionId,
    },
    team: reports.map((r) => r.positionId),
    teamToPositionId,
  });
  if (loops) throw new ValidationError('errors.org.reportsToLoop');
  return {
    job,
    seatChange,
    targetPositionId: target.positionId,
    result,
    changes,
    reports,
    teamHandling,
    teamToPositionId,
  };
}

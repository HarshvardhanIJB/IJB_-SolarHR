import type { z } from 'zod';
import { and, asc, desc, eq, isNull, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  departments,
  designations,
  grades,
  locations,
  movements,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  defineApprovalEntity,
  getFieldCipher,
  hasPermission,
  NotFoundError,
  resubmitRequest,
  ScopedSession,
  submitForApproval,
  ValidationError,
  type ApprovalOutcomeContext,
} from '@solarhr/core';
import { loadNodes, positionsResource } from '@solarhr/module-org';
import { refuseOwnDecision, uniqueAs } from '@solarhr/module-people';
import { applyMovement, teamPersonOf } from './apply';
import {
  jobOn,
  movementsResource,
  orgToday,
  requireUser,
  snapshotOf,
  trustedSession,
} from './context';
import { AUDIT, MOVE_ENTITY, movementPermissions as p } from './permissions';
import { firstAllowedDate, movementInput, planMove, type MovementInput } from './plan';
import { redacted, visibleTo } from './visibility';

/*
 * Proposing a move and what its approval does. HR or a manager proposes; the route is data; the
 * proposer cannot approve; nobody proposes their own move.
 */

const OPEN = ['pending', 'sent_back', 'scheduled'] as const;

/** The seat of the person the actor may propose a move for; out of scope is "not found". */
async function requireProposable(s: ScopedSession, personId: string, on: string) {
  if (!hasPermission(s.actor, p['movements.move.propose'])) throw new AccessDeniedError();
  const job = await jobOn(trustedSession(s), personId, on);
  const allowed = await s.allows(movementsResource, p['movements.move.propose'], {
    orgId: s.actor.orgId,
    legalEntityId: job.legalEntityId,
    departmentId: job.departmentId,
    personId,
  });
  if (!allowed) throw new NotFoundError();
  if (job.userId && job.userId === s.actor.userId)
    throw new ConflictError('errors.movements.ownMove');
  return job;
}

/**
 * Every seat and person named in a proposal must be one the proposer may read. Anything else is
 * the same "not found", so a proposal cannot be used to learn whether a seat exists or is held.
 */
async function requireNamedInScope(
  s: ScopedSession,
  input: z.output<typeof movementInput>,
  job: Awaited<ReturnType<typeof jobOn>>,
): Promise<void> {
  const today = await orgToday(s.tx, s.actor.orgId);
  const visible = await visibleTo(s, input.effectiveOn > today ? input.effectiveOn : today);
  if (!visible) return;
  const seats = [
    input.toPositionId === job.positionId ? null : input.toPositionId,
    input.changes.reportsToPositionId === job.reportsToPositionId
      ? null
      : input.changes.reportsToPositionId,
  ];
  if (seats.some((id) => id && !visible.positions.has(id))) throw new NotFoundError();
  if (input.teamToPersonId && !visible.people.has(input.teamToPersonId)) throw new NotFoundError();
}

export async function proposeMovement(
  s: ScopedSession,
  raw: MovementInput,
): Promise<{ id: string; approvalRequestId: string }> {
  const parsed = movementInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.movements.invalid');
  const input = parsed.data;
  const userId = requireUser(s);
  const job = await requireProposable(s, input.personId, input.effectiveOn);
  await requireNamedInScope(s, input, job);
  const t = trustedSession(s);
  const [open] = await t.tx
    .select({ id: movements.id })
    .from(movements)
    .where(
      and(
        eq(movements.personId, input.personId),
        sql`${movements.status} in ('pending', 'sent_back', 'scheduled')`,
      ),
    );
  if (open) throw new ConflictError('errors.movements.alreadyOpen');
  const plan = await planMove(t, input);
  const today = await orgToday(t.tx, s.actor.orgId);
  const on = input.effectiveOn > today ? input.effectiveOn : today;
  const before = await snapshotOf(
    t,
    { ...job, positionId: job.positionId },
    input.effectiveOn < today ? input.effectiveOn : today,
  );
  const after = await snapshotOf(t, { ...plan.result, positionId: plan.targetPositionId }, on);
  const [row] = await t.tx
    .insert(movements)
    .values({
      orgId: s.actor.orgId,
      personId: input.personId,
      kind: input.kind,
      effectiveOn: input.effectiveOn,
      fromEmploymentId: job.employmentId,
      fromPositionId: job.positionId,
      toPositionId: plan.seatChange ? plan.targetPositionId : null,
      changes: plan.changes,
      before,
      after,
      teamHandling: plan.teamHandling,
      teamToPositionId: plan.teamToPositionId,
      payRevision: input.payRevision,
      reason: input.reason,
      legalEntityId: job.legalEntityId,
      departmentId: job.departmentId,
      createdBy: userId,
      updatedBy: userId,
    })
    .returning({ id: movements.id });
  await s.audit({
    action: 'movements.move.propose',
    entityType: AUDIT,
    entityId: row!.id,
    after: {
      kind: input.kind,
      personId: input.personId,
      effectiveOn: input.effectiveOn,
      status: 'pending',
    },
  });
  const approval = await submit(s, row!.id, input.kind, job.personName, {
    kind: input.kind,
    subjectId: input.personId,
    departmentId: job.departmentId,
    ...(job.legalEntityId ? { legalEntityId: job.legalEntityId } : {}),
  });
  return { id: row!.id, approvalRequestId: approval.id };
}

const VERB = { transfer: 'Transfer', promotion: 'Promotion', redesignation: 'Redesignation' };

async function submit(
  s: ScopedSession,
  movementId: string,
  kind: keyof typeof VERB,
  name: string,
  facts: Record<string, string>,
) {
  const send = (title: string) =>
    s.tx.transaction((inner) =>
      submitForApproval(new ScopedSession(inner, s.actor, getFieldCipher()), {
        entityType: MOVE_ENTITY,
        entityId: movementId,
        makerId: s.actor.userId!,
        title: title.slice(0, 200),
        facts,
      }),
    );
  try {
    return await send(`${VERB[kind]}: ${name}`);
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    return send(VERB[kind]);
  }
}

/**
 * The proposer sends the same move again: after a "send back", or after it could not be applied.
 * Either way it is approved afresh (or the proposer withdraws it).
 */
export async function resubmitMovement(s: ScopedSession, movementId: string): Promise<void> {
  const t = trustedSession(s);
  const [row] = await t.tx
    .select()
    .from(movements)
    .where(and(eq(movements.orgId, s.actor.orgId), eq(movements.id, movementId)))
    .for('update');
  if (!row || row.createdBy !== s.actor.userId) throw new NotFoundError();
  if (row.status !== 'sent_back' && row.status !== 'failed')
    throw new ConflictError('errors.movements.notSentBack');
  if (row.status === 'sent_back') {
    const [approval] = await s.tx
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.orgId, s.actor.orgId),
          eq(approvalRequests.entityType, MOVE_ENTITY),
          eq(approvalRequests.entityId, movementId),
          eq(approvalRequests.status, 'sent_back'),
        ),
      );
    if (!approval) throw new NotFoundError();
    await resubmitRequest(s, approval.id);
  } else {
    await submitAgain(s, row);
  }
  await t.tx
    .update(movements)
    .set({
      status: 'pending',
      approvedBy: null,
      decidedAt: null,
      failureCode: null,
      applyAttempts: 0,
    })
    .where(eq(movements.id, movementId))
    .catch(uniqueAs('movements_open_uq', 'errors.movements.alreadyOpen'));
}

/** A failed move is checked against the organisation as it is now before it is sent again. */
async function submitAgain(s: ScopedSession, row: typeof movements.$inferSelect) {
  const t = trustedSession(s);
  const job = await requireProposable(s, row.personId, row.effectiveOn);
  const [open] = await t.tx
    .select({ id: movements.id })
    .from(movements)
    .where(
      and(
        eq(movements.personId, row.personId),
        sql`${movements.status} in ('pending', 'sent_back', 'scheduled')`,
      ),
    );
  if (open) throw new ConflictError('errors.movements.alreadyOpen');
  if (job.employmentId !== row.fromEmploymentId || job.positionId !== row.fromPositionId)
    throw new ConflictError('errors.movements.changedSince');
  const today = await orgToday(t.tx, s.actor.orgId);
  await planMove(t, {
    personId: row.personId,
    kind: row.kind,
    effectiveOn: row.effectiveOn,
    toPositionId: row.toPositionId,
    changes: row.changes,
    teamHandling: row.teamHandling as 'stay' | 'follow' | 'reassign' | null,
    teamToPersonId: await teamPersonOf(t, row, row.effectiveOn > today ? row.effectiveOn : today),
    payRevision: row.payRevision,
    reason: row.reason,
  });
  await s.audit({
    action: 'movements.move.resubmit',
    entityType: AUDIT,
    entityId: row.id,
    before: { status: 'failed', failureCode: row.failureCode },
    after: { status: 'pending' },
  });
  return submit(s, row.id, row.kind, job.personName, {
    kind: row.kind,
    subjectId: row.personId,
    departmentId: job.departmentId,
    ...(job.legalEntityId ? { legalEntityId: job.legalEntityId } : {}),
  });
}

/** An approved move that has not taken effect can be called off by someone who did not propose it. */
export async function cancelMovement(
  s: ScopedSession,
  movementId: string,
  reason: string,
): Promise<void> {
  const userId = requireUser(s);
  const text = reason.trim();
  if (text.length < 5 || text.length > 300)
    throw new ValidationError('errors.movements.reasonRequired');
  const [row] = await s.tx
    .select()
    .from(movements)
    .where(
      and(
        await s.where(movementsResource, p['movements.move.cancel']),
        eq(movements.id, movementId),
      ),
    )
    .for('update');
  if (!row) throw new NotFoundError();
  if (row.status !== 'scheduled' && row.status !== 'failed')
    throw new ConflictError('errors.movements.notScheduled');
  if (row.createdBy === userId) throw new ConflictError('errors.movements.ownProposal');
  await s.tx
    .update(movements)
    .set({ status: 'cancelled', updatedBy: userId })
    .where(eq(movements.id, movementId));
  await s.audit({
    action: 'movements.move.cancel',
    entityType: AUDIT,
    entityId: movementId,
    before: { status: row.status },
    after: { status: 'cancelled' },
    metadata: { reason: text },
  });
}

/** The person a move is about takes no decision on it. */
async function refuseSubject(context: ApprovalOutcomeContext): Promise<void> {
  const [row] = await context.trusted.tx
    .select({ personId: movements.personId })
    .from(movements)
    .where(eq(movements.id, context.request.entityId));
  if (row) await refuseOwnDecision(context, row.personId, 'errors.movements.ownDecision');
}

async function onApproved(context: ApprovalOutcomeContext) {
  const { session, trusted, request } = context;
  await refuseSubject(context);
  const [row] = await trusted.tx
    .update(movements)
    .set({ status: 'scheduled', approvedBy: session.actor.userId, decidedAt: new Date() })
    .where(and(eq(movements.id, request.entityId), eq(movements.status, 'pending')))
    .returning();
  if (!row) throw new ConflictError('errors.movements.notPending');
  await session.audit({
    action: 'movements.move.approve',
    entityType: AUDIT,
    entityId: row.id,
    before: { status: 'pending' },
    after: { status: 'scheduled', effectiveOn: row.effectiveOn },
  });
  const today = await orgToday(trusted.tx, trusted.actor.orgId);
  // A date of today or earlier takes effect now; a later one waits for the worker.
  if (row.effectiveOn <= today) await applyMovement(session, row.id);
}

const settle =
  (status: 'rejected' | 'withdrawn' | 'sent_back') => async (context: ApprovalOutcomeContext) => {
    const { session, trusted, request } = context;
    if (status !== 'withdrawn') await refuseSubject(context);
    const [row] = await trusted.tx
      .update(movements)
      .set({ status, decidedAt: status === 'sent_back' ? null : new Date() })
      .where(
        and(
          eq(movements.id, request.entityId),
          sql`${movements.status} in ('pending', 'sent_back')`,
        ),
      )
      .returning({ id: movements.id });
    if (!row) return;
    await session.audit({
      action: `movements.move.${status}`,
      entityType: AUDIT,
      entityId: row.id,
      after: { status },
    });
  };

let registered = false;
export function registerMovementApproval(): void {
  if (registered) return;
  registered = true;
  defineApprovalEntity({
    entityType: MOVE_ENTITY,
    subject: 'person',
    readPermission: p['movements.move.read'],
    onApproved,
    onRejected: settle('rejected'),
    onSentBack: settle('sent_back'),
    onWithdrawn: settle('withdrawn'),
  });
}

export const OPEN_STATUSES = OPEN;

/** People the actor may propose a move for, by name. */
export async function movableePeople(s: ScopedSession, q: string) {
  if (!hasPermission(s.actor, p['movements.move.propose'])) throw new AccessDeniedError();
  const t = trustedSession(s);
  const today = await orgToday(s.tx, s.actor.orgId);
  const like = `%${q.trim().replace(/[\\%_]/g, '\\$&')}%`;
  const found = await t.tx.execute<{ id: string }>(sql`
    select p.id from people p
     where p.org_id = ${s.actor.orgId}::uuid and p.active and p.full_name ilike ${like}
       and exists (select 1 from employments e where e.person_id = p.id
                    and e.start_date <= ${today}::date and (e.end_date is null or e.end_date >= ${today}::date))
     order by p.full_name limit 20`);
  const out: { personId: string; name: string; title: string }[] = [];
  for (const { id } of found.rows) {
    const job = await jobOn(t, id, today);
    if (job.userId === s.actor.userId) continue;
    const allowed = await s.allows(movementsResource, p['movements.move.propose'], {
      orgId: s.actor.orgId,
      legalEntityId: job.legalEntityId,
      departmentId: job.departmentId,
      personId: id,
    });
    if (allowed) out.push({ personId: id, name: job.personName, title: job.title });
  }
  return out;
}

/** Everything the proposal form chooses from, as of the date the move takes effect. */
export async function movementOptions(
  s: ScopedSession,
  input: { personId: string; effectiveOn?: string | undefined },
) {
  const today = await orgToday(s.tx, s.actor.orgId);
  const on = input.effectiveOn ?? today;
  const job = await requireProposable(s, input.personId, on);
  const t = trustedSession(s);
  const orgId = s.actor.orgId;
  const asOfDate = on > today ? on : today;
  const nodes = await loadNodes(t.tx, orgId, asOfDate);
  // Seats and holders are named only as far as the proposer may read the organisation.
  const readable = hasPermission(s.actor, 'org.position.read')
    ? await loadNodes(t.tx, orgId, asOfDate, await s.where(positionsResource, 'org.position.read'))
    : [];
  const mine = await visibleTo(s, asOfDate);
  const seat = (n: (typeof nodes)[number]) => ({
    positionId: n.positionId,
    code: n.code,
    title: n.title,
    holder: !mine || mine.positions.has(n.positionId) ? (n.holder?.fullName ?? null) : null,
  });
  const named = (table: typeof departments | typeof designations | typeof locations) =>
    t.tx
      .select({ id: table.id, name: table.name })
      .from(table as typeof departments)
      // A location closed on a day is not offered for a move.
      .where(
        table === locations
          ? and(eq(table.orgId, orgId), isNull(locations.closedOn))
          : eq(table.orgId, orgId),
      )
      .orderBy(asc(table.name));
  const gradeRows = await t.tx
    .select({ id: grades.id, code: grades.code, rank: grades.rank })
    .from(grades)
    .where(eq(grades.orgId, orgId))
    .orderBy(desc(grades.rank));
  return {
    today,
    effectiveOn: on,
    person: { personId: input.personId, name: job.personName, positionId: job.positionId },
    current: {
      title: job.title,
      designationId: job.designationId,
      departmentId: job.departmentId,
      gradeId: job.gradeId,
      legalEntityId: job.legalEntityId,
      locationId: job.locationId,
      reportsToPositionId: job.reportsToPositionId,
    },
    before: redacted(await snapshotOf(t, job, today), mine),
    // Only seats of the same employer: another legal entity is not handled by a move.
    vacantSeats: readable
      .filter((n) => n.vacant && n.legalEntityId === job.legalEntityId)
      .map(seat),
    managerSeats: readable
      .filter((n) => n.status === 'active' && n.positionId !== job.positionId)
      .map(seat),
    team: nodes
      .filter((n) => n.reportsToPositionId === job.positionId && n.status !== 'closed')
      .map(seat),
    teamPeople: readable
      .filter((n) => n.holder && n.holder.personId !== input.personId)
      .map((n) => ({ personId: n.holder!.personId, name: n.holder!.fullName, title: n.title })),
    departments: await named(departments),
    designations: await named(designations),
    locations: await named(locations),
    grades: gradeRows.map((g) => ({ id: g.id, name: g.code })),
    /** The first date a move may take effect (after the last locked or paid pay period). */
    earliestDate: await firstAllowedDate(t, input.personId),
  };
}

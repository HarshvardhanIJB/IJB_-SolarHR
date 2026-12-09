import { and, desc, eq, inArray, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  movementLetters,
  movementPayMarkers,
  movements,
  people,
  signingRequests,
  users,
  type JobSnapshot,
} from '@solarhr/db';
import {
  ConflictError,
  hasPermission,
  NotFoundError,
  ValidationError,
  defineResource,
  type ScopedSession,
} from '@solarhr/core';
import type { MovementKind, MovementStatus, TeamHandling } from './client';
import { movementsResource, orgToday, requireUser, trustedSession } from './context';
import { AUDIT, MOVE_ENTITY, movementPermissions as p } from './permissions';
import { redacted, visibleTo, type Visible } from './visibility';

export interface MovementSummary {
  id: string;
  personId: string;
  personName: string;
  kind: MovementKind;
  status: MovementStatus;
  effectiveOn: string;
  before: JobSnapshot;
  after: JobSnapshot;
  /** Null in the person's own view: whether pay is to be revised is not theirs to see. */
  payRevision: boolean | null;
  letter: 'none' | 'queued' | 'waiting_for_template' | 'ready' | 'acknowledged';
}

async function summaries(
  s: ScopedSession,
  where: ReturnType<typeof and>,
  view: { own?: boolean; visible?: Visible | null } = {},
): Promise<MovementSummary[]> {
  const rows = await s.tx
    .select({ move: movements, personName: people.fullName, letter: movementLetters.status })
    .from(movements)
    .innerJoin(people, eq(people.id, movements.personId))
    .leftJoin(movementLetters, eq(movementLetters.movementId, movements.id))
    .where(and(eq(movements.orgId, s.actor.orgId), where))
    .orderBy(desc(movements.effectiveOn), desc(movements.createdAt))
    .limit(200);
  return rows.map(({ move, personName, letter }) => ({
    id: move.id,
    personId: move.personId,
    personName,
    kind: move.kind,
    status: move.status as MovementStatus,
    effectiveOn: move.effectiveOn,
    before: redacted(move.before, view.visible ?? null),
    after: redacted(move.after, view.visible ?? null),
    payRevision: view.own ? null : move.payRevision,
    letter: (letter ?? 'none') as MovementSummary['letter'],
  }));
}

export async function listMovements(
  s: ScopedSession,
  input: { personId?: string | undefined; open?: boolean | undefined } = {},
): Promise<{ today: string; rows: MovementSummary[]; canPropose: boolean }> {
  const scope = await s.where(movementsResource, p['movements.move.read']);
  const today = await orgToday(s.tx, s.actor.orgId);
  return {
    today,
    canPropose: hasPermission(s.actor, p['movements.move.propose']),
    rows: await summaries(
      s,
      and(
        scope,
        input.personId ? eq(movements.personId, input.personId) : undefined,
        input.open
          ? inArray(movements.status, ['pending', 'sent_back', 'scheduled', 'failed'])
          : undefined,
      ),
      { visible: await visibleTo(s, today) },
    ),
  };
}

/** The signed-in person's own applied and scheduled moves. */
export async function myMovements(s: ScopedSession): Promise<MovementSummary[]> {
  if (!s.actor.userId) return [];
  const t = trustedSession(s);
  const [person] = await t.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, s.actor.userId)));
  if (!person) return [];
  return summaries(
    t,
    and(eq(movements.personId, person.id), inArray(movements.status, ['scheduled', 'applied'])),
    { own: true },
  );
}

export async function getMovement(s: ScopedSession, movementId: string) {
  const t = trustedSession(s);
  const [row] = await t.tx
    .select()
    .from(movements)
    .where(and(eq(movements.orgId, s.actor.orgId), eq(movements.id, movementId)));
  if (!row) throw new NotFoundError();
  const [person] = await t.tx.select().from(people).where(eq(people.id, row.personId));
  const own = person!.userId === s.actor.userId;
  const inScope =
    hasPermission(s.actor, p['movements.move.read']) &&
    (await s.allows(movementsResource, p['movements.move.read'], row));
  const [approval] = await t.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, MOVE_ENTITY),
        eq(approvalRequests.entityId, row.id),
      ),
    )
    .orderBy(desc(approvalRequests.createdAt))
    .limit(1);
  const assigned = approval
    ? (
        await t.tx.execute<{ ok: boolean }>(
          sql`select exists (select 1 from approval_assignments a
               where a.org_id = ${s.actor.orgId}::uuid
                 and a.request_id = ${approval.id}::uuid
                 and a.approver_id = ${s.actor.userId}::uuid) as ok`,
        )
      ).rows[0]!.ok
    : false;
  // The person sees their own move once it is approved; before that it is HR's business.
  const ownVisible = own && (row.status === 'scheduled' || row.status === 'applied');
  if (!ownVisible && !inScope && !assigned && row.createdBy !== s.actor.userId)
    throw new NotFoundError();
  // The person sees their own line; everyone else only the names they may read.
  const visible = own ? null : await visibleTo(s, await orgToday(t.tx, s.actor.orgId));
  const [summary] = await summaries(t, and(eq(movements.id, row.id)), { own, visible });
  const names = await t.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      inArray(
        users.id,
        [row.createdBy, row.approvedBy].filter((id): id is string => Boolean(id)),
      ),
    );
  const [letter] = await t.tx
    .select({ letter: movementLetters, signing: signingRequests.status })
    .from(movementLetters)
    .leftJoin(signingRequests, eq(signingRequests.id, movementLetters.signingRequestId))
    .where(eq(movementLetters.movementId, row.id));
  const [marker] = await t.tx
    .select({ status: movementPayMarkers.status })
    .from(movementPayMarkers)
    .where(eq(movementPayMarkers.movementId, row.id));
  const nameOf = (id: string | null) => names.find((n) => n.id === id)?.name ?? null;
  const [teamManager] = row.teamToPositionId
    ? (
        await t.tx.execute<{ name: string }>(sql`
          select coalesce(pe.full_name, v.title) as name from position_versions v
            left join employments e on e.position_id = v.position_id and e.end_date is null
            left join people pe on pe.id = e.person_id
           where v.position_id = ${row.teamToPositionId}::uuid
           order by v.effective_from desc limit 1`)
      ).rows
    : [];
  return {
    ...summary!,
    reason: own ? null : row.reason,
    teamHandling: own ? null : (row.teamHandling as TeamHandling | null),
    teamManager:
      own || !teamManager || (visible && !visible.names.has(teamManager.name))
        ? null
        : teamManager.name,
    proposedBy: nameOf(row.createdBy),
    approvedBy: nameOf(row.approvedBy),
    failureCode: row.failureCode,
    approvalRequestId: approval?.id ?? null,
    payMarker: own ? null : (marker?.status ?? null),
    letterSigning: letter?.signing ?? null,
    own,
    can: {
      cancel:
        (row.status === 'scheduled' || row.status === 'failed') &&
        row.createdBy !== s.actor.userId &&
        (await s.allows(movementsResource, p['movements.move.cancel'], row)),
      sign: own && letter?.letter.status === 'ready' && letter.signing === 'pending',
      resubmit:
        (row.status === 'sent_back' || row.status === 'failed') && row.createdBy === s.actor.userId,
      withdraw:
        (row.status === 'pending' || row.status === 'sent_back') &&
        row.createdBy === s.actor.userId,
    },
  };
}

const markersResource = defineResource({
  type: 'movements.pay_marker',
  table: movementPayMarkers,
  permissions: {
    read: p['movements.pay_marker.read'],
    create: p['movements.pay_marker.manage'],
    update: p['movements.pay_marker.manage'],
    delete: p['movements.pay_marker.manage'],
  },
  scope: {
    entity: movementPayMarkers.legalEntityId,
    department: movementPayMarkers.departmentId,
    subject: movementPayMarkers.personId,
  },
});

export interface PayRevisionMarker {
  id: string;
  movementId: string;
  personId: string;
  personName: string;
  employmentId: string;
  kind: MovementKind;
  effectiveOn: string;
}

/** Moves waiting for a pay revision: the seam for the salary revision package. */
export async function pendingPayRevisions(s: ScopedSession): Promise<PayRevisionMarker[]> {
  const scope = await s.where(markersResource, p['movements.pay_marker.read']);
  return s.tx
    .select({
      id: movementPayMarkers.id,
      movementId: movementPayMarkers.movementId,
      personId: movementPayMarkers.personId,
      personName: people.fullName,
      employmentId: movementPayMarkers.employmentId,
      kind: movements.kind,
      effectiveOn: movementPayMarkers.effectiveOn,
    })
    .from(movementPayMarkers)
    .innerJoin(movements, eq(movements.id, movementPayMarkers.movementId))
    .innerJoin(people, eq(people.id, movementPayMarkers.personId))
    .where(and(scope, eq(movementPayMarkers.status, 'pending')))
    .orderBy(movementPayMarkers.effectiveOn);
}

export async function markPayRevisionHandled(
  s: ScopedSession,
  markerId: string,
  reference: string,
): Promise<void> {
  const userId = requireUser(s);
  const ref = reference.trim();
  if (ref.length < 2 || ref.length > 100)
    throw new ValidationError('errors.movements.reasonRequired');
  const [row] = await s.tx
    .select()
    .from(movementPayMarkers)
    .where(
      and(
        await s.where(markersResource, p['movements.pay_marker.manage']),
        eq(movementPayMarkers.id, markerId),
      ),
    )
    .for('update');
  if (!row) throw new NotFoundError();
  if (row.status !== 'pending') throw new ConflictError('errors.movements.notPending');
  await s.tx
    .update(movementPayMarkers)
    .set({ status: 'handled', handledBy: userId, handledAt: new Date(), handledRef: ref })
    .where(eq(movementPayMarkers.id, markerId));
  await s.audit({
    action: 'movements.pay_marker.handled',
    entityType: AUDIT,
    entityId: row.movementId,
    before: { status: 'pending' },
    after: { status: 'handled', reference: ref },
  });
}

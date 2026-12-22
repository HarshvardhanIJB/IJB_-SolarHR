import { z } from 'zod';
import { and, asc, desc, eq, gte, inArray, isNotNull, lte, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  departments,
  employments,
  grades,
  jobOpenings,
  people,
  positionChangeRequests,
  positions,
  requisitions,
  sequenceFormats,
  users,
  type Executor,
} from '@solarhr/db';
import {
  ConflictError,
  hasPermission,
  defineApprovalEntity,
  listInbox,
  nextNumber,
  NotFoundError,
  resubmitRequest,
  submitForApproval,
  ValidationError,
  type ResourceDef,
  type ScopedSession,
  type ScopedTable,
} from '@solarhr/core';
import {
  loadNodes,
  proposeChange,
  requisitionDraftFromPosition,
  type PositionNode,
  type RequisitionDraft,
} from '@solarhr/module-org';
import { recruitmentPermissions as p } from '../permissions';
import { requisitionsManageResource, requisitionsResource } from '../resources';
import { addDaysISO, assertDate, paiseText, sessionToday } from '../util';
import { previousHolderOf } from './previous-holder';
import { closeOpeningForRequisition, unpublishOpeningForRequisition } from '../openings/lifecycle';
import { checkSalaryBand } from './band';
import {
  CLOSES_OPENING,
  isFinal,
  nextState,
  OPEN_STATES,
  type RequisitionAction,
  type RequisitionState,
} from './state';

export const REQUISITION_ENTITY = 'recruitment.requisition';

type Row = typeof requisitions.$inferSelect;

// ── input ────────────────────────────────────────────────────────────────────────────────────────

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const paise = z
  .union([z.bigint(), z.string().regex(/^\d{1,15}$/), z.number().int().nonnegative()])
  .transform((value) => BigInt(value));

export const newSeatSchema = z.object({
  title: z.string().trim().min(1).max(160),
  designationId: id.nullish(),
  departmentId: id,
  gradeId: id,
  legalEntityId: id.nullish(),
  locationId: id.nullish(),
  costCentreId: id.nullish(),
  reportsToPositionId: id.nullish(),
});
export type NewSeat = z.infer<typeof newSeatSchema>;

/**
 * A draft may be started with the seat alone (from the org chart) and filled in afterwards:
 * submitting checks that the budget and the justification are there.
 */
const details = {
  reason: z.enum(['new_seat', 'replacement']).optional(),
  replacesPersonId: id.nullish(),
  replacedLeftOn: date.nullish(),
  budgetMinPaise: paise.optional(),
  budgetMaxPaise: paise.optional(),
  targetJoinDate: date.optional(),
  justification: z.string().trim().max(2000).optional(),
  hiringManagerUserId: id.nullish(),
  recruiterUserId: id.nullish(),
};

export const createRequisitionSchema = z
  .object({ positionId: id.optional(), newSeat: newSeatSchema.optional(), ...details })
  .refine((v) => (v.positionId === undefined) !== (v.newSeat === undefined), {
    message: 'Give either an existing seat or a new seat',
  });
export type CreateRequisitionInput = z.input<typeof createRequisitionSchema>;

export const updateRequisitionSchema = z.object({
  reason: details.reason,
  replacesPersonId: details.replacesPersonId,
  replacedLeftOn: details.replacedLeftOn,
  budgetMinPaise: paise.optional(),
  budgetMaxPaise: paise.optional(),
  targetJoinDate: date.optional(),
  justification: details.justification,
  hiringManagerUserId: details.hiringManagerUserId,
  recruiterUserId: details.recruiterUserId,
  newSeat: newSeatSchema.optional(),
});
export type UpdateRequisitionInput = z.input<typeof updateRequisitionSchema>;

// ── helpers ──────────────────────────────────────────────────────────────────────────────────────

/** Makes sure the number format exists (org-wide, restarts each financial year). */
export async function ensureSequenceFormat(
  ex: Executor,
  orgId: string,
  kind: string,
  template: string,
): Promise<void> {
  const [existing] = await ex
    .select({ id: sequenceFormats.id })
    .from(sequenceFormats)
    .where(and(eq(sequenceFormats.orgId, orgId), eq(sequenceFormats.kind, kind)))
    .limit(1);
  if (existing) return;
  await ex
    .insert(sequenceFormats)
    .values({ orgId, legalEntityId: null, kind, template, reset: 'yearly', yearStartMonth: 4 })
    .onConflictDoNothing();
}

async function gradeOf(ex: Executor, orgId: string, gradeId: string) {
  const [grade] = await ex
    .select({ id: grades.id, code: grades.code, rank: grades.rank })
    .from(grades)
    .where(and(eq(grades.orgId, orgId), eq(grades.id, gradeId)));
  if (!grade) throw new ValidationError('errors.recruitment.requisition.unknownReference');
  return grade;
}

function assertBudget(min: bigint, max: bigint): void {
  if (min < 0n || max < min || max > 1_000_000_000_000n) {
    throw new ValidationError('errors.recruitment.requisition.badBudget');
  }
}

/**
 * The seat's draft, for a seat that is vacant today or whose holder is leaving on a known date
 * (then as it will be the day after the last day).
 */
async function hireableDraft(s: ScopedSession, positionId: string): Promise<RequisitionDraft> {
  const today = await sessionToday(s);
  try {
    return await requisitionDraftFromPosition(s, positionId, today);
  } catch (error) {
    if (!(error instanceof ValidationError) || error.code !== 'errors.org.chart.notVacant') {
      throw error;
    }
    const [leaving] = await s.tx
      .select({ endDate: employments.endDate })
      .from(employments)
      .where(
        and(
          eq(employments.orgId, s.actor.orgId),
          eq(employments.positionId, positionId),
          isNotNull(employments.endDate),
          gte(employments.endDate, today),
        ),
      )
      .orderBy(asc(employments.endDate))
      .limit(1);
    if (!leaving?.endDate) throw error;
    return requisitionDraftFromPosition(s, positionId, addDaysISO(leaving.endDate, 1));
  }
}

/** The person who held the seat last (ended on or before the date), where the records show it. */
async function previousHolder(
  s: ScopedSession,
  positionId: string,
  asOf: string,
): Promise<{ personId: string; leftOn: string | null } | null> {
  const rows = await s.tx
    .select({
      personId: employments.personId,
      endDate: employments.endDate,
      continuedByEmploymentId: employments.continuedByEmploymentId,
    })
    .from(employments)
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        eq(employments.positionId, positionId),
        isNotNull(employments.endDate),
        lte(employments.endDate, asOf),
      ),
    )
    .orderBy(desc(employments.endDate))
    .limit(1);
  return previousHolderOf(rows.flatMap((r) => (r.endDate ? [{ ...r, endDate: r.endDate }] : [])));
}

async function assertSeatFree(s: ScopedSession, positionId: string, exceptId?: string) {
  const [open] = await s.tx
    .select({ id: requisitions.id })
    .from(requisitions)
    .where(
      and(
        eq(requisitions.orgId, s.actor.orgId),
        eq(requisitions.positionId, positionId),
        inArray(requisitions.state, [...OPEN_STATES]),
      ),
    )
    .limit(1);
  if (open && open.id !== exceptId) {
    throw new ConflictError('errors.recruitment.requisition.seatTaken');
  }
}

async function assertUserInOrg(s: ScopedSession, userId: string | null | undefined) {
  if (!userId) return;
  const [user] = await s.tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.orgId, s.actor.orgId), eq(users.id, userId), eq(users.userType, 'staff')));
  if (!user) throw new ValidationError('errors.recruitment.requisition.unknownReference');
}

async function assertNewSeatReferences(s: ScopedSession, seat: NewSeat) {
  await gradeOf(s.tx, s.actor.orgId, seat.gradeId);
  const [department] = await s.tx
    .select({ id: departments.id })
    .from(departments)
    .where(and(eq(departments.orgId, s.actor.orgId), eq(departments.id, seat.departmentId)));
  if (!department) throw new ValidationError('errors.recruitment.requisition.unknownReference');
}

/** Locks a requisition the actor may change with `permission` (NotFound outside their scope). */
async function lockRow(
  s: ScopedSession,
  resource: ResourceDef<ScopedTable>,
  permission: string,
  idValue: string,
): Promise<Row> {
  const scope = await s.where(resource, permission);
  const [row] = await s.tx
    .select()
    .from(requisitions)
    .where(and(scope, eq(requisitions.id, idValue)))
    .limit(1)
    .for('update');
  if (!row) throw new NotFoundError();
  return row;
}

async function latestApprovalId(
  ex: Executor,
  orgId: string,
  requisitionId: string,
): Promise<{ id: string; status: string } | null> {
  const [row] = await ex
    .select({ id: approvalRequests.id, status: approvalRequests.status })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, orgId),
        eq(approvalRequests.entityType, REQUISITION_ENTITY),
        eq(approvalRequests.entityId, requisitionId),
      ),
    )
    .orderBy(desc(approvalRequests.createdAt))
    .limit(1);
  return row ?? null;
}

// ── create and edit ──────────────────────────────────────────────────────────────────────────────

/**
 * Creates a draft requisition for a seat. An existing seat must be vacant today or have a holder
 * who is leaving; the grade, department and the rest come from the seat. A new seat is only
 * proposed here: it is created through the organisation's change process when the requisition is
 * submitted.
 */
export async function createRequisition(
  s: ScopedSession,
  rawInput: CreateRequisitionInput,
): Promise<Row> {
  const input = createRequisitionSchema.parse(rawInput);
  const orgId = s.actor.orgId;
  const today = await sessionToday(s);
  const budgetMin = input.budgetMinPaise ?? 0n;
  const budgetMax = input.budgetMaxPaise ?? budgetMin;
  const targetJoinDate = input.targetJoinDate ?? addDaysISO(today, 60);
  assertDate(targetJoinDate);
  assertBudget(budgetMin, budgetMax);
  if (targetJoinDate < today) {
    throw new ValidationError('errors.recruitment.requisition.targetInPast');
  }
  await assertUserInOrg(s, input.hiringManagerUserId);
  await assertUserInOrg(s, input.recruiterUserId);

  let seat: {
    positionId: string | null;
    proposedSeat: NewSeat | null;
    title: string;
    designationId: string | null;
    departmentId: string;
    gradeId: string;
    legalEntityId: string | null;
    locationId: string | null;
    costCentreId: string | null;
  };
  let reason: 'new_seat' | 'replacement';
  let replaces: { personId: string; leftOn: string | null } | null = null;
  if (input.positionId) {
    const draft = await hireableDraft(s, input.positionId);
    await assertSeatFree(s, input.positionId);
    seat = {
      positionId: input.positionId,
      proposedSeat: null,
      title: draft.title,
      designationId: draft.designation?.id ?? null,
      departmentId: draft.department.id,
      gradeId: draft.grade.id,
      legalEntityId: draft.legalEntity?.id ?? null,
      locationId: draft.location?.id ?? null,
      costCentreId: draft.costCentre?.id ?? null,
    };
    reason = input.reason ?? draft.kind;
    replaces = await previousHolder(s, input.positionId, draft.asOf);
  } else {
    const proposed = input.newSeat!;
    await assertNewSeatReferences(s, proposed);
    seat = {
      positionId: null,
      proposedSeat: proposed,
      title: proposed.title,
      designationId: proposed.designationId ?? null,
      departmentId: proposed.departmentId,
      gradeId: proposed.gradeId,
      legalEntityId: proposed.legalEntityId ?? null,
      locationId: proposed.locationId ?? null,
      costCentreId: proposed.costCentreId ?? null,
    };
    reason = 'new_seat';
  }

  const grade = await gradeOf(s.tx, orgId, seat.gradeId);
  if (budgetMax > 0n) await assertBand(s, seat, grade, budgetMin, budgetMax, targetJoinDate);

  // Numbered per legal entity and financial year (the org's `requisition` format).
  await ensureSequenceFormat(s.tx, orgId, 'requisition', 'REQ/{ENTITY}/{FY_SHORT}/{SEQ:4}');
  if (!seat.legalEntityId) {
    throw new ValidationError('errors.recruitment.requisition.entityRequired');
  }
  const { formatted } = await nextNumber(s.tx, {
    orgId,
    kind: 'requisition',
    legalEntityId: seat.legalEntityId,
    onDate: today,
  });
  const created = await s.create(requisitionsResource, {
    number: formatted,
    positionId: seat.positionId,
    proposedSeat: seat.proposedSeat,
    state: 'draft',
    reason,
    replacesPersonId:
      input.replacesPersonId ?? (reason === 'replacement' ? (replaces?.personId ?? null) : null),
    replacedLeftOn:
      input.replacedLeftOn ?? (reason === 'replacement' ? (replaces?.leftOn ?? null) : null),
    title: seat.title,
    designationId: seat.designationId,
    departmentId: seat.departmentId,
    gradeId: seat.gradeId,
    legalEntityId: seat.legalEntityId,
    locationId: seat.locationId,
    costCentreId: seat.costCentreId,
    budgetMinPaise: budgetMin,
    budgetMaxPaise: budgetMax,
    targetJoinDate,
    justification: input.justification ?? '',
    hiringManagerUserId: input.hiringManagerUserId ?? s.actor.userId,
    recruiterUserId: input.recruiterUserId ?? null,
  });
  return created;
}

async function assertBand(
  s: ScopedSession,
  seat: { departmentId: string; legalEntityId: string | null },
  grade: { id: string; code: string; rank: number },
  min: bigint,
  max: bigint,
  asOf: string,
) {
  const result = await checkSalaryBand(s, {
    gradeId: grade.id,
    gradeCode: grade.code,
    gradeRank: grade.rank,
    minPaise: min,
    maxPaise: max,
    asOf,
    departmentId: seat.departmentId,
    legalEntityId: seat.legalEntityId,
  });
  if (!result.ok) throw new ValidationError(result.code);
}

/**
 * "Hire for this seat": the open requisition of the seat if there is one the viewer may see,
 * otherwise a new draft pre-filled from the seat (to be completed and submitted).
 */
export async function startRequisitionFromSeat(
  s: ScopedSession,
  positionId: string,
): Promise<{ id: string; state: RequisitionState; created: boolean }> {
  const [open] = await s.list(requisitionsResource, {
    where: and(
      eq(requisitions.positionId, positionId),
      inArray(requisitions.state, [...OPEN_STATES]),
    ),
    limit: 1,
  });
  if (open) return { id: open.id, state: open.state, created: false };
  const row = await createRequisition(s, { positionId });
  return { id: row.id, state: row.state, created: true };
}

/** Edits a draft (including one that was sent back). The seat itself cannot be changed. */
export async function updateRequisition(
  s: ScopedSession,
  requisitionId: string,
  rawPatch: UpdateRequisitionInput,
): Promise<Row> {
  const patch = updateRequisitionSchema.parse(rawPatch);
  const row = await lockRow(
    s,
    requisitionsResource,
    p['recruitment.requisition.create'],
    requisitionId,
  );
  if (row.state !== 'draft') throw new ConflictError('errors.recruitment.requisition.notDraft');
  const min = patch.budgetMinPaise ?? row.budgetMinPaise;
  const max = patch.budgetMaxPaise ?? row.budgetMaxPaise;
  assertBudget(min, max);
  const target = patch.targetJoinDate ?? row.targetJoinDate;
  assertDate(target);
  if (patch.targetJoinDate && target < (await sessionToday(s))) {
    throw new ValidationError('errors.recruitment.requisition.targetInPast');
  }
  if (patch.hiringManagerUserId !== undefined) await assertUserInOrg(s, patch.hiringManagerUserId);
  if (patch.recruiterUserId !== undefined) await assertUserInOrg(s, patch.recruiterUserId);
  const changes: Partial<typeof requisitions.$inferInsert> = {};
  if (patch.reason !== undefined && row.positionId) changes.reason = patch.reason;
  if (patch.replacesPersonId !== undefined) changes.replacesPersonId = patch.replacesPersonId;
  if (patch.replacedLeftOn !== undefined) changes.replacedLeftOn = patch.replacedLeftOn;
  if (patch.budgetMinPaise !== undefined) changes.budgetMinPaise = min;
  if (patch.budgetMaxPaise !== undefined) changes.budgetMaxPaise = max;
  if (patch.targetJoinDate !== undefined) changes.targetJoinDate = target;
  if (patch.justification !== undefined) changes.justification = patch.justification;
  if (patch.hiringManagerUserId !== undefined)
    changes.hiringManagerUserId = patch.hiringManagerUserId;
  if (patch.recruiterUserId !== undefined) changes.recruiterUserId = patch.recruiterUserId;
  if (patch.newSeat !== undefined) {
    if (row.positionId || row.positionChangeRequestId) {
      throw new ValidationError('errors.recruitment.requisition.seatFixed');
    }
    await assertNewSeatReferences(s, patch.newSeat);
    changes.proposedSeat = patch.newSeat;
    changes.title = patch.newSeat.title;
    changes.designationId = patch.newSeat.designationId ?? null;
    changes.departmentId = patch.newSeat.departmentId;
    changes.gradeId = patch.newSeat.gradeId;
    changes.legalEntityId = patch.newSeat.legalEntityId ?? null;
    changes.locationId = patch.newSeat.locationId ?? null;
    changes.costCentreId = patch.newSeat.costCentreId ?? null;
  }
  const grade = await gradeOf(
    s.tx,
    s.actor.orgId,
    (changes.gradeId as string | undefined) ?? row.gradeId,
  );
  if (max > 0n) {
    await assertBand(
      s,
      {
        departmentId: (changes.departmentId as string | undefined) ?? row.departmentId,
        legalEntityId:
          changes.legalEntityId !== undefined ? changes.legalEntityId : row.legalEntityId,
      },
      grade,
      min,
      max,
      target,
    );
  }
  return s.update(requisitionsResource, requisitionId, changes as never);
}

// ── approval ─────────────────────────────────────────────────────────────────────────────────────

/** Sends a draft for approval (or sends it again after it was returned for changes). */
export async function submitRequisition(s: ScopedSession, requisitionId: string): Promise<Row> {
  const row = await lockRow(
    s,
    requisitionsResource,
    p['recruitment.requisition.create'],
    requisitionId,
  );
  const to = nextState(row.state, 'submit');
  const orgId = s.actor.orgId;
  const today = await sessionToday(s);
  if (row.targetJoinDate < today) {
    throw new ValidationError('errors.recruitment.requisition.targetInPast');
  }
  if (row.budgetMaxPaise <= 0n || row.justification.trim().length < 10) {
    throw new ValidationError('errors.recruitment.requisition.incomplete');
  }

  let seat = {
    title: row.title,
    designationId: row.designationId,
    departmentId: row.departmentId,
    gradeId: row.gradeId,
    legalEntityId: row.legalEntityId,
    locationId: row.locationId,
    costCentreId: row.costCentreId,
  };
  let positionChangeRequestId = row.positionChangeRequestId;
  if (row.positionId) {
    // The seat must still be there to hire into: refreshed from the position, never retyped.
    const draft = await hireableDraft(s, row.positionId);
    await assertSeatFree(s, row.positionId, row.id);
    seat = {
      title: draft.title,
      designationId: draft.designation?.id ?? null,
      departmentId: draft.department.id,
      gradeId: draft.grade.id,
      legalEntityId: draft.legalEntity?.id ?? null,
      locationId: draft.location?.id ?? null,
      costCentreId: draft.costCentre?.id ?? null,
    };
  } else if (!positionChangeRequestId) {
    const proposed = newSeatSchema.parse(row.proposedSeat);
    const { request } = await proposeChange(s, {
      kind: 'create',
      effectiveFrom: today,
      reason: `Seat proposed with requisition ${row.number}`,
      values: {
        title: proposed.title,
        designationId: proposed.designationId ?? null,
        departmentId: proposed.departmentId,
        gradeId: proposed.gradeId,
        legalEntityId: proposed.legalEntityId ?? null,
        locationId: proposed.locationId ?? null,
        costCentreId: proposed.costCentreId ?? null,
        reportsToPositionId: proposed.reportsToPositionId ?? null,
      },
    });
    positionChangeRequestId = request.id;
  }
  const grade = await gradeOf(s.tx, orgId, seat.gradeId);
  await assertBand(s, seat, grade, row.budgetMinPaise, row.budgetMaxPaise, row.targetJoinDate);

  const previous = await latestApprovalId(s.tx, orgId, row.id);
  const facts = {
    departmentId: seat.departmentId,
    ...(seat.legalEntityId ? { legalEntityId: seat.legalEntityId } : {}),
    gradeRank: grade.rank,
    grade: grade.code,
    amountPaise: row.budgetMaxPaise,
  };
  const title = `Hire: ${seat.title} (${row.number})`.slice(0, 200);
  if (previous?.status === 'sent_back') {
    await resubmitRequest(s, previous.id, { facts, title });
  } else {
    await submitForApproval(s, {
      entityType: REQUISITION_ENTITY,
      entityId: row.id,
      makerId: row.createdBy ?? s.actor.userId!,
      title,
      facts,
    });
  }
  // The approval may have finished at once (every step skipped); then the handler has already
  // moved the state, so only a still-draft record becomes "submitted".
  const [current] = await s.tx.select().from(requisitions).where(eq(requisitions.id, row.id));
  const after =
    current && current.state === 'draft'
      ? await s.update(requisitionsResource, row.id, {
          ...seat,
          positionChangeRequestId,
          state: to,
          returnedComment: null,
          submittedAt: new Date(),
        })
      : current!;
  await s.audit({
    action: 'recruitment.requisition.submit',
    entityType: 'recruitment.requisition',
    entityId: row.id,
    before: { state: row.state },
    after: { state: after.state },
    metadata: { number: row.number },
  });
  return after;
}

/** Links a proposed new seat to its position once the seat's own change has been approved. */
export async function syncProposedSeat(s: ScopedSession, row: Row): Promise<Row> {
  if (row.positionId || !row.positionChangeRequestId) return row;
  const [change] = await s.tx
    .select({
      status: positionChangeRequests.status,
      positionId: positionChangeRequests.positionId,
    })
    .from(positionChangeRequests)
    .where(eq(positionChangeRequests.id, row.positionChangeRequestId));
  if (!change || change.status !== 'approved' || !change.positionId) return row;
  const [updated] = await s.tx
    .update(requisitions)
    .set({ positionId: change.positionId })
    .where(eq(requisitions.id, row.id))
    .returning();
  await s.audit({
    action: 'recruitment.requisition.seat_linked',
    entityType: 'recruitment.requisition',
    entityId: row.id,
    after: { positionId: change.positionId },
  });
  return updated ?? row;
}

async function applyOutcome(
  trusted: ScopedSession,
  requisitionId: string,
  action: 'approve' | 'reject' | 'send_back' | 'withdraw',
  extra: Partial<typeof requisitions.$inferInsert>,
  metadata: Record<string, unknown>,
): Promise<void> {
  const [row] = await trusted.tx
    .select()
    .from(requisitions)
    .where(and(eq(requisitions.orgId, trusted.actor.orgId), eq(requisitions.id, requisitionId)))
    .for('update');
  if (!row) throw new NotFoundError();
  const to = nextState(row.state, action);
  const [updated] = await trusted.tx
    .update(requisitions)
    .set({ ...extra, state: to })
    .where(eq(requisitions.id, row.id))
    .returning();
  await trusted.audit({
    action: `recruitment.requisition.${action}`,
    entityType: 'recruitment.requisition',
    entityId: row.id,
    before: { state: row.state },
    after: { state: to },
    metadata,
  });
  if (action === 'approve' && updated) await syncProposedSeat(trusted, updated);
}

let registered = false;

/** Registers the approval entity of requisitions (idempotent). */
export function registerRequisitionApproval(): void {
  if (registered) return;
  registered = true;
  defineApprovalEntity({
    entityType: REQUISITION_ENTITY,
    subject: 'none',
    noSubjectReason: 'A requisition is about a position, not a person.',
    readPermission: p['recruitment.requisition.read'],
    onApproved: ({ trusted, request, session }) =>
      applyOutcome(
        trusted,
        request.entityId,
        'approve',
        { decidedAt: new Date() },
        { approvalRequestId: request.id, decidedBy: session.actor.userId },
      ),
    onRejected: ({ trusted, request, session }) =>
      applyOutcome(
        trusted,
        request.entityId,
        'reject',
        { decidedAt: new Date() },
        { approvalRequestId: request.id, decidedBy: session.actor.userId },
      ),
    onSentBack: ({ trusted, request, comment, session }) =>
      applyOutcome(
        trusted,
        request.entityId,
        'send_back',
        { returnedComment: comment, submittedAt: null },
        { approvalRequestId: request.id, decidedBy: session.actor.userId },
      ),
    onWithdrawn: ({ trusted, request, session }) =>
      applyOutcome(
        trusted,
        request.entityId,
        'withdraw',
        { submittedAt: null },
        { approvalRequestId: request.id, decidedBy: session.actor.userId },
      ),
  });
}

// ── hold, cancel, close, fill ────────────────────────────────────────────────────────────────────

async function transition(
  s: ScopedSession,
  requisitionId: string,
  action: RequisitionAction,
  options: { reason?: string | null; manage: boolean },
): Promise<Row> {
  const resource = options.manage ? requisitionsManageResource : requisitionsResource;
  const permission = options.manage
    ? p['recruitment.requisition.manage']
    : p['recruitment.requisition.create'];
  const row = await lockRow(s, resource, permission, requisitionId);
  const to = nextState(row.state, action);
  const reason = options.reason?.trim() || null;
  if ((action === 'cancel' || action === 'close') && !reason) {
    throw new ValidationError('errors.recruitment.requisition.reasonRequired');
  }
  const closing = CLOSES_OPENING.includes(action);
  const [updated] = await s.tx
    .update(requisitions)
    .set({
      state: to,
      updatedBy: s.actor.userId,
      ...(closing ? { closedAt: new Date(), closeReason: reason } : {}),
    })
    .where(eq(requisitions.id, row.id))
    .returning();
  await s.audit({
    action: `recruitment.requisition.${action}`,
    entityType: 'recruitment.requisition',
    entityId: row.id,
    before: { state: row.state },
    after: { state: to },
    metadata: { number: row.number, ...(reason ? { reason } : {}) },
  });
  if (closing) await closeOpeningForRequisition(s, row.id, `requisition_${to}`);
  if (action === 'hold') await unpublishOpeningForRequisition(s, row.id);
  return updated!;
}

/** Cancels a draft (its maker) or an approved or held requisition (HR). A reason is required. */
export async function cancelRequisition(
  s: ScopedSession,
  requisitionId: string,
  reason: string,
): Promise<Row> {
  const [row] = await s.tx
    .select({ state: requisitions.state })
    .from(requisitions)
    .where(eq(requisitions.id, requisitionId));
  return transition(s, requisitionId, 'cancel', { reason, manage: row?.state !== 'draft' });
}

export const holdRequisition = (s: ScopedSession, requisitionId: string) =>
  transition(s, requisitionId, 'hold', { manage: true });
export const resumeRequisition = (s: ScopedSession, requisitionId: string) =>
  transition(s, requisitionId, 'resume', { manage: true });
export const closeRequisition = (s: ScopedSession, requisitionId: string, reason: string) =>
  transition(s, requisitionId, 'close', { reason, manage: true });
/** Called by the hiring packages when the offer is accepted and the person joins. */
export const markRequisitionFilled = (s: ScopedSession, requisitionId: string) =>
  transition(s, requisitionId, 'fill', { manage: true });

// ── reading ──────────────────────────────────────────────────────────────────────────────────────

/** Why an approved requisition's seat can no longer be hired into, or null. */
export type SeatFlag = 'held' | 'frozen' | 'closed' | 'missing';

/**
 * An approved (or held) requisition whose seat stops being vacant is flagged. A holder who leaves
 * before the target joining date does not count: that is the "soon vacant" case.
 */
export function seatFlagOf(
  requisition: Pick<Row, 'state' | 'positionId' | 'targetJoinDate'>,
  node: Pick<PositionNode, 'status' | 'holder'> | undefined,
): SeatFlag | null {
  if (requisition.state !== 'approved' && requisition.state !== 'on_hold') return null;
  if (!requisition.positionId) return null;
  if (!node) return 'missing';
  if (node.status === 'closed') return 'closed';
  if (node.status === 'frozen') return 'frozen';
  const holder = node.holder;
  if (holder && (holder.endDate === null || holder.endDate >= requisition.targetJoinDate)) {
    return 'held';
  }
  return null;
}

export interface RequisitionView {
  id: string;
  number: string;
  state: RequisitionState;
  reason: Row['reason'];
  positionId: string | null;
  positionCode: string | null;
  title: string;
  designationId: string | null;
  departmentId: string;
  gradeId: string;
  gradeCode: string;
  gradeRank: number;
  legalEntityId: string | null;
  locationId: string | null;
  costCentreId: string | null;
  budgetMinPaise: string;
  budgetMaxPaise: string;
  targetJoinDate: string;
  justification: string;
  hiringManager: { id: string; name: string } | null;
  recruiter: { id: string; name: string } | null;
  createdBy: string | null;
  createdByName: string | null;
  replaces: { personId: string; name: string | null } | null;
  replacedLeftOn: string | null;
  returnedComment: string | null;
  closeReason: string | null;
  submittedAt: string | null;
  decidedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  approvalRequestId: string | null;
  /** The approval is waiting for the viewer. */
  awaitingMe: boolean;
  openingId: string | null;
  openingStatus: string | null;
  seatFlag: SeatFlag | null;
  proposedSeat: NewSeat | null;
  newSeatStatus: string | null;
  can: {
    edit: boolean;
    submit: boolean;
    cancel: boolean;
    hold: boolean;
    resume: boolean;
    close: boolean;
    fill: boolean;
    createOpening: boolean;
  };
}

async function toViews(s: ScopedSession, rows: Row[]): Promise<RequisitionView[]> {
  if (rows.length === 0) return [];
  const orgId = s.actor.orgId;
  const today = await sessionToday(s);
  const ids = rows.map((r) => r.id);
  const userIds = [
    ...new Set(
      rows
        .flatMap((r) => [r.hiringManagerUserId, r.recruiterUserId, r.createdBy])
        .filter((v): v is string => Boolean(v)),
    ),
  ];
  const names = new Map(
    (userIds.length
      ? await s.tx
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(and(eq(users.orgId, orgId), inArray(users.id, userIds)))
      : []
    ).map((u) => [u.id, u.name]),
  );
  const gradeRows = await s.tx
    .select({ id: grades.id, code: grades.code, rank: grades.rank })
    .from(grades)
    .where(eq(grades.orgId, orgId));
  const gradeById = new Map(gradeRows.map((g) => [g.id, g]));
  const approvals = await s.tx
    .select({
      id: approvalRequests.id,
      entityId: approvalRequests.entityId,
      createdAt: approvalRequests.createdAt,
    })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, orgId),
        eq(approvalRequests.entityType, REQUISITION_ENTITY),
        inArray(approvalRequests.entityId, ids),
      ),
    )
    .orderBy(asc(approvalRequests.createdAt));
  const approvalOf = new Map(approvals.map((a) => [a.entityId, a.id]));
  const waiting = new Set(
    (await listInbox(s, { entityType: REQUISITION_ENTITY, limit: 200 })).map((i) => i.entityId),
  );
  const openings = await s.tx
    .select({
      id: jobOpenings.id,
      requisitionId: jobOpenings.requisitionId,
      status: jobOpenings.status,
    })
    .from(jobOpenings)
    .where(and(eq(jobOpenings.orgId, orgId), inArray(jobOpenings.requisitionId, ids)));
  const openingOf = new Map(openings.map((o) => [o.requisitionId, o]));
  const positionIds = rows.map((r) => r.positionId).filter((v): v is string => Boolean(v));
  const codes = new Map(
    (positionIds.length
      ? await s.tx
          .select({ id: positions.id, code: positions.code })
          .from(positions)
          .where(inArray(positions.id, positionIds))
      : []
    ).map((r) => [r.id, r.code]),
  );
  const nodes = new Map(
    (await loadNodes(s.tx, orgId, today)).map((node) => [node.positionId, node]),
  );
  const replacedIds = rows.map((r) => r.replacesPersonId).filter((v): v is string => Boolean(v));
  const canReadPeople = hasPermission(s.actor, 'org.person.read');
  const replacedNames = new Map(
    (replacedIds.length && canReadPeople
      ? await s.tx
          .select({ id: people.id, name: people.fullName })
          .from(people)
          .where(and(eq(people.orgId, orgId), inArray(people.id, replacedIds)))
      : []
    ).map((r) => [r.id, r.name]),
  );
  const changeIds = rows
    .map((r) => r.positionChangeRequestId)
    .filter((v): v is string => Boolean(v));
  const changeStatus = new Map(
    (changeIds.length
      ? await s.tx
          .select({ id: positionChangeRequests.id, status: positionChangeRequests.status })
          .from(positionChangeRequests)
          .where(inArray(positionChangeRequests.id, changeIds))
      : []
    ).map((r) => [r.id, r.status]),
  );

  const views: RequisitionView[] = [];
  for (const row of rows) {
    const grade = gradeById.get(row.gradeId);
    const scopeRow = row as unknown as Record<string, unknown>;
    const mayCreate = await s.allows(
      requisitionsResource,
      p['recruitment.requisition.create'],
      scopeRow,
    );
    const mayManage = await s.allows(
      requisitionsManageResource,
      p['recruitment.requisition.manage'],
      scopeRow,
    );
    const opening = openingOf.get(row.id);
    const mayOpen = await s.allows(requisitionsResource, p['recruitment.opening.manage'], scopeRow);
    const hasSeat = row.positionId !== null;
    views.push({
      id: row.id,
      number: row.number,
      state: row.state,
      reason: row.reason,
      positionId: row.positionId,
      positionCode: row.positionId ? (codes.get(row.positionId) ?? null) : null,
      title: row.title,
      designationId: row.designationId,
      departmentId: row.departmentId,
      gradeId: row.gradeId,
      gradeCode: grade?.code ?? '',
      gradeRank: grade?.rank ?? 99,
      legalEntityId: row.legalEntityId,
      locationId: row.locationId,
      costCentreId: row.costCentreId,
      budgetMinPaise: paiseText(row.budgetMinPaise),
      budgetMaxPaise: paiseText(row.budgetMaxPaise),
      targetJoinDate: row.targetJoinDate,
      justification: row.justification,
      hiringManager: row.hiringManagerUserId
        ? { id: row.hiringManagerUserId, name: names.get(row.hiringManagerUserId) ?? '' }
        : null,
      recruiter: row.recruiterUserId
        ? { id: row.recruiterUserId, name: names.get(row.recruiterUserId) ?? '' }
        : null,
      createdBy: row.createdBy,
      createdByName: row.createdBy ? (names.get(row.createdBy) ?? null) : null,
      replaces: row.replacesPersonId
        ? { personId: row.replacesPersonId, name: replacedNames.get(row.replacesPersonId) ?? null }
        : null,
      replacedLeftOn: row.replacedLeftOn,
      returnedComment: row.returnedComment,
      closeReason: row.closeReason,
      submittedAt: row.submittedAt?.toISOString() ?? null,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      closedAt: row.closedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      approvalRequestId: approvalOf.get(row.id) ?? null,
      awaitingMe: waiting.has(row.id),
      openingId: opening?.id ?? null,
      openingStatus: opening?.status ?? null,
      seatFlag: seatFlagOf(row, row.positionId ? nodes.get(row.positionId) : undefined),
      proposedSeat: row.proposedSeat ? newSeatSchema.parse(row.proposedSeat) : null,
      newSeatStatus: row.positionChangeRequestId
        ? (changeStatus.get(row.positionChangeRequestId) ?? null)
        : null,
      can: {
        edit: mayCreate && row.state === 'draft',
        submit: mayCreate && row.state === 'draft',
        cancel:
          row.state === 'draft'
            ? mayCreate
            : mayManage && row.state !== 'submitted' && !isFinal(row.state),
        hold: mayManage && row.state === 'approved',
        resume: mayManage && row.state === 'on_hold',
        close: mayManage && (row.state === 'approved' || row.state === 'on_hold'),
        fill: mayManage && row.state === 'approved',
        createOpening: mayOpen && row.state === 'approved' && hasSeat && !opening,
      },
    });
  }
  return views;
}

export interface RequisitionFilter {
  states?: RequisitionState[] | undefined;
  departmentId?: string | undefined;
  mine?: boolean | undefined;
  awaitingMe?: boolean | undefined;
}

/** The requisitions the viewer may see (their departments), newest first. */
export async function listRequisitions(
  s: ScopedSession,
  filter: RequisitionFilter = {},
): Promise<RequisitionView[]> {
  const rows = await s.list(requisitionsResource, {
    where: and(
      filter.states?.length ? inArray(requisitions.state, filter.states) : undefined,
      filter.departmentId ? eq(requisitions.departmentId, filter.departmentId) : undefined,
      filter.mine && s.actor.userId
        ? sql`(${requisitions.createdBy} = ${s.actor.userId} or ${requisitions.hiringManagerUserId} = ${s.actor.userId})`
        : undefined,
    ),
    orderBy: [desc(requisitions.createdAt)],
    limit: 500,
  });
  const views = await toViews(s, rows);
  return filter.awaitingMe ? views.filter((v) => v.awaitingMe) : views;
}

/** One requisition, with what its screen needs. A proposed seat is linked once it exists. */
export async function getRequisition(
  s: ScopedSession,
  requisitionId: string,
): Promise<RequisitionView> {
  let row = await s.get(requisitionsResource, requisitionId);
  if (!row.positionId && row.positionChangeRequestId) row = await syncProposedSeat(s, row);
  const [view] = await toViews(s, [row]);
  return view!;
}

/** Seats a requisition could be raised for: vacant now or leaving, with no open requisition. */
export async function hireableSeats(s: ScopedSession) {
  const today = await sessionToday(s);
  const nodes = await loadNodes(s.tx, s.actor.orgId, today);
  const open = new Set(
    (
      await s.tx
        .select({ positionId: requisitions.positionId })
        .from(requisitions)
        .where(
          and(
            eq(requisitions.orgId, s.actor.orgId),
            inArray(requisitions.state, [...OPEN_STATES]),
            isNotNull(requisitions.positionId),
          ),
        )
    ).map((r) => r.positionId),
  );
  const out: {
    positionId: string;
    code: string;
    title: string;
    departmentId: string;
    gradeId: string;
  }[] = [];
  for (const node of nodes) {
    if (node.status !== 'active' || !node.vacant || open.has(node.positionId)) continue;
    const allowed = await s.allows(requisitionsResource, p['recruitment.requisition.create'], {
      orgId: s.actor.orgId,
      departmentId: node.departmentId,
      legalEntityId: node.legalEntityId,
    });
    if (!allowed) continue;
    out.push({
      positionId: node.positionId,
      code: node.code,
      title: node.title,
      departmentId: node.departmentId,
      gradeId: node.gradeId,
    });
  }
  return out;
}

/** Active staff logins, for choosing the hiring manager and the recruiter. */
export async function listStaffChoices(s: ScopedSession): Promise<{ id: string; name: string }[]> {
  await s.where(requisitionsResource, p['recruitment.requisition.create']);
  return s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      and(eq(users.orgId, s.actor.orgId), eq(users.userType, 'staff'), eq(users.status, 'active')),
    )
    .orderBy(asc(users.name))
    .limit(500);
}

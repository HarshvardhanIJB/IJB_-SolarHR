import { z } from 'zod';
import { and, asc, desc, eq, gte, inArray, isNull, lte, or } from '@solarhr/db/orm';
import {
  approvalRequests,
  costCentres,
  departments,
  designations,
  employments,
  grades,
  legalEntities,
  locations,
  positionChangeRequests,
  positions,
  positionVersions,
  type Executor,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  assertEntityOpenOn,
  assertLocationOpenOn,
  defineApprovalEntity,
  NotFoundError,
  nextNumber,
  submitForApproval,
  ValidationError,
  type ApprovalRequestRow,
  type ScopedSession,
} from '@solarhr/core';
import { orgPermissions as p } from './permissions';
import { changeRequestsResource, positionsResource } from './resources';
import {
  departmentHeadNode,
  directReportsOf,
  indexNodes,
  loadNodes,
  wouldCreateLoop,
  type PositionNode,
} from './structure';
import { assertDate, dayBefore, orgToday } from './util';

/*
 * Structure changes (ORG-02). Creating, changing, freezing, closing or moving a seat, or changing
 * its reporting line, is a request: it is recorded, goes through the approval engine (the person
 * who proposes cannot approve) and only an approval writes the new position version.
 */

export const ENTITY_TYPE = 'org.position_change';

const id = z.uuid();
const optionalId = z.uuid().nullable().optional();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const positionValuesSchema = z.object({
  title: z.string().trim().min(1).max(160),
  designationId: optionalId,
  departmentId: id,
  gradeId: id,
  legalEntityId: optionalId,
  locationId: optionalId,
  costCentreId: optionalId,
  reportsToPositionId: optionalId,
  isDepartmentHead: z.boolean().optional(),
});
export type PositionValues = z.infer<typeof positionValuesSchema>;

export const changeInputSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('create'),
    effectiveFrom: date,
    reason: z.string().trim().max(500).optional(),
    values: positionValuesSchema,
  }),
  z.object({
    kind: z.enum(['update', 'move', 'reporting_line']),
    positionId: id,
    effectiveFrom: date,
    reason: z.string().trim().max(500).optional(),
    values: positionValuesSchema.partial(),
  }),
  z.object({
    kind: z.enum(['freeze', 'unfreeze', 'close']),
    positionId: id,
    effectiveFrom: date,
    reason: z.string().trim().max(500).optional(),
  }),
]);
export type ChangeInput = z.infer<typeof changeInputSchema>;

type VersionValues = {
  status: PositionNode['status'];
  title: string;
  designationId: string | null;
  departmentId: string;
  gradeId: string;
  legalEntityId: string | null;
  locationId: string | null;
  costCentreId: string | null;
  reportsToPositionId: string | null;
  reportsToInferred: boolean;
  isDepartmentHead: boolean;
};

const nullable = (value: string | null | undefined): string | null => value ?? null;

function fromNode(node: PositionNode): VersionValues {
  return {
    status: node.status,
    title: node.title,
    designationId: node.designationId,
    departmentId: node.departmentId,
    gradeId: node.gradeId,
    legalEntityId: node.legalEntityId,
    locationId: node.locationId,
    costCentreId: node.costCentreId,
    reportsToPositionId: node.reportsToPositionId,
    reportsToInferred: node.reportsToInferred,
    isDepartmentHead: node.isDepartmentHead,
  };
}

/** Resulting version values of a change, before validation. */
function resultOf(input: ChangeInput, current: PositionNode | null): VersionValues {
  if (input.kind === 'create') {
    const v = input.values;
    return {
      status: 'active',
      title: v.title,
      designationId: nullable(v.designationId),
      departmentId: v.departmentId,
      gradeId: v.gradeId,
      legalEntityId: nullable(v.legalEntityId),
      locationId: nullable(v.locationId),
      costCentreId: nullable(v.costCentreId),
      reportsToPositionId: nullable(v.reportsToPositionId),
      reportsToInferred: false,
      isDepartmentHead: v.isDepartmentHead ?? false,
    };
  }
  const base = fromNode(current!);
  switch (input.kind) {
    case 'freeze':
      return { ...base, status: 'frozen' };
    case 'unfreeze':
      return { ...base, status: 'active' };
    case 'close':
      return { ...base, status: 'closed', isDepartmentHead: false };
    default: {
      const v = input.values;
      const next: VersionValues = { ...base };
      if (v.title !== undefined) next.title = v.title;
      if (v.designationId !== undefined) next.designationId = nullable(v.designationId);
      if (v.departmentId !== undefined) next.departmentId = v.departmentId;
      if (v.gradeId !== undefined) next.gradeId = v.gradeId;
      if (v.legalEntityId !== undefined) next.legalEntityId = nullable(v.legalEntityId);
      if (v.locationId !== undefined) next.locationId = nullable(v.locationId);
      if (v.costCentreId !== undefined) next.costCentreId = nullable(v.costCentreId);
      if (v.reportsToPositionId !== undefined) {
        next.reportsToPositionId = nullable(v.reportsToPositionId);
        next.reportsToInferred = false;
      }
      if (v.isDepartmentHead !== undefined) next.isDepartmentHead = v.isDepartmentHead;
      if (
        input.kind === 'move' &&
        v.departmentId !== undefined &&
        v.departmentId !== base.departmentId &&
        v.isDepartmentHead === undefined
      ) {
        next.isDepartmentHead = false;
      }
      return next;
    }
  }
}

async function assertReferences(ex: Executor, orgId: string, values: VersionValues) {
  const check = async (
    table:
      | typeof grades
      | typeof departments
      | typeof designations
      | typeof legalEntities
      | typeof locations
      | typeof costCentres,
    value: string | null,
  ) => {
    if (!value) return;
    const [row] = await ex
      .select({ id: table.id })
      .from(table as typeof grades)
      .where(and(eq(table.orgId, orgId), eq(table.id, value)));
    if (!row) throw new ValidationError('errors.org.unknownReference');
  };
  await check(grades, values.gradeId);
  await check(departments, values.departmentId);
  await check(designations, values.designationId);
  await check(legalEntities, values.legalEntityId);
  await check(locations, values.locationId);
  await check(costCentres, values.costCentreId);
}

/** Checks a resulting version against the structure on `effectiveFrom`. */
async function validateResult(
  ex: Executor,
  orgId: string,
  input: ChangeInput,
  result: VersionValues,
  current: PositionNode | null,
  nodes: PositionNode[],
) {
  await assertReferences(ex, orgId, result);
  const index = indexNodes(nodes);
  const positionId = current?.positionId ?? null;
  if (result.reportsToPositionId) {
    const manager = index.get(result.reportsToPositionId);
    if (!manager || manager.status === 'closed')
      throw new ValidationError('errors.org.badReportsTo');
    if (
      positionId &&
      (result.reportsToPositionId === positionId ||
        wouldCreateLoop(index, positionId, result.reportsToPositionId))
    ) {
      throw new ValidationError('errors.org.reportsToLoop');
    }
  }
  if (input.kind === 'freeze' && current?.status !== 'active')
    throw new ValidationError('errors.org.cannotFreeze');
  if (input.kind === 'unfreeze' && current?.status !== 'frozen')
    throw new ValidationError('errors.org.cannotUnfreeze');
  if (input.kind === 'close') {
    if (!current || current.status === 'closed')
      throw new ValidationError('errors.org.alreadyClosed');
    if (current.holder) throw new ValidationError('errors.org.closeHeld');
    if (directReportsOf(nodes, current.positionId).some((node) => node.status !== 'closed')) {
      throw new ValidationError('errors.org.closeHasReports');
    }
  }
  if (result.isDepartmentHead && result.status !== 'closed') {
    const head = departmentHeadNode(nodes, result.departmentId);
    if (head && head.positionId !== positionId) throw new ValidationError('errors.org.headExists');
  }
  if (current?.status === 'closed' && input.kind !== 'create')
    throw new ValidationError('errors.org.positionClosed');
}

function labelOf(input: ChangeInput, current: PositionNode | null): string {
  if (input.kind === 'create') return input.values.title;
  const base = current?.title ?? '';
  if (input.kind === 'update' || input.kind === 'move' || input.kind === 'reporting_line') {
    return input.values.title ?? base;
  }
  return base;
}

/** The record of one proposed change, with the scope columns of its result. */
async function insertRequest(
  s: ScopedSession,
  input: ChangeInput,
  current: PositionNode | null,
  result: VersionValues,
  makerId: string | null,
) {
  const payload: Record<string, unknown> =
    input.kind === 'create' ||
    input.kind === 'update' ||
    input.kind === 'move' ||
    input.kind === 'reporting_line'
      ? { values: input.values }
      : {};
  const [request] = await s.tx
    .insert(positionChangeRequests)
    .values({
      orgId: s.actor.orgId,
      kind: input.kind,
      status: 'pending',
      positionId: current?.positionId ?? null,
      payload,
      effectiveFrom: input.effectiveFrom,
      reason: input.reason ?? null,
      label: labelOf(input, current),
      departmentId: result.departmentId,
      legalEntityId: result.legalEntityId,
      createdBy: makerId,
      updatedBy: makerId,
    })
    .returning();
  return request!;
}

const VERB: Record<ChangeInput['kind'], string> = {
  create: 'New position',
  update: 'Change position',
  move: 'Move position',
  reporting_line: 'Change reporting line',
  freeze: 'Freeze position',
  unfreeze: 'Unfreeze position',
  close: 'Close position',
};

/**
 * Records a proposed structure change and sends it for approval. The proposer must hold
 * `org.position.manage` for the seat's department/entity, before and after the change.
 */
export async function proposeChange(s: ScopedSession, rawInput: ChangeInput) {
  const input = changeInputSchema.parse(rawInput);
  assertDate(input.effectiveFrom);
  const orgId = s.actor.orgId;
  const manageScope = await s.where(positionsResource, p['org.position.manage']);
  const asOf = await orgToday(s.tx, orgId);
  const probeDate = input.effectiveFrom > asOf ? input.effectiveFrom : asOf;
  const nodes = await loadNodes(s.tx, orgId, probeDate);
  let current: PositionNode | null = null;
  if (input.kind !== 'create') {
    const [visible] = await loadNodes(
      s.tx,
      orgId,
      probeDate,
      and(manageScope, eq(positions.id, input.positionId)),
    );
    if (!visible) throw new NotFoundError();
    current = visible;
    const [latest] = await s.tx
      .select({ effectiveFrom: positionVersions.effectiveFrom })
      .from(positionVersions)
      .where(
        and(eq(positionVersions.orgId, orgId), eq(positionVersions.positionId, input.positionId)),
      )
      .orderBy(desc(positionVersions.effectiveFrom))
      .limit(1);
    if (latest && input.effectiveFrom < latest.effectiveFrom) {
      throw new ValidationError('errors.org.laterChangeScheduled');
    }
    const [pending] = await s.tx
      .select({ id: positionChangeRequests.id })
      .from(positionChangeRequests)
      .where(
        and(
          eq(positionChangeRequests.orgId, orgId),
          eq(positionChangeRequests.positionId, input.positionId),
          inArray(positionChangeRequests.status, ['pending', 'sent_back']),
        ),
      );
    if (pending) throw new ConflictError('errors.org.changePending');
  }
  const result = resultOf(input, current);
  const target = { orgId, departmentId: result.departmentId, legalEntityId: result.legalEntityId };
  if (!(await s.allows(positionsResource, p['org.position.manage'], target)))
    throw new AccessDeniedError();
  await assertPlaceOpen(s.tx, orgId, input.effectiveFrom, result, current);
  await validateResult(s.tx, orgId, input, result, current, nodes);

  const request = await insertRequest(s, input, current, result, s.actor.userId);
  const label = request.label;
  await s.audit({
    action: 'org.position.change.propose',
    entityType: 'org.position_change',
    entityId: request.id,
    after: {
      kind: input.kind,
      positionId: current?.positionId ?? null,
      effectiveFrom: input.effectiveFrom,
      label,
    },
  });
  const approval = await submitForApproval(s, {
    entityType: ENTITY_TYPE,
    entityId: request.id,
    makerId: s.actor.userId!,
    title: `${VERB[input.kind]}: ${label}`.slice(0, 200),
    facts: {
      kind: input.kind,
      departmentId: result.departmentId,
      ...(result.legalEntityId ? { legalEntityId: result.legalEntityId } : {}),
      // A change to a filled seat is about its holder: they never approve it.
      ...(current?.holder ? { subjectId: current.holder.personId } : {}),
    },
  });
  return { request: request!, approvalRequestId: approval.id };
}

export interface ChangeRequestView {
  id: string;
  kind: (typeof positionChangeRequests.$inferSelect)['kind'];
  status: (typeof positionChangeRequests.$inferSelect)['status'];
  positionId: string | null;
  label: string;
  effectiveFrom: string;
  reason: string | null;
  departmentId: string | null;
  createdAt: string;
  createdBy: string | null;
  approvalRequestId: string | null;
}

/** Adds each request's approval request id (the latest one) and renders dates as text. */
export async function withApprovalIds(
  s: ScopedSession,
  rows: (typeof positionChangeRequests.$inferSelect)[],
): Promise<ChangeRequestView[]> {
  if (rows.length === 0) return [];
  const approvals = await s.tx
    .select({
      id: approvalRequests.id,
      entityId: approvalRequests.entityId,
      createdAt: approvalRequests.createdAt,
    })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, ENTITY_TYPE),
        inArray(
          approvalRequests.entityId,
          rows.map((row) => row.id),
        ),
      ),
    )
    .orderBy(asc(approvalRequests.createdAt));
  const latest = new Map(approvals.map((a) => [a.entityId, a.id]));
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    status: row.status,
    positionId: row.positionId,
    label: row.label,
    effectiveFrom: row.effectiveFrom,
    reason: row.reason,
    departmentId: row.departmentId,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
    approvalRequestId: latest.get(row.id) ?? null,
  }));
}

/** Change requests the viewer may see (scoped), newest first, with their approval request id. */
export async function listChangeRequests(s: ScopedSession, options: { status?: string[] } = {}) {
  const scope = await s.where(changeRequestsResource, p['org.position.read']);
  const rows = await s.tx
    .select()
    .from(positionChangeRequests)
    .where(
      and(
        scope,
        options.status?.length
          ? inArray(positionChangeRequests.status, options.status as 'pending'[])
          : undefined,
      ),
    )
    .orderBy(desc(positionChangeRequests.createdAt));
  return withApprovalIds(s, rows);
}

// ── applying an approved change ──────────────────────────────────────────────────────────────────

/**
 * Writes a new version of a seat from `effectiveFrom`: the version in force is closed the day
 * before, or corrected in place when it started the same day. Later scheduled versions block it.
 */
/**
 * A seat may take a new legal entity or location only while it is open on the date the change takes
 * effect. A seat that already has one keeps it (a closed place does not block a rename).
 */
async function assertPlaceOpen(
  ex: Executor,
  orgId: string,
  date: string,
  result: { legalEntityId: string | null; locationId: string | null },
  before: { legalEntityId: string | null; locationId: string | null } | null,
) {
  if (result.legalEntityId && result.legalEntityId !== before?.legalEntityId)
    await assertEntityOpenOn(ex, orgId, result.legalEntityId, date, 'errors.org.entityClosed');
  if (result.locationId && result.locationId !== before?.locationId)
    await assertLocationOpenOn(ex, orgId, result.locationId, date, 'errors.org.locationClosed');
}

export async function writeVersion(
  ex: Executor,
  input: {
    orgId: string;
    positionId: string;
    effectiveFrom: string;
    values: VersionValues;
    by: string | null;
    changeRequestId?: string | null;
    reason?: string | null;
  },
): Promise<{ before: VersionValues | null; versionId: string }> {
  const rows = await ex
    .select()
    .from(positionVersions)
    .where(
      and(
        eq(positionVersions.orgId, input.orgId),
        eq(positionVersions.positionId, input.positionId),
      ),
    )
    .orderBy(desc(positionVersions.effectiveFrom))
    .for('update');
  const latest = rows[0];
  await assertPlaceOpen(ex, input.orgId, input.effectiveFrom, input.values, latest ?? null);
  const bookkeeping = {
    changeRequestId: input.changeRequestId ?? null,
    changeReason: input.reason ?? null,
    updatedBy: input.by,
  };
  if (!latest) {
    const [created] = await ex
      .insert(positionVersions)
      .values({
        orgId: input.orgId,
        positionId: input.positionId,
        effectiveFrom: input.effectiveFrom,
        ...input.values,
        ...bookkeeping,
        createdBy: input.by,
      })
      .returning({ id: positionVersions.id });
    return { before: null, versionId: created!.id };
  }
  if (input.effectiveFrom < latest.effectiveFrom)
    throw new ValidationError('errors.org.laterChangeScheduled');
  const before: VersionValues = {
    status: latest.status,
    title: latest.title,
    designationId: latest.designationId,
    departmentId: latest.departmentId,
    gradeId: latest.gradeId,
    legalEntityId: latest.legalEntityId,
    locationId: latest.locationId,
    costCentreId: latest.costCentreId,
    reportsToPositionId: latest.reportsToPositionId,
    reportsToInferred: latest.reportsToInferred,
    isDepartmentHead: latest.isDepartmentHead,
  };
  if (input.effectiveFrom === latest.effectiveFrom) {
    await ex
      .update(positionVersions)
      .set({ ...input.values, ...bookkeeping })
      .where(eq(positionVersions.id, latest.id));
    return { before, versionId: latest.id };
  }
  await ex
    .update(positionVersions)
    .set({ effectiveTo: dayBefore(input.effectiveFrom), updatedBy: input.by })
    .where(eq(positionVersions.id, latest.id));
  const [created] = await ex
    .insert(positionVersions)
    .values({
      orgId: input.orgId,
      positionId: input.positionId,
      effectiveFrom: input.effectiveFrom,
      ...input.values,
      ...bookkeeping,
      createdBy: input.by,
    })
    .returning({ id: positionVersions.id });
  return { before, versionId: created!.id };
}

/** Next position code (`POS-0001`), creating the numbering format on first use. */
export async function nextPositionCode(
  ex: Executor,
  orgId: string,
  onDate: string,
): Promise<string> {
  const { sequenceFormats } = await import('@solarhr/db');
  await ex
    .insert(sequenceFormats)
    .values({
      orgId,
      legalEntityId: null,
      kind: 'position',
      template: 'POS-{SEQ:4}',
      reset: 'never',
      yearStartMonth: 4,
    })
    .onConflictDoNothing();
  return (await nextNumber(ex, { orgId, kind: 'position', legalEntityId: null, onDate })).formatted;
}

/**
 * Applies an approved request in the approval's transaction. The structure is checked again: if
 * it changed since the proposal (a loop, a held seat) the approval fails and nothing is written.
 */
export async function applyChangeRequest(
  trusted: ScopedSession,
  requestId: string,
  approvedBy: string | null,
) {
  const orgId = trusted.actor.orgId;
  const [request] = await trusted.tx
    .select()
    .from(positionChangeRequests)
    .where(and(eq(positionChangeRequests.orgId, orgId), eq(positionChangeRequests.id, requestId)))
    .for('update');
  if (!request) throw new NotFoundError();
  if (request.status !== 'pending') throw new ConflictError('errors.org.changeNotPending');
  const input = changeInputSchema.parse(
    request.kind === 'create' ||
      request.kind === 'update' ||
      request.kind === 'move' ||
      request.kind === 'reporting_line'
      ? {
          kind: request.kind,
          positionId: request.positionId ?? undefined,
          effectiveFrom: request.effectiveFrom,
          values: (request.payload as { values: unknown }).values,
        }
      : {
          kind: request.kind,
          positionId: request.positionId,
          effectiveFrom: request.effectiveFrom,
        },
  );
  const asOf = await orgToday(trusted.tx, orgId);
  const probeDate = request.effectiveFrom > asOf ? request.effectiveFrom : asOf;
  const nodes = await loadNodes(trusted.tx, orgId, probeDate);
  const current =
    input.kind === 'create'
      ? null
      : (nodes.find((node) => node.positionId === request.positionId) ?? null);
  if (input.kind !== 'create' && !current) throw new NotFoundError();
  const result = resultOf(input, current);
  await validateResult(trusted.tx, orgId, input, result, current, nodes);

  let positionId = request.positionId;
  if (input.kind === 'create') {
    const [row] = await trusted.tx
      .insert(positions)
      .values({
        orgId,
        code: await nextPositionCode(trusted.tx, orgId, probeDate),
        createdBy: request.createdBy,
        updatedBy: request.createdBy,
      })
      .returning({ id: positions.id });
    positionId = row!.id;
  }
  const written = await writeVersion(trusted.tx, {
    orgId,
    positionId: positionId!,
    effectiveFrom: request.effectiveFrom,
    values: result,
    by: request.createdBy,
    changeRequestId: request.id,
    reason: request.reason,
  });
  await trusted.tx
    .update(positionChangeRequests)
    .set({ status: 'approved', positionId, decidedAt: new Date() })
    .where(eq(positionChangeRequests.id, request.id));
  await trusted.audit({
    action: 'org.position.change.apply',
    entityType: 'org.position',
    entityId: positionId!,
    before: written.before,
    after: result,
    metadata: {
      changeRequestId: request.id,
      kind: request.kind,
      effectiveFrom: request.effectiveFrom,
      proposedBy: request.createdBy,
      approvedBy,
    },
  });
  return { positionId: positionId!, versionId: written.versionId };
}

/**
 * Records a change that another approval has already decided (an employee movement, WP-55) and
 * applies it through the same path as a position change: the request is kept as approved, the
 * checks and the version are `applyChangeRequest`'s. The session needs no permission of its own,
 * so the caller must have checked who may propose and approve.
 */
export async function applyDecidedChange(
  trusted: ScopedSession,
  rawInput: Extract<ChangeInput, { kind: 'update' | 'move' | 'reporting_line' }>,
  decided: { proposedBy: string | null; approvedBy: string | null },
): Promise<{ changeRequestId: string }> {
  const input = changeInputSchema.parse(rawInput) as typeof rawInput;
  assertDate(input.effectiveFrom);
  const orgId = trusted.actor.orgId;
  const asOf = await orgToday(trusted.tx, orgId);
  const probeDate = input.effectiveFrom > asOf ? input.effectiveFrom : asOf;
  const [current] = await loadNodes(
    trusted.tx,
    orgId,
    probeDate,
    eq(positions.id, input.positionId),
  );
  if (!current) throw new NotFoundError();
  const result = resultOf(input, current);
  const request = await insertRequest(trusted, input, current, result, decided.proposedBy);
  await applyChangeRequest(trusted, request.id, decided.approvedBy);
  return { changeRequestId: request.id };
}

async function setRequestStatus(
  trusted: ScopedSession,
  requestId: string,
  status: 'rejected' | 'sent_back' | 'withdrawn',
) {
  await trusted.tx
    .update(positionChangeRequests)
    .set({ status, decidedAt: status === 'sent_back' ? null : new Date() })
    .where(
      and(
        eq(positionChangeRequests.orgId, trusted.actor.orgId),
        eq(positionChangeRequests.id, requestId),
      ),
    );
}

/**
 * Whoever holds the changed seat today (person ids): the holder may change between proposal and
 * decision, and the one in the seat at decision time must not approve a change to it.
 */
async function currentHolders(s: ScopedSession, request: ApprovalRequestRow): Promise<string[]> {
  const orgId = s.actor.orgId;
  const [change] = await s.tx
    .select({ positionId: positionChangeRequests.positionId })
    .from(positionChangeRequests)
    .where(
      and(eq(positionChangeRequests.orgId, orgId), eq(positionChangeRequests.id, request.entityId)),
    );
  if (!change?.positionId) return [];
  const today = await orgToday(s.tx, orgId);
  const rows = await s.tx
    .select({ personId: employments.personId })
    .from(employments)
    .where(
      and(
        eq(employments.orgId, orgId),
        eq(employments.positionId, change.positionId),
        lte(employments.startDate, today),
        or(isNull(employments.endDate), gte(employments.endDate, today)),
      ),
    );
  return rows.map((row) => row.personId);
}

let registered = false;
/** Registers the approval entity for position changes (idempotent). */
export function registerChangeApproval(): void {
  if (registered) return;
  registered = true;
  defineApprovalEntity({
    entityType: ENTITY_TYPE,
    subject: 'optional',
    currentSubjects: currentHolders,
    readPermission: p['org.position.read'],
    onApproved: ({ trusted, request, session }) =>
      applyChangeRequest(trusted, request.entityId, session.actor.userId).then(() => undefined),
    onRejected: ({ trusted, request }) => setRequestStatus(trusted, request.entityId, 'rejected'),
    onSentBack: ({ trusted, request }) => setRequestStatus(trusted, request.entityId, 'sent_back'),
    onWithdrawn: ({ trusted, request }) => setRequestStatus(trusted, request.entityId, 'withdrawn'),
  });
}

/** Marks an inferred reporting line as confirmed (no structural change, so no approval). */
export async function confirmReportingLine(s: ScopedSession, positionId: string) {
  const orgId = s.actor.orgId;
  const scope = await s.where(positionsResource, p['org.position.manage']);
  const asOf = await orgToday(s.tx, orgId);
  const [node] = await loadNodes(s.tx, orgId, asOf, and(scope, eq(positions.id, positionId)));
  if (!node) throw new NotFoundError();
  if (!node.reportsToInferred) return node;
  await s.tx
    .update(positionVersions)
    .set({ reportsToInferred: false, updatedBy: s.actor.userId })
    .where(eq(positionVersions.id, node.versionId));
  await s.audit({
    action: 'org.position.reporting_line.confirm',
    entityType: 'org.position',
    entityId: positionId,
    before: { reportsToInferred: true },
    after: { reportsToInferred: false },
    metadata: { reportsToPositionId: node.reportsToPositionId },
  });
  return { ...node, reportsToInferred: false };
}

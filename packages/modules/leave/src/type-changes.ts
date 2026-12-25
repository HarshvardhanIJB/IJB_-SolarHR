import { and, asc, desc, eq, inArray } from '@solarhr/db/orm';
import { approvalRequests, leaveTypeChanges, leaveTypes } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  defineApprovalEntity,
  hasPermission,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { now as clockNow } from './clock';
import { AUDIT, TYPE_CHANGE_ENTITY } from './constants';
import {
  checkTypeInput,
  needsSecondPerson,
  saveLeaveType,
  type SaveLeaveTypeInput,
} from './leave-types';
import { leavePermissions as p } from './permissions';
import { trustedSession } from './person';
import { reopen } from './reopen';
import { typeChangesResource } from './resources';

/*
 * A change to the rules of a type that move balances or money (accrual method, pause, year end and
 * its cap, encashment and its pay component, compensatory bands, rotation) is asked for by one person
 * and applied only when another approves, as a rule pack version is.
 */

/** Files the change for approval. Needs `leave.type.manage`. */
export async function submitLeaveType(
  s: ScopedSession,
  input: SaveLeaveTypeInput,
  options: { now?: Date } = {},
): Promise<{ id: string }> {
  if (!hasPermission(s.actor, p['leave.type.manage'])) throw new AccessDeniedError();
  checkTypeInput(input);
  const code = input.code.trim().toUpperCase();
  const t = trustedSession(s);
  const [type] = await t.tx
    .select({ id: leaveTypes.id })
    .from(leaveTypes)
    .where(and(eq(leaveTypes.orgId, s.actor.orgId), eq(leaveTypes.code, code)));
  if (!input.id && type) throw new ConflictError('errors.leave.typeCodeTaken');
  const [open] = await t.tx
    .select({ id: leaveTypeChanges.id })
    .from(leaveTypeChanges)
    .where(
      and(
        eq(leaveTypeChanges.orgId, s.actor.orgId),
        eq(leaveTypeChanges.typeCode, code),
        // A sent-back change is still open: its maker may resubmit it.
        inArray(leaveTypeChanges.status, ['pending', 'sent_back']),
      ),
    );
  if (open) throw new ConflictError('errors.leave.changeWaiting');
  const row = await s.create(typeChangesResource, {
    leaveTypeId: input.id ?? null,
    typeCode: code,
    change: input as unknown as Record<string, unknown>,
    status: 'pending',
  });
  await submitForApproval(
    s,
    {
      entityType: TYPE_CHANGE_ENTITY,
      entityId: row.id,
      makerId: s.actor.userId!,
      title: `Leave type rules, ${code}`,
      facts: {},
    },
    { now: options.now ?? clockNow() },
  );
  return { id: row.id };
}

/** Saves at once when nothing moves balances or money, else files it for a second person. */
export async function saveOrSubmitLeaveType(
  s: ScopedSession,
  input: SaveLeaveTypeInput,
  options: { now?: Date } = {},
): Promise<{ pending: boolean }> {
  if (await needsSecondPerson(s, input)) {
    await submitLeaveType(s, input, options);
    return { pending: true };
  }
  await saveLeaveType(s, input);
  return { pending: false };
}

export interface TypeChangeView {
  id: string;
  typeCode: string;
  typeName: string;
  effectiveFrom: string;
  approvalRequestId: string | null;
}

/** Changes waiting for a second person. Needs `leave.type.read`. */
export async function listTypeChanges(s: ScopedSession): Promise<TypeChangeView[]> {
  const rows = await s.list(typeChangesResource, {
    where: inArray(leaveTypeChanges.status, ['pending', 'sent_back']),
    orderBy: [desc(leaveTypeChanges.createdAt)],
    limit: 50,
  });
  if (rows.length === 0) return [];
  const t = trustedSession(s);
  const approvals = await t.tx
    .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, TYPE_CHANGE_ENTITY),
        inArray(
          approvalRequests.entityId,
          rows.map((r) => r.id),
        ),
      ),
    )
    .orderBy(asc(approvalRequests.createdAt));
  const approvalOf = new Map(approvals.map((a) => [a.entityId, a.id]));
  return rows.map((r) => {
    const change = r.change as unknown as SaveLeaveTypeInput;
    return {
      id: r.id,
      typeCode: r.typeCode,
      typeName: change.name,
      effectiveFrom: change.effectiveFrom,
      approvalRequestId: approvalOf.get(r.id) ?? null,
    };
  });
}

/** Declares the rules-change approval once, at import. */
export function registerTypeChangeApproval(): void {
  const current = async (t: ScopedSession, id: string) => {
    const [row] = await t.tx
      .select()
      .from(leaveTypeChanges)
      .where(eq(leaveTypeChanges.id, id))
      .for('update');
    if (!row) throw new ValidationError('errors.leave.notFound');
    return reopen(row, () => t.update(typeChangesResource, id, { status: 'pending' }));
  };
  const close = async (
    t: ScopedSession,
    id: string,
    status: 'rejected' | 'sent_back' | 'withdrawn',
  ) => {
    if (status !== 'withdrawn') await current(t, id);
    await t.update(typeChangesResource, id, { status, decidedAt: new Date() });
  };
  defineApprovalEntity({
    entityType: TYPE_CHANGE_ENTITY,
    subject: 'none',
    noSubjectReason: 'A leave type applies to everyone who may take it, not to one person.',
    readPermission: p['leave.type.read'],
    onApproved: async ({ trusted, request }) => {
      const row = await current(trusted, request.entityId);
      await saveLeaveType(trusted, row.change as unknown as SaveLeaveTypeInput);
      await trusted.update(typeChangesResource, row.id, {
        status: 'approved',
        decidedAt: new Date(),
      });
      await trusted.audit({
        action: 'leave.type.change_approve',
        entityType: AUDIT.type,
        entityId: row.id,
        after: { code: row.typeCode },
      });
    },
    onRejected: async ({ trusted, request }) => close(trusted, request.entityId, 'rejected'),
    onSentBack: async ({ trusted, request }) => close(trusted, request.entityId, 'sent_back'),
    onWithdrawn: async ({ trusted, request }) => close(trusted, request.entityId, 'withdrawn'),
  });
}

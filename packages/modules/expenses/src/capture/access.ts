import { and, eq, inArray, ne } from '@solarhr/db/orm';
import { approvalAssignments, approvalRequests } from '@solarhr/db';
import {
  activeDelegationsTo,
  delegationCovers,
  orgBusinessDate,
  type ScopedSession,
} from '@solarhr/core';
import { now as clockNow } from '../clock';
import { expensePermissions as p } from '../permissions';
import { canSeePerson } from '../person';

/*
 * Who may see where a bill was captured: whoever uploaded it, the claimant, whoever is an approver
 * of that claim (while it is with them and afterwards), and whoever holds
 * `expenses.bill.location.read` over the person. Reading or paying a claim is not enough.
 */

/** Is, or was, an approver of any request about this record, or acts for one with it pending. */
export async function isApproverOf(
  s: ScopedSession,
  entityTypes: readonly string[],
  entityId: string,
): Promise<boolean> {
  const me = s.actor.userId;
  if (!me) return false;
  const rows = await s.tx
    .select({
      approverId: approvalAssignments.approverId,
      actedBy: approvalAssignments.actedBy,
      status: approvalAssignments.status,
      entityType: approvalRequests.entityType,
    })
    .from(approvalAssignments)
    .innerJoin(approvalRequests, eq(approvalRequests.id, approvalAssignments.requestId))
    .where(
      and(
        eq(approvalAssignments.orgId, s.actor.orgId),
        eq(approvalRequests.entityId, entityId),
        inArray(approvalRequests.entityType, [...entityTypes]),
        // Taken off the request: never an approver of it.
        ne(approvalAssignments.status, 'reassigned'),
      ),
    );
  if (rows.some((r) => r.approverId === me || r.actedBy === me)) return true;
  const pending = rows.filter((r) => r.status === 'pending');
  if (pending.length === 0) return false;
  const delegations = await activeDelegationsTo(s, me, await orgBusinessDate(s, clockNow()));
  return pending.some((r) =>
    delegations.some((d) => d.delegatorId === r.approverId && delegationCovers(d, r.entityType)),
  );
}

/** For one capture, given who else the record belongs to and the approval types that decide it. */
export async function maySeeLocation(
  s: ScopedSession,
  input: {
    capturedBy: string;
    personId: string;
    claimantUserId: string | null;
    approvals: { entityTypes: readonly string[]; entityId: string } | null;
  },
): Promise<boolean> {
  const me = s.actor.userId;
  if (!me) return false;
  if (input.capturedBy === me || input.claimantUserId === me) return true;
  if (await canSeePerson(s, input.personId, p['expenses.bill.location.read'])) return true;
  return input.approvals
    ? isApproverOf(s, input.approvals.entityTypes, input.approvals.entityId)
    : false;
}

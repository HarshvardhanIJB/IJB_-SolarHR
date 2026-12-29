import { and, desc, eq, inArray } from '@solarhr/db/orm';
import { removeEmptyOwed } from './empty-owed';
import { approvalRequests, periodClosePeriods, periodCloseRequests } from '@solarhr/db';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  defineApprovalEntity,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { lapseProposals } from '@solarhr/module-attendance';
import { AUDIT, CLOSE_ENTITY, REOPEN_ENTITY } from './constants';
import { lockFor } from './locks';
import { now as clockNow } from './clock';
import { require_, trustedSession } from './context';
import { runChecks } from './checks';
import { forgetLocks } from './lock';
import { periodClosePermissions as p } from './permissions';
import { periodRow, type PeriodRow } from './periods';
import { requestsResource } from './resources';
import { snapshotIsUsed, writeSnapshot } from './snapshot';
import { loadPeriodState, settleStatusOf } from './state';

/*
 * Closing and reopening a period (ATT-09). One person prepares the close from a period whose levels
 * are all confirmed and whose checks are clear; another approves it (the approval engine refuses the
 * maker). On approval the checks run again, the days are frozen (the attendance period-lock seam
 * reads the closed period) and an immutable snapshot version is written. Reopening needs a reason
 * and an approval too, and is refused once payroll has used the snapshot.
 */

export type RequestRow = typeof periodCloseRequests.$inferSelect;
type Opts = { now?: Date };

const REASON_MIN = 5;
const REASON_MAX = 500;

async function assertNoOpenRequest(t: ScopedSession, periodId: string): Promise<void> {
  // Two requests at once for the same period: the second waits, then finds the first and is refused.
  await lockFor(t, `period_close:requests:${periodId}`);
  const open = await t.tx
    .select({ id: periodCloseRequests.id })
    .from(periodCloseRequests)
    .where(
      and(
        eq(periodCloseRequests.orgId, t.actor.orgId),
        eq(periodCloseRequests.periodId, periodId),
        inArray(periodCloseRequests.status, ['pending', 'sent_back']),
      ),
    );
  if (open.length > 0) throw new ConflictError('errors.periodClose.alreadyPrepared');
}

const label = (period: PeriodRow) => `${period.fromDate} to ${period.toDate}`;

/**
 * Prepares the close of a period and sends it for approval. The period must be ready (every level
 * confirmed, nothing stale) with no blocking check left. Needs `period.close.prepare`.
 */
export async function prepareClose(
  s: ScopedSession,
  input: { periodId: string; note?: string | undefined },
  options: Opts = {},
): Promise<RequestRow> {
  require_(s, p['period.close.prepare']);
  const at = options.now ?? clockNow();
  const t = trustedSession(s);
  const period = await periodRow(s, input.periodId);
  if (period.status === 'closed') throw new ConflictError('errors.periodClose.periodClosed');
  const state = await loadPeriodState(t, period, at);
  const status = await settleStatusOf(t, state);
  if (status !== 'ready') throw new ConflictError('errors.periodClose.notReady');
  const checks = await runChecks(t, state);
  if (checks.blocking > 0) throw new ConflictError('errors.periodClose.checksFailed');
  const note = input.note?.trim() || null;
  if (note && note.length > REASON_MAX) throw new ValidationError('errors.periodClose.noteLength');
  await assertNoOpenRequest(t, period.id);
  const row = await s.create(requestsResource, {
    periodId: period.id,
    kind: 'close',
    status: 'pending',
    reason: note,
    checks: {
      people: checks.people,
      today: checks.today,
      information: checks.checks
        .filter((c) => !c.blocking)
        .map((c) => ({ key: c.key, count: c.count })),
    },
    legalEntityId: period.legalEntityId,
  });
  await submitForApproval(
    s,
    {
      entityType: CLOSE_ENTITY,
      entityId: row.id,
      makerId: s.actor.userId!,
      title: `Close attendance, ${label(period)}`,
      facts: { legalEntityId: period.legalEntityId },
    },
    { now: at },
  );
  return row;
}

/**
 * Asks for a closed period to be opened again, with a reason. Refused once a payroll run has used
 * the snapshot: corrections then arrive as reversals and late loss of pay in the open period.
 * Needs `period.close.reopen`.
 */
export async function requestReopen(
  s: ScopedSession,
  input: { periodId: string; reason: string },
  options: Opts = {},
): Promise<RequestRow> {
  require_(s, p['period.close.reopen']);
  const at = options.now ?? clockNow();
  const t = trustedSession(s);
  const reason = input.reason.trim();
  if (reason.length < REASON_MIN || reason.length > REASON_MAX)
    throw new ValidationError('errors.periodClose.reasonLength');
  const period = await periodRow(s, input.periodId);
  if (period.status !== 'closed') throw new ConflictError('errors.periodClose.notClosed');
  if (await snapshotIsUsed(t, period.id, period.currentVersion))
    throw new ConflictError('errors.periodClose.snapshotUsed');
  await assertNoOpenRequest(t, period.id);
  const row = await s.create(requestsResource, {
    periodId: period.id,
    kind: 'reopen',
    status: 'pending',
    reason,
    checks: {},
    legalEntityId: period.legalEntityId,
  });
  await submitForApproval(
    s,
    {
      entityType: REOPEN_ENTITY,
      entityId: row.id,
      makerId: s.actor.userId!,
      title: `Reopen attendance, ${label(period)}`,
      facts: { legalEntityId: period.legalEntityId },
    },
    { now: at },
  );
  return row;
}

export interface RequestView extends RequestRow {
  approvalRequestId: string | null;
}

/** Close and reopen requests of a period, newest first. Needs `period.period.read`. */
export async function listCloseRequests(
  s: ScopedSession,
  input: { periodId: string },
): Promise<RequestView[]> {
  const rows = await s.list(requestsResource, {
    where: eq(periodCloseRequests.periodId, input.periodId),
    orderBy: [desc(periodCloseRequests.createdAt)],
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
        inArray(
          approvalRequests.entityId,
          rows.map((r) => r.id),
        ),
      ),
    );
  const by = new Map(approvals.map((a) => [a.entityId, a.id]));
  return rows.map((r) => ({ ...r, approvalRequestId: by.get(r.id) ?? null }));
}

async function loadRequest(t: ScopedSession, id: string): Promise<RequestRow> {
  const [row] = await t.tx
    .select()
    .from(periodCloseRequests)
    .where(and(eq(periodCloseRequests.orgId, t.actor.orgId), eq(periodCloseRequests.id, id)));
  if (!row) throw new NotFoundError();
  return row;
}

async function setRequest(
  t: ScopedSession,
  id: string,
  status: RequestRow['status'],
  extra: { resultVersion?: number } = {},
): Promise<void> {
  await t.tx
    .update(periodCloseRequests)
    .set({ status, decidedAt: new Date(), updatedAt: new Date(), ...extra })
    .where(eq(periodCloseRequests.id, id));
}

/** Declares the approval entities once, at import. */
export function registerCloseApprovals(): void {
  defineApprovalEntity({
    entityType: CLOSE_ENTITY,
    subject: 'none',
    noSubjectReason:
      'Closing or reopening a period covers every employee of the entity, not one person.',
    readPermission: p['period.period.read'],
    onApproved: async ({ session, trusted, request }) => {
      const row = await loadRequest(trusted, request.entityId);
      const [period] = await trusted.tx
        .select()
        .from(periodClosePeriods)
        .where(eq(periodClosePeriods.id, row.periodId));
      if (!period) throw new NotFoundError();
      if (period.status === 'closed') throw new ConflictError('errors.periodClose.periodClosed');
      // The world may have moved since the close was prepared: check again, and refuse if it did.
      const state = await loadPeriodState(trusted, period, clockNow());
      const status = await settleStatusOf(trusted, state);
      if (status !== 'ready') throw new ConflictError('errors.periodClose.notReady');
      const checks = await runChecks(trusted, state);
      if (checks.blocking > 0) throw new ConflictError('errors.periodClose.checksFailed');
      const { snapshot } = await writeSnapshot(trusted, state, {
        requestId: row.id,
        preparedBy: row.createdBy,
        closedBy: session.actor.userId,
      });
      await trusted.tx
        .update(periodClosePeriods)
        .set({
          status: 'closed',
          currentVersion: snapshot.version,
          closedAt: new Date(),
          closedBy: session.actor.userId,
          updatedAt: new Date(),
        })
        .where(eq(periodClosePeriods.id, period.id));
      await removeEmptyOwed(trusted, period);
      await setRequest(trusted, row.id, 'approved', { resultVersion: snapshot.version });
      await lapseProposals(trusted, {
        personIds: state.people.map((x) => x.personId),
        from: period.fromDate,
        to: period.toDate,
      });
      forgetLocks(trusted);
      await trusted.audit({
        action: 'period_close.period.closed',
        entityType: AUDIT.period,
        entityId: period.id,
        before: { status: period.status },
        after: { status: 'closed', version: snapshot.version },
        metadata: { approvedBy: session.actor.userId },
      });
    },
    onRejected: ({ trusted, request }) => setRequest(trusted, request.entityId, 'rejected'),
    onSentBack: ({ trusted, request }) => setRequest(trusted, request.entityId, 'sent_back'),
    onWithdrawn: ({ trusted, request }) => setRequest(trusted, request.entityId, 'withdrawn'),
  });

  defineApprovalEntity({
    entityType: REOPEN_ENTITY,
    subject: 'none',
    noSubjectReason:
      'Closing or reopening a period covers every employee of the entity, not one person.',
    readPermission: p['period.period.read'],
    onApproved: async ({ session, trusted, request }) => {
      const row = await loadRequest(trusted, request.entityId);
      const [period] = await trusted.tx
        .select()
        .from(periodClosePeriods)
        .where(eq(periodClosePeriods.id, row.periodId));
      if (!period) throw new NotFoundError();
      if (period.status !== 'closed') throw new ConflictError('errors.periodClose.notClosed');
      if (await snapshotIsUsed(trusted, period.id, period.currentVersion))
        throw new ConflictError('errors.periodClose.snapshotUsed');
      await trusted.tx
        .update(periodClosePeriods)
        .set({ status: 'reopened', reopenedAt: new Date(), updatedAt: new Date() })
        .where(eq(periodClosePeriods.id, period.id));
      await setRequest(trusted, row.id, 'approved');
      forgetLocks(trusted);
      await trusted.audit({
        action: 'period_close.period.reopened',
        entityType: AUDIT.period,
        entityId: period.id,
        before: { status: 'closed' },
        after: { status: 'reopened' },
        metadata: { approvedBy: session.actor.userId, reason: row.reason },
      });
    },
    onRejected: ({ trusted, request }) => setRequest(trusted, request.entityId, 'rejected'),
    onSentBack: ({ trusted, request }) => setRequest(trusted, request.entityId, 'sent_back'),
    onWithdrawn: ({ trusted, request }) => setRequest(trusted, request.entityId, 'withdrawn'),
  });
}

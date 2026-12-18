import { and, desc, eq, inArray } from '@solarhr/db/orm';
import { approvalRequests, people, periodCloseAdjustments, periodClosePeriods } from '@solarhr/db';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  defineApprovalEntity,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { loadDirectory } from '@solarhr/module-attendance';
import { lossOfPay } from '@solarhr/module-leave';
import { personCondition } from '@solarhr/module-people';
import { ADJUSTMENT_ENTITY } from './constants';
import { lockFor } from './locks';
import { now as clockNow } from './clock';
import { namesOf, require_, today as orgDate, trustedSession } from './context';
import { closedPeriodsOn } from './lock';
import { periodClosePermissions as p } from './permissions';
import { adjustmentsResource } from './resources';
import { isDate } from './pure';

/*
 * Corrections after close. A closed day cannot change, so what is found later arrives as a dated
 * adjustment in the open period: a reversal of loss of pay (leave's own register, dated the day it
 * is made) or late loss of pay (here: HR raises it for a day in a closed period, another person
 * approves, and it counts from the day it is approved). The payroll run reads both for the open
 * period, and the closed period never changes.
 */

export type AdjustmentRow = typeof periodCloseAdjustments.$inferSelect;
export interface AdjustmentView extends AdjustmentRow {
  personName: string;
  periodFrom: string;
  periodTo: string;
  approvalRequestId: string | null;
}

/** Raises loss of pay for a day in a closed period, for approval. Needs `period.adjustment.request`. */
export async function requestLateLossOfPay(
  s: ScopedSession,
  input: { personId: string; workDate: string; milliDays: number; reason: string },
  options: { now?: Date } = {},
): Promise<AdjustmentRow> {
  require_(s, p['period.adjustment.request']);
  const at = options.now ?? clockNow();
  const t = trustedSession(s);
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 500)
    throw new ValidationError('errors.periodClose.reasonLength');
  if (!isDate(input.workDate)) throw new ValidationError('errors.periodClose.badDate');
  if (![500, 1000].includes(input.milliDays))
    throw new ValidationError('errors.periodClose.badDays');
  const visible = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(
      and(await personCondition(s, p['period.adjustment.request']), eq(people.id, input.personId)),
    );
  if (visible.length === 0) throw new NotFoundError();
  const [closed] = await closedPeriodsOn(t, { personId: input.personId, date: input.workDate });
  if (!closed) throw new ConflictError('errors.periodClose.dayNotClosed');
  const register = await lossOfPay(t, {
    from: input.workDate,
    to: input.workDate,
    personIds: [input.personId],
  });
  const already =
    register.days
      .filter((d) => d.workDate === input.workDate)
      .reduce((n, d) => n + d.milliDays, 0) -
    register.reversals
      .filter((r) => r.originalWorkDate === input.workDate)
      .reduce((n, r) => n + r.milliDays, 0);
  if (already >= 1000) throw new ConflictError('errors.periodClose.alreadyLossOfPay');
  // The same day raised twice at once: the second waits, then finds the first.
  await lockFor(t, `period_close:adjustment:${input.personId}:${input.workDate}`);
  const [open] = await t.tx
    .select({ id: periodCloseAdjustments.id })
    .from(periodCloseAdjustments)
    .where(
      and(
        eq(periodCloseAdjustments.orgId, s.actor.orgId),
        eq(periodCloseAdjustments.personId, input.personId),
        eq(periodCloseAdjustments.workDate, input.workDate),
        inArray(periodCloseAdjustments.status, ['pending', 'approved']),
      ),
    );
  if (open) throw new ConflictError('errors.periodClose.alreadyRaised');
  const seat = (await loadDirectory(t, [input.personId], input.workDate, input.workDate)).seatOf(
    input.personId,
    input.workDate,
  );
  const row = await s.create(adjustmentsResource, {
    personId: input.personId,
    periodId: closed.periodId,
    workDate: input.workDate,
    milliDays: input.milliDays,
    reason,
    status: 'pending',
    legalEntityId: seat?.legalEntityId ?? null,
    departmentId: seat?.departmentId ?? null,
  });
  await submitForApproval(
    s,
    {
      entityType: ADJUSTMENT_ENTITY,
      entityId: row.id,
      makerId: s.actor.userId!,
      title: `Loss of pay for a closed day, ${input.workDate}`,
      facts: {
        subjectId: input.personId,
        ...(seat?.legalEntityId ? { legalEntityId: seat.legalEntityId } : {}),
      },
    },
    { now: at },
  );
  return row;
}

/** Loss of pay raised after close, newest first. Needs `period.adjustment.read`. */
export async function listAdjustments(
  s: ScopedSession,
  filter: { periodId?: string | undefined; personId?: string | undefined } = {},
): Promise<AdjustmentView[]> {
  const rows = await s.list(adjustmentsResource, {
    where: and(
      filter.periodId ? eq(periodCloseAdjustments.periodId, filter.periodId) : undefined,
      filter.personId ? eq(periodCloseAdjustments.personId, filter.personId) : undefined,
    ),
    orderBy: [desc(periodCloseAdjustments.createdAt)],
    limit: 500,
  });
  if (rows.length === 0) return [];
  const t = trustedSession(s);
  const names = await namesOf(
    t,
    rows.map((r) => r.personId),
  );
  const periods = await t.tx
    .select()
    .from(periodClosePeriods)
    .where(
      and(
        eq(periodClosePeriods.orgId, s.actor.orgId),
        inArray(periodClosePeriods.id, [...new Set(rows.map((r) => r.periodId))]),
      ),
    );
  const requests = await t.tx
    .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, ADJUSTMENT_ENTITY),
        inArray(
          approvalRequests.entityId,
          rows.map((r) => r.id),
        ),
      ),
    );
  const periodBy = new Map(periods.map((x) => [x.id, x]));
  const requestOf = new Map(requests.map((r) => [r.entityId, r.id]));
  return rows.map((row) => ({
    ...row,
    personName: names.get(row.personId) ?? '',
    periodFrom: periodBy.get(row.periodId)?.fromDate ?? '',
    periodTo: periodBy.get(row.periodId)?.toDate ?? '',
    approvalRequestId: requestOf.get(row.id) ?? null,
  }));
}

/** Declares the approval entity once, at import. */
export function registerAdjustmentApproval(): void {
  defineApprovalEntity({
    entityType: ADJUSTMENT_ENTITY,
    subject: 'person',
    readPermission: p['period.adjustment.read'],
    onApproved: async ({ trusted, request }) => {
      // The adjustment counts from the day it is approved: the organisation's date, in an open period.
      const day = await orgDate(trusted, clockNow());
      await trusted.update(adjustmentsResource, request.entityId, {
        status: 'approved',
        effectiveOn: day,
        decidedAt: new Date(),
      });
    },
    onRejected: ({ trusted, request }) =>
      trusted
        .update(adjustmentsResource, request.entityId, {
          status: 'rejected',
          decidedAt: new Date(),
        })
        .then(() => undefined),
    onSentBack: ({ trusted, request }) =>
      trusted
        .update(adjustmentsResource, request.entityId, { status: 'sent_back' })
        .then(() => undefined),
    onWithdrawn: ({ trusted, request }) =>
      trusted
        .update(adjustmentsResource, request.entityId, {
          status: 'withdrawn',
          decidedAt: new Date(),
        })
        .then(() => undefined),
  });
}

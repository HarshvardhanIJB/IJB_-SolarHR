import { and, asc, desc, eq, inArray } from '@solarhr/db/orm';
import { approvalRequests, leaveSettings, leaveYearStarts } from '@solarhr/db';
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
import { AUDIT, YEAR_START_ENTITY } from './constants';
import { leavePermissions as p } from './permissions';
import { orgToday, trustedSession } from './person';
import { reopen } from './reopen';
import { yearStartsResource } from './resources';
import { isDate, leaveYearOf, type YearStart } from './pure';

/*
 * The company's leave settings: when HR is told of an absence without leave, and when the leave year
 * starts. The year's first month is dated: it changes only from a day still to come, and a second
 * person approves, so no past year ever moves.
 */

export interface LeaveSettings {
  absenceAlertDays: number | null;
  /** Days a posting may be recorded after it began without a reason; null = none. */
  postingBackdateDays: number | null;
  /** Comp off is due to be credited within this many days of the day worked; null = no due date. */
  compOffCreditDays: number | null;
  /** Approved changes of the leave year's first month, oldest first; none = the calendar year. */
  yearStarts: YearStart[];
}

/** The settings in force; a company that never set any keeps the calendar year and no alerts. */
export async function readLeaveSettings(s: ScopedSession): Promise<LeaveSettings> {
  const [row] = await s.tx
    .select()
    .from(leaveSettings)
    .where(eq(leaveSettings.orgId, s.actor.orgId));
  const starts = await s.tx
    .select({ from: leaveYearStarts.effectiveFrom, month: leaveYearStarts.startMonth })
    .from(leaveYearStarts)
    .where(and(eq(leaveYearStarts.orgId, s.actor.orgId), eq(leaveYearStarts.status, 'approved')))
    .orderBy(asc(leaveYearStarts.effectiveFrom));
  return {
    absenceAlertDays: row?.absenceAlertDays ?? null,
    postingBackdateDays: row?.postingBackdateDays ?? null,
    compOffCreditDays: row?.compOffCreditDays ?? null,
    yearStarts: starts,
  };
}

/** Saves what is given and leaves the rest. Needs `leave.settings.manage`. */
export async function saveLeaveSettings(
  s: ScopedSession,
  input: {
    absenceAlertDays?: number | null | undefined;
    postingBackdateDays?: number | null | undefined;
    compOffCreditDays?: number | null | undefined;
  },
): Promise<void> {
  if (!hasPermission(s.actor, p['leave.settings.manage'])) throw new AccessDeniedError();
  const t = trustedSession(s);
  const before = await readLeaveSettings(t);
  const after = {
    absenceAlertDays:
      input.absenceAlertDays === undefined ? before.absenceAlertDays : input.absenceAlertDays,
    postingBackdateDays:
      input.postingBackdateDays === undefined
        ? before.postingBackdateDays
        : input.postingBackdateDays,
    compOffCreditDays:
      input.compOffCreditDays === undefined ? before.compOffCreditDays : input.compOffCreditDays,
  };
  const days = after.absenceAlertDays;
  if (days !== null && (!Number.isInteger(days) || days < 1 || days > 90)) {
    throw new ValidationError('errors.leave.badAbsenceDays');
  }
  const back = after.postingBackdateDays;
  if (back !== null && (!Number.isInteger(back) || back < 0 || back > 365)) {
    throw new ValidationError('errors.leave.badBackdateDays');
  }
  const credit = after.compOffCreditDays;
  if (credit !== null && (!Number.isInteger(credit) || credit < 1 || credit > 90)) {
    throw new ValidationError('errors.leave.badCompOffCreditDays');
  }
  const [row] = await t.tx
    .insert(leaveSettings)
    .values({ orgId: s.actor.orgId, ...after, createdBy: s.actor.userId })
    .onConflictDoUpdate({
      target: leaveSettings.orgId,
      set: { ...after, updatedBy: s.actor.userId, updatedAt: new Date() },
    })
    .returning({ id: leaveSettings.id });
  await s.audit({
    action: 'leave.settings.save',
    entityType: AUDIT.settings,
    entityId: row!.id,
    before: {
      absenceAlertDays: before.absenceAlertDays,
      postingBackdateDays: before.postingBackdateDays,
      compOffCreditDays: before.compOffCreditDays,
    },
    after,
  });
}

/** Asks for the leave year to start in another month from a date to come. Needs `leave.settings.manage`. */
export async function proposeLeaveYearStart(
  s: ScopedSession,
  input: { startMonth: number; effectiveFrom: string },
  options: { now?: Date } = {},
): Promise<{ id: string }> {
  if (!hasPermission(s.actor, p['leave.settings.manage'])) throw new AccessDeniedError();
  const at = options.now ?? clockNow();
  const { startMonth, effectiveFrom } = input;
  if (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 12) {
    throw new ValidationError('errors.leave.badMonth');
  }
  const first = `-${String(startMonth).padStart(2, '0')}-01`;
  if (!isDate(effectiveFrom) || !effectiveFrom.endsWith(first)) {
    throw new ValidationError('errors.leave.badYearStart');
  }
  const t = trustedSession(s);
  // Only a year that has not begun: the running one may already have its year's credit.
  const current = leaveYearOf(await orgToday(s, at), (await readLeaveSettings(t)).yearStarts);
  if (effectiveFrom <= current.to) throw new ValidationError('errors.leave.yearAlreadyBegun');
  const [clash] = await t.tx
    .select({ id: leaveYearStarts.id })
    .from(leaveYearStarts)
    .where(
      and(
        eq(leaveYearStarts.orgId, s.actor.orgId),
        inArray(leaveYearStarts.status, ['pending', 'sent_back']),
      ),
    );
  if (clash) throw new ConflictError('errors.leave.changeWaiting');
  const row = await s.create(yearStartsResource, { effectiveFrom, startMonth, status: 'pending' });
  await submitForApproval(
    s,
    {
      entityType: YEAR_START_ENTITY,
      entityId: row.id,
      makerId: s.actor.userId!,
      title: `Leave year from ${effectiveFrom}`,
      facts: {},
    },
    { now: at },
  );
  return { id: row.id };
}

export interface YearStartView {
  id: string;
  effectiveFrom: string;
  startMonth: number;
  status: string;
  approvalRequestId: string | null;
}

/** Changes of the leave year, newest first. Needs `leave.type.read`. */
export async function listYearStarts(s: ScopedSession): Promise<YearStartView[]> {
  const rows = await s.list(yearStartsResource, {
    orderBy: [desc(leaveYearStarts.effectiveFrom)],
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
        eq(approvalRequests.entityType, YEAR_START_ENTITY),
        inArray(
          approvalRequests.entityId,
          rows.map((r) => r.id),
        ),
      ),
    )
    .orderBy(asc(approvalRequests.createdAt));
  const approvalOf = new Map(approvals.map((a) => [a.entityId, a.id]));
  return rows.map((r) => ({
    id: r.id,
    effectiveFrom: r.effectiveFrom,
    startMonth: r.startMonth,
    status: r.status,
    approvalRequestId: approvalOf.get(r.id) ?? null,
  }));
}

/** Declares the leave-year approval once, at import. */
export function registerYearStartApproval(): void {
  const pendingRow = async (t: ScopedSession, id: string) => {
    const [row] = await t.tx
      .select()
      .from(leaveYearStarts)
      .where(eq(leaveYearStarts.id, id))
      .for('update');
    if (!row) throw new ValidationError('errors.leave.notFound');
    return reopen(row, () => t.update(yearStartsResource, id, { status: 'pending' }));
  };
  const close = async (
    t: ScopedSession,
    id: string,
    status: 'rejected' | 'sent_back' | 'withdrawn',
  ) => {
    if (status !== 'withdrawn') await pendingRow(t, id);
    await t.update(yearStartsResource, id, { status, decidedAt: new Date() });
  };
  defineApprovalEntity({
    entityType: YEAR_START_ENTITY,
    subject: 'none',
    noSubjectReason: 'The leave year is one setting of the whole company.',
    readPermission: p['leave.type.read'],
    onApproved: async ({ trusted, request }) => {
      const row = await pendingRow(trusted, request.entityId);
      // Approved too late, it would move a year that has begun.
      const current = leaveYearOf(
        await orgToday(trusted),
        (await readLeaveSettings(trusted)).yearStarts,
      );
      if (row.effectiveFrom <= current.to) {
        throw new ConflictError('errors.leave.yearAlreadyBegun');
      }
      await trusted.update(yearStartsResource, row.id, {
        status: 'approved',
        decidedAt: new Date(),
      });
      await trusted.audit({
        action: 'leave.year_start.approve',
        entityType: AUDIT.settings,
        entityId: row.id,
        after: { effectiveFrom: row.effectiveFrom, startMonth: row.startMonth },
      });
    },
    onRejected: async ({ trusted, request }) => close(trusted, request.entityId, 'rejected'),
    onSentBack: async ({ trusted, request }) => close(trusted, request.entityId, 'sent_back'),
    onWithdrawn: async ({ trusted, request }) => close(trusted, request.entityId, 'withdrawn'),
  });
}

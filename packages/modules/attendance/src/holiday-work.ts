import { randomUUID } from 'node:crypto';
import { and, asc, eq, gte, inArray, lte } from '@solarhr/db/orm';
import { approvalRequests, attendanceHolidayClaims, people } from '@solarhr/db';
import {
  AccessDeniedError,
  DomainError,
  defineApprovalEntity,
  hasPermission,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT, HOLIDAY_WORK_ENTITY } from './constants';
import { attendancePermissions as p } from './permissions';
import { claimsResource } from './resources';
import type { HolidayWorkPolicy } from './policy';
import { eachDate } from './engine';

/*
 * Work on a holiday or weekly off (ATT-08). When the day engine finds that someone worked such a
 * day for at least the policy's minimum, a claim is raised for what their grade's policy gives (a
 * compensatory day off or extra pay) and decided through the approval engine by the reporting
 * manager; the employee, as maker, cannot approve. Approved claims are exported for the leave
 * package (credits) and the payroll run (pay items); this module builds neither balances nor pay.
 */

export type ClaimRow = typeof attendanceHolidayClaims.$inferSelect;

export interface RaiseClaimInput {
  personId: string;
  date: string;
  dayKind: 'holiday' | 'weekly_off';
  holidayLabel: string | null;
  workedMinutes: number;
  gradeCode: string | null;
  legalEntityId: string | null;
  departmentId: string;
  policy: HolidayWorkPolicy;
  /** The approval beforehand the duty rests on; null where none is asked for. */
  dutyRequestId?: string | null;
  /** Told when a claim was due and could not be raised. */
  onUnraisable?: () => void;
  at: Date;
}

/**
 * Raises (or refreshes) the claim for a worked holiday / weekly off. Called by the day recompute,
 * so it runs for the employee's own punch, a correction, or the nightly job alike. A pending claim
 * follows the worked minutes; decided claims are never changed. Returns the claim id when one exists.
 */
export async function raiseHolidayClaim(
  s: ScopedSession,
  input: RaiseClaimInput,
): Promise<string | null> {
  const { policy } = input;
  if (policy.outcome === 'none' || input.workedMinutes < policy.minMinutes) return null;
  const [existing] = await s.tx
    .select()
    .from(attendanceHolidayClaims)
    .where(
      and(
        eq(attendanceHolidayClaims.orgId, s.actor.orgId),
        eq(attendanceHolidayClaims.personId, input.personId),
        eq(attendanceHolidayClaims.workDate, input.date),
      ),
    );
  if (existing) {
    if (existing.status === 'pending' && existing.workedMinutes !== input.workedMinutes) {
      await s.tx
        .update(attendanceHolidayClaims)
        .set({ workedMinutes: input.workedMinutes, updatedAt: new Date() })
        .where(eq(attendanceHolidayClaims.id, existing.id));
    }
    return existing.id;
  }
  // The maker is the employee: without a login there is nobody to be the maker.
  const [person] = await s.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, input.personId)));
  if (!person?.userId) {
    input.onUnraisable?.();
    return null;
  }

  const id = randomUUID();
  try {
    await submitForApproval(
      s,
      {
        entityType: HOLIDAY_WORK_ENTITY,
        entityId: id,
        makerId: person.userId,
        title:
          input.dayKind === 'holiday'
            ? `Work on a holiday, ${input.date}`
            : `Work on a weekly off, ${input.date}`,
        facts: {
          subjectId: input.personId,
          ...(input.legalEntityId ? { legalEntityId: input.legalEntityId } : {}),
          departmentId: input.departmentId,
        },
      },
      { now: input.at },
    );
  } catch (error) {
    // No workflow configured yet: the day is still recorded; the claim waits for one.
    if (error instanceof DomainError) {
      input.onUnraisable?.();
      return null;
    }
    throw error;
  }
  await s.tx.insert(attendanceHolidayClaims).values({
    id,
    orgId: s.actor.orgId,
    personId: input.personId,
    workDate: input.date,
    dayKind: input.dayKind,
    holidayLabel: input.holidayLabel,
    workedMinutes: input.workedMinutes,
    outcome: policy.outcome,
    policyVersionIds: [...policy.versionIds],
    gradeCode: input.gradeCode,
    legalEntityId: input.legalEntityId,
    departmentId: input.departmentId,
    status: 'pending',
    dutyRequestId: input.dutyRequestId ?? null,
    createdBy: person.userId,
    updatedBy: person.userId,
  });
  await s.audit({
    action: 'attendance.holiday_work.raise',
    entityType: AUDIT.claim,
    entityId: id,
    after: { status: 'pending', outcome: policy.outcome, dayKind: input.dayKind },
    metadata: { workDate: input.date, personId: input.personId },
  });
  return id;
}

/** Declares the approval entity once, at import. */
export function registerHolidayWorkApproval(): void {
  defineApprovalEntity({
    entityType: HOLIDAY_WORK_ENTITY,
    subject: 'person',
    readPermission: p['attendance.holiday_work.read'],
    onApproved: async ({ trusted, request }) => {
      await trusted.update(claimsResource, request.entityId, {
        status: 'approved',
        decidedAt: new Date(),
      });
    },
    onRejected: async ({ trusted, request }) => {
      await trusted.update(claimsResource, request.entityId, {
        status: 'rejected',
        decidedAt: new Date(),
      });
    },
    onSentBack: async ({ trusted, request }) => {
      await trusted.update(claimsResource, request.entityId, { status: 'sent_back' });
    },
    onWithdrawn: async ({ trusted, request }) => {
      await trusted.update(claimsResource, request.entityId, {
        status: 'withdrawn',
        decidedAt: new Date(),
      });
    },
  });
}

export interface ClaimFilter {
  from: string;
  to: string;
  status?: ClaimRow['status'][];
  personIds?: string[];
}

function checkPeriod(from: string, to: string): void {
  if (to < from || eachDate(from, to).length > 366)
    throw new RangeError('errors.attendance.badRange');
}

/** Claims in scope between two dates (the person's own, their team's, or all). Needs `attendance.holiday_work.read`. */
export async function holidayWorkClaims(
  s: ScopedSession,
  filter: ClaimFilter,
): Promise<ClaimRow[]> {
  checkPeriod(filter.from, filter.to);
  return s.list(claimsResource, {
    where: and(
      gte(attendanceHolidayClaims.workDate, filter.from),
      lte(attendanceHolidayClaims.workDate, filter.to),
      filter.status ? inArray(attendanceHolidayClaims.status, filter.status) : undefined,
      filter.personIds?.length
        ? inArray(attendanceHolidayClaims.personId, filter.personIds)
        : undefined,
    ),
    orderBy: [asc(attendanceHolidayClaims.workDate), asc(attendanceHolidayClaims.createdAt)],
    limit: 1000,
  });
}

export interface HolidayWorkExport {
  period: { from: string; to: string };
  /** For the leave package: one compensatory day off to credit per claim. */
  compOffCredits: {
    claimId: string;
    personId: string;
    workDate: string;
    dayKind: string;
    grantedOn: string | null;
  }[];
  /** For the payroll run: extra-pay items, with the statutory `holiday_work` pack deciding the amount there. */
  extraPayItems: {
    claimId: string;
    personId: string;
    workDate: string;
    dayKind: string;
    workedMinutes: number;
    policyVersionIds: string[];
  }[];
}

/** Approved claims of a period split into comp-off credits and extra-pay items. Needs the export permission. */
export async function exportHolidayWorkClaims(
  s: ScopedSession,
  period: { from: string; to: string },
): Promise<HolidayWorkExport> {
  if (!hasPermission(s.actor, p['attendance.holiday_work.export'])) throw new AccessDeniedError();
  const claims = await holidayWorkClaims(s, { ...period, status: ['approved'] });
  return {
    period,
    compOffCredits: claims
      .filter((c) => c.outcome === 'comp_off')
      .map((c) => ({
        claimId: c.id,
        personId: c.personId,
        workDate: c.workDate,
        dayKind: c.dayKind,
        grantedOn: c.decidedAt ? c.decidedAt.toISOString().slice(0, 10) : null,
      })),
    extraPayItems: claims
      .filter((c) => c.outcome === 'extra_pay')
      .map((c) => ({
        claimId: c.id,
        personId: c.personId,
        workDate: c.workDate,
        dayKind: c.dayKind,
        workedMinutes: c.workedMinutes,
        policyVersionIds: c.policyVersionIds,
      })),
  };
}

export interface ClaimView extends ClaimRow {
  personName: string;
  approvalRequestId: string | null;
}

/** Claims in scope with the person's name and the approval to open (for the claims screen). */
export async function listHolidayWorkClaims(
  s: ScopedSession,
  filter: ClaimFilter,
): Promise<ClaimView[]> {
  const rows = await holidayWorkClaims(s, filter);
  if (rows.length === 0) return [];
  const names = await s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        inArray(people.id, [...new Set(rows.map((r) => r.personId))]),
      ),
    );
  const requests = await s.tx
    .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, HOLIDAY_WORK_ENTITY),
        inArray(
          approvalRequests.entityId,
          rows.map((r) => r.id),
        ),
      ),
    )
    .orderBy(asc(approvalRequests.createdAt));
  const nameOf = new Map(names.map((n) => [n.id, n.name]));
  const requestOf = new Map(requests.map((r) => [r.entityId, r.id]));
  return rows.map((row) => ({
    ...row,
    personName: nameOf.get(row.personId) ?? '',
    approvalRequestId: requestOf.get(row.id) ?? null,
  }));
}

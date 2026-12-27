import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, lte } from '@solarhr/db/orm';
import {
  approvalRequests,
  attendanceDutyRequests,
  attendancePunches,
  orgs,
  people,
  type Executor,
} from '@solarhr/db';
import {
  AccessDeniedError,
  businessDate,
  ConflictError,
  defineApprovalEntity,
  submitForApproval,
  ValidationError,
  withdrawRequest,
  type ApprovalOutcomeContext,
  type ScopedSession,
} from '@solarhr/core';
import { z } from 'zod';
import { AUDIT, DUTY_REQUEST_ENTITY } from './constants';
import { attendancePermissions as p } from './permissions';
import { now as clockNow } from './clock';
import { loadDirectory, recomputeDays } from './compute';
import { ownPerson } from './person';
import { dutyWasApproved, isPeriodLocked } from './seams';

/*
 * Approval asked before extra work (overtime on a working day, or duty on a weekly off or holiday).
 * For a person with an overtime class, work counts only when it rests on a request the designated
 * manager approved before it began. A request raised once the work has begun is marked late and takes
 * HR as a second approver, so nothing is approved after the fact without that being seen.
 */

export type DutyKind = 'overtime' | 'off_day';
export type DutyRequestRow = typeof attendanceDutyRequests.$inferSelect;

export const dutyRequestSchema = z.object({
  workDate: z.iso.date(),
  kind: z.enum(['overtime', 'off_day']),
  plannedMinutes: z.number().int().min(1).max(1440),
  reason: z.string().trim().min(3).max(1000),
});
export type DutyRequestInput = z.input<typeof dutyRequestSchema>;

async function timeZoneOf(ex: Executor, orgId: string): Promise<string> {
  const [org] = await ex.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  return org?.timezone ?? 'Asia/Kolkata';
}

/** When each person first punched on each day of a range, keyed `person|date`. */
async function firstPunches(
  ex: Executor,
  orgId: string,
  personIds: readonly string[],
  from: string,
  to: string,
): Promise<Map<string, Date>> {
  const zone = await timeZoneOf(ex, orgId);
  const rows = await ex
    .select({ personId: attendancePunches.personId, at: attendancePunches.punchedAt })
    .from(attendancePunches)
    .where(
      and(
        eq(attendancePunches.orgId, orgId),
        inArray(attendancePunches.personId, [...personIds]),
        // A day either side: the business date is worked out in the company's zone below.
        gte(attendancePunches.punchedAt, new Date(Date.parse(`${from}T00:00:00Z`) - 86_400_000)),
        lte(attendancePunches.punchedAt, new Date(Date.parse(`${to}T00:00:00Z`) + 2 * 86_400_000)),
      ),
    )
    .orderBy(asc(attendancePunches.punchedAt));
  const out = new Map<string, Date>();
  for (const row of rows) {
    const key = `${row.personId}|${businessDate(zone, row.at)}`;
    if (!out.has(key)) out.set(key, row.at);
  }
  return out;
}

/** Work had begun by a moment: punched by then, or with no punch on record, the day is past. */
const hadBegun = (at: Date, workDate: string, firstPunch: Date | undefined, zone: string) =>
  firstPunch ? at.getTime() >= firstPunch.getTime() : businessDate(zone, at) > workDate;

/**
 * The approvals a day's extra work can rest on, keyed `person|date|kind`: approved before the work
 * began, or raised late and so passed by two people.
 */
export async function countingDutyRequests(
  ex: Executor,
  orgId: string,
  personIds: readonly string[],
  from: string,
  to: string,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (personIds.length === 0) return out;
  const rows = await ex
    .select()
    .from(attendanceDutyRequests)
    .where(
      and(
        eq(attendanceDutyRequests.orgId, orgId),
        inArray(attendanceDutyRequests.personId, [...personIds]),
        eq(attendanceDutyRequests.status, 'approved'),
        gte(attendanceDutyRequests.workDate, from),
        lte(attendanceDutyRequests.workDate, to),
      ),
    );
  if (rows.length === 0) return out;
  const zone = await timeZoneOf(ex, orgId);
  const punched = await firstPunches(ex, orgId, personIds, from, to);
  for (const row of rows) {
    const first = punched.get(`${row.personId}|${row.workDate}`);
    if (row.late || !hadBegun(row.decidedAt!, row.workDate, first, zone))
      out.set(`${row.personId}|${row.workDate}|${row.kind}`, row.id);
  }
  return out;
}

/**
 * A request that can lead nowhere must not stop a new one: one sent back (it is asked again, not
 * resubmitted), and one approved that counts for nothing because punches recorded since show the
 * work had begun before the approval.
 */
async function setAsideForAskingAgain(
  s: ScopedSession,
  key: { personId: string; workDate: string; kind: DutyKind },
  at: Date,
): Promise<void> {
  const [old] = await s.tx
    .select()
    .from(attendanceDutyRequests)
    .where(
      and(
        eq(attendanceDutyRequests.orgId, s.actor.orgId),
        eq(attendanceDutyRequests.personId, key.personId),
        eq(attendanceDutyRequests.workDate, key.workDate),
        eq(attendanceDutyRequests.kind, key.kind),
        inArray(attendanceDutyRequests.status, ['approved', 'sent_back']),
      ),
    );
  if (!old) return;
  if (old.status === 'approved') {
    const counting = await countingDutyRequests(
      s.tx,
      s.actor.orgId,
      [key.personId],
      key.workDate,
      key.workDate,
    );
    if (counting.has(`${key.personId}|${key.workDate}|${key.kind}`)) return;
  }
  if (old.status === 'sent_back') {
    const [request] = await s.tx
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.orgId, s.actor.orgId),
          eq(approvalRequests.entityType, DUTY_REQUEST_ENTITY),
          eq(approvalRequests.entityId, old.id),
        ),
      );
    if (request) await withdrawRequest(s, request.id, {}, { now: at });
  }
  await s.tx
    .update(attendanceDutyRequests)
    .set({ status: 'withdrawn', updatedBy: s.actor.userId })
    .where(eq(attendanceDutyRequests.id, old.id));
  await s.audit({
    action: 'attendance.duty.superseded',
    entityType: AUDIT.duty,
    entityId: old.id,
    before: { status: old.status },
    after: { status: 'withdrawn' },
  });
}

/** The caller asks for approval of their own extra work. */
export async function requestDuty(
  s: ScopedSession,
  raw: DutyRequestInput,
  options: { now?: Date } = {},
) {
  if (!s.actor.userId) throw new AccessDeniedError();
  const parsed = dutyRequestSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.attendance.badDutyRequest');
  const input = parsed.data;
  const orgId = s.actor.orgId;
  const { personId } = await ownPerson(s);
  const zone = await timeZoneOf(s.tx, orgId);
  const at = options.now ?? clockNow();
  const today = businessDate(zone, at);
  const seat = (await loadDirectory(s, [personId], input.workDate, input.workDate)).seatOf(
    personId,
    input.workDate,
  );
  if (!seat) throw new ConflictError('errors.attendance.noSeat');
  const began =
    input.workDate < today ||
    (input.workDate === today &&
      (await firstPunches(s.tx, orgId, [personId], today, today)).has(`${personId}|${today}`));
  await setAsideForAskingAgain(s, { personId, workDate: input.workDate, kind: input.kind }, at);
  const id = randomUUID();
  const [row] = await s.tx
    .insert(attendanceDutyRequests)
    .values({
      id,
      orgId,
      personId: personId,
      legalEntityId: seat.legalEntityId,
      departmentId: seat.departmentId,
      workDate: input.workDate,
      kind: input.kind,
      plannedMinutes: input.plannedMinutes,
      reason: input.reason,
      late: began,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) throw new ConflictError('errors.attendance.dutyAlreadyAsked');
  await submitForApproval(
    s,
    {
      entityType: DUTY_REQUEST_ENTITY,
      entityId: id,
      makerId: s.actor.userId,
      title:
        input.kind === 'overtime'
          ? `Overtime, ${input.workDate}`
          : `Work on a weekly off or holiday, ${input.workDate}`,
      facts: {
        subjectId: personId,
        ...(seat.legalEntityId ? { legalEntityId: seat.legalEntityId } : {}),
        ...(seat.departmentId ? { departmentId: seat.departmentId } : {}),
        late: began,
      },
    },
    { now: at },
  );
  await s.audit({
    action: 'attendance.duty.request',
    entityType: AUDIT.duty,
    entityId: id,
    after: { kind: input.kind, workDate: input.workDate, late: began },
    metadata: { personId: personId },
  });
  return row;
}

export type MyDutyRequest = DutyRequestRow & {
  /** While pending: whose turn it is. */
  waitingFor: 'manager' | 'hr' | null;
  /** While approved: whether the work can rest on it (not so if it had begun before approval). */
  counts: boolean;
};

/** The caller's own requests, newest day first. */
export async function myDutyRequests(s: ScopedSession): Promise<MyDutyRequest[]> {
  if (!s.actor.userId) throw new AccessDeniedError();
  const orgId = s.actor.orgId;
  const rows = await s.tx
    .select({ request: attendanceDutyRequests })
    .from(attendanceDutyRequests)
    .innerJoin(people, eq(people.id, attendanceDutyRequests.personId))
    .where(and(eq(attendanceDutyRequests.orgId, orgId), eq(people.userId, s.actor.userId)))
    .orderBy(desc(attendanceDutyRequests.workDate))
    .limit(100)
    .then((found) => found.map((r) => r.request));
  if (rows.length === 0) return [];
  const approvals = await s.tx
    .select({ entityId: approvalRequests.entityId, step: approvalRequests.currentStepOrder })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, orgId),
        eq(approvalRequests.entityType, DUTY_REQUEST_ENTITY),
        inArray(
          approvalRequests.entityId,
          rows.map((r) => r.id),
        ),
      ),
    );
  const stepOf = new Map(approvals.map((a) => [a.entityId, a.step]));
  const dates = rows.map((r) => r.workDate);
  const counting = await countingDutyRequests(
    s.tx,
    orgId,
    [...new Set(rows.map((r) => r.personId))],
    dates.at(-1)!,
    dates[0]!,
  );
  return rows.map((r) => ({
    ...r,
    // The second step of the duty workflow is HR's (reference.ts).
    waitingFor: r.status !== 'pending' ? null : (stepOf.get(r.id) ?? 1) > 1 ? 'hr' : 'manager',
    counts: counting.get(`${r.personId}|${r.workDate}|${r.kind}`) === r.id,
  }));
}

/**
 * Before any approver's yes is recorded. A closed month is refused. A request asked in time but
 * approved after the work began becomes a late one, and so goes on to HR.
 */
async function beforeDutyApproval(
  c: ApprovalOutcomeContext & { at: Date },
): Promise<void | { facts: { late: boolean } }> {
  const orgId = c.session.actor.orgId;
  const [row] = await c.trusted.tx
    .select()
    .from(attendanceDutyRequests)
    .where(
      and(
        eq(attendanceDutyRequests.orgId, orgId),
        eq(attendanceDutyRequests.id, c.request.entityId),
      ),
    );
  if (!row) return;
  if (await isPeriodLocked(c.trusted, { personId: row.personId, date: row.workDate }))
    throw new ConflictError('errors.attendance.dutyPeriodClosed');
  if (row.late) return;
  const zone = await timeZoneOf(c.trusted.tx, orgId);
  const punched = await firstPunches(
    c.trusted.tx,
    orgId,
    [row.personId],
    row.workDate,
    row.workDate,
  );
  if (!hadBegun(c.at, row.workDate, punched.get(`${row.personId}|${row.workDate}`), zone)) return;
  await c.trusted.tx
    .update(attendanceDutyRequests)
    .set({ late: true })
    .where(eq(attendanceDutyRequests.id, row.id));
  return { facts: { late: true } };
}

async function settle(
  c: ApprovalOutcomeContext,
  status: 'approved' | 'rejected' | 'sent_back' | 'withdrawn',
): Promise<void> {
  await c.trusted.tx
    .update(attendanceDutyRequests)
    .set({
      status,
      // When the approver decided, which is what "approved before the work" is judged by.
      ...(status === 'sent_back' ? {} : { decidedAt: c.request.decidedAt ?? clockNow() }),
      updatedBy: c.session.actor.userId,
    })
    .where(
      and(
        eq(attendanceDutyRequests.orgId, c.session.actor.orgId),
        eq(attendanceDutyRequests.id, c.request.entityId),
      ),
    );
}

/**
 * An approval for a day already worked changes what that day gave: the day is computed again (which
 * raises the comp off claim) and overtime already worked out is worked out again, in the approval's
 * own transaction.
 */
async function onDutyApproved(c: ApprovalOutcomeContext): Promise<void> {
  await settle(c, 'approved');
  const [row] = await c.trusted.tx
    .select()
    .from(attendanceDutyRequests)
    .where(
      and(
        eq(attendanceDutyRequests.orgId, c.session.actor.orgId),
        eq(attendanceDutyRequests.id, c.request.entityId),
      ),
    );
  if (!row) return;
  const at = c.request.decidedAt ?? clockNow();
  await recomputeDays(c.trusted, {
    personIds: [row.personId],
    from: row.workDate,
    to: row.workDate,
    now: at,
  });
  await dutyWasApproved(c.trusted, { personId: row.personId, date: row.workDate }, { now: at });
}

export function registerDutyApproval(): void {
  defineApprovalEntity({
    entityType: DUTY_REQUEST_ENTITY,
    subject: 'person',
    readPermission: p['attendance.holiday_work.read'],
    beforeApprove: beforeDutyApproval,
    onApproved: onDutyApproved,
    // Sent again after it was sent back: it is waiting once more.
    onResubmitted: async (c) => {
      await c.trusted.tx
        .update(attendanceDutyRequests)
        .set({ status: 'pending' })
        .where(
          and(
            eq(attendanceDutyRequests.orgId, c.session.actor.orgId),
            eq(attendanceDutyRequests.id, c.request.entityId),
          ),
        );
    },
    onRejected: (c) => settle(c, 'rejected'),
    onSentBack: (c) => settle(c, 'sent_back'),
    onWithdrawn: (c) => settle(c, 'withdrawn'),
  });
}

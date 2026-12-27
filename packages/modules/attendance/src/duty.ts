import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, lte } from '@solarhr/db/orm';
import {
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
  type ApprovalOutcomeContext,
  type ScopedSession,
} from '@solarhr/core';
import { z } from 'zod';
import { AUDIT, DUTY_REQUEST_ENTITY } from './constants';
import { attendancePermissions as p } from './permissions';
import { now as clockNow } from './clock';
import { loadDirectory } from './compute';
import { ownPerson } from './person';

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
        gte(attendancePunches.punchedAt, new Date(`${from}T00:00:00Z`)),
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
    const began = punched.get(`${row.personId}|${row.workDate}`);
    const decided = row.decidedAt!;
    const before = began
      ? decided.getTime() < began.getTime()
      : businessDate(zone, decided) <= row.workDate;
    if (row.late || before) out.set(`${row.personId}|${row.workDate}|${row.kind}`, row.id);
  }
  return out;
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

/** The caller's own requests, newest day first. */
export async function myDutyRequests(s: ScopedSession): Promise<DutyRequestRow[]> {
  if (!s.actor.userId) throw new AccessDeniedError();
  return s.tx
    .select({ request: attendanceDutyRequests })
    .from(attendanceDutyRequests)
    .innerJoin(people, eq(people.id, attendanceDutyRequests.personId))
    .where(and(eq(attendanceDutyRequests.orgId, s.actor.orgId), eq(people.userId, s.actor.userId)))
    .orderBy(desc(attendanceDutyRequests.workDate))
    .limit(100)
    .then((rows) => rows.map((r) => r.request));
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

export function registerDutyApproval(): void {
  defineApprovalEntity({
    entityType: DUTY_REQUEST_ENTITY,
    subject: 'person',
    readPermission: p['attendance.holiday_work.read'],
    onApproved: (c) => settle(c, 'approved'),
    onRejected: (c) => settle(c, 'rejected'),
    onSentBack: (c) => settle(c, 'sent_back'),
    onWithdrawn: (c) => settle(c, 'withdrawn'),
  });
}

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
import { addDays, shiftSpan } from './engine';
import { personCondition } from '@solarhr/module-people';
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

/** Each person's check-ins around a range, earliest first, keyed `person|date` in the company's zone. */
async function checkIns(
  ex: Executor,
  orgId: string,
  personIds: readonly string[],
  from: string,
  to: string,
  zone: string,
): Promise<Map<string, Date[]>> {
  const rows = await ex
    .select({ personId: attendancePunches.personId, at: attendancePunches.punchedAt })
    .from(attendancePunches)
    .where(
      and(
        eq(attendancePunches.orgId, orgId),
        inArray(attendancePunches.personId, [...personIds]),
        eq(attendancePunches.direction, 'in'),
        // A day either side: the business date is worked out in the company's zone below.
        gte(attendancePunches.punchedAt, new Date(Date.parse(`${from}T00:00:00Z`) - 86_400_000)),
        lte(attendancePunches.punchedAt, new Date(Date.parse(`${to}T00:00:00Z`) + 2 * 86_400_000)),
      ),
    )
    .orderBy(asc(attendancePunches.punchedAt));
  const out = new Map<string, Date[]>();
  for (const row of rows) {
    const key = `${row.personId}|${businessDate(zone, row.at)}`;
    const list = out.get(key) ?? [];
    list.push(row.at);
    out.set(key, list);
  }
  return out;
}

interface WorkKey {
  personId: string;
  workDate: string;
  kind: string;
}
const keyOf = (k: WorkKey) => `${k.personId}|${k.workDate}|${k.kind}`;

/**
 * When the work of each request starts, where that can be known. Overtime: the end of the shift the
 * roster gives the person that day. Off-day duty, and overtime on a day with no shift rostered: the
 * day's first check-in, not counting what belongs to a night shift begun the day before.
 */
async function workStarts(
  s: ScopedSession,
  keys: readonly WorkKey[],
  zone: string,
): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  if (keys.length === 0) return out;
  const ids = [...new Set(keys.map((k) => k.personId))];
  const dates = keys.map((k) => k.workDate).sort();
  const from = addDays(dates[0]!, -1);
  const to = dates[dates.length - 1]!;
  const directory = await loadDirectory(s, ids, from, to);
  const ins = await checkIns(s.tx, s.actor.orgId, ids, from, to, zone);
  const spanOn = (personId: string, date: string) => {
    const seat = directory.seatOf(personId, date);
    const shift = seat ? directory.rosterOf(personId, seat, date).shift : null;
    return shift ? shiftSpan(date, shift, zone) : null;
  };
  for (const k of keys) {
    const span = spanOn(k.personId, k.workDate);
    if (k.kind === 'overtime' && span) {
      out.set(keyOf(k), new Date(span.endMs));
      continue;
    }
    // A night shift actually worked from the day before runs into this one until it ends.
    const eve = addDays(k.workDate, -1);
    const before = spanOn(k.personId, eve);
    const night =
      before?.crossesMidnight && (ins.get(`${k.personId}|${eve}`)?.length ?? 0) > 0
        ? before.endMs
        : null;
    const first = ins
      .get(`${k.personId}|${k.workDate}`)
      ?.find((at) => night === null || at.getTime() >= night);
    if (first) out.set(keyOf(k), first);
  }
  return out;
}

/** Work had begun by a moment: past its start, or with none known, the day is past. */
const hadBegun = (at: Date, workDate: string, start: Date | undefined, zone: string) =>
  start ? at.getTime() >= start.getTime() : businessDate(zone, at) > workDate;

/** An approval the work of a day can rest on. */
export interface CountingDutyRequest {
  id: string;
  /** The minutes approved: overtime beyond them was not approved. */
  minutes: number;
}

/**
 * The approvals a day's extra work can rest on, keyed `person|date|kind`: approved before the work
 * began, or raised late and so passed by two people.
 */
export async function countingDutyRequests(
  s: ScopedSession,
  personIds: readonly string[],
  from: string,
  to: string,
): Promise<Map<string, CountingDutyRequest>> {
  const out = new Map<string, CountingDutyRequest>();
  if (personIds.length === 0) return out;
  const orgId = s.actor.orgId;
  const rows = await s.tx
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
  const zone = await timeZoneOf(s.tx, orgId);
  // Decided on an earlier day, or passed by HR too: no need to know when the work started.
  const sameDay = rows.filter((r) => !r.late && businessDate(zone, r.decidedAt!) >= r.workDate);
  const starts = await workStarts(s, sameDay, zone);
  for (const row of rows) {
    const late =
      sameDay.includes(row) && hadBegun(row.decidedAt!, row.workDate, starts.get(keyOf(row)), zone);
    if (!late) out.set(keyOf(row), { id: row.id, minutes: row.plannedMinutes });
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
    const counting = await countingDutyRequests(s, [key.personId], key.workDate, key.workDate);
    if (counting.has(keyOf(key))) return;
  }
  const [request] =
    old.status === 'sent_back'
      ? await s.tx
          .select({ id: approvalRequests.id })
          .from(approvalRequests)
          .where(
            and(
              eq(approvalRequests.orgId, s.actor.orgId),
              eq(approvalRequests.entityType, DUTY_REQUEST_ENTITY),
              eq(approvalRequests.entityId, old.id),
            ),
          )
      : [];
  // Withdrawing the approval closes the request with it; otherwise the request is closed here.
  if (request) await withdrawRequest(s, request.id, {}, { now: at });
  else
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
  const seat = (await loadDirectory(s, [personId], input.workDate, input.workDate)).seatOf(
    personId,
    input.workDate,
  );
  if (!seat) throw new ConflictError('errors.attendance.noSeat');
  const key = { personId, workDate: input.workDate, kind: input.kind };
  const starts = await workStarts(s, [key], zone);
  const began = hadBegun(at, input.workDate, starts.get(keyOf(key)), zone);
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
    s,
    [...new Set(rows.map((r) => r.personId))],
    dates.at(-1)!,
    dates[0]!,
  );
  return rows.map((r) => ({
    ...r,
    // The second step of the duty workflow is HR's (reference.ts).
    waitingFor: r.status !== 'pending' ? null : (stepOf.get(r.id) ?? 1) > 1 ? 'hr' : 'manager',
    counts: counting.get(keyOf(r))?.id === r.id,
  }));
}

/** What an approver needs to see before deciding a request. */
export interface DutyRequestFacts {
  workDate: string;
  duty: DutyKind;
  plannedMinutes: number;
  reason: string;
  /**
   * `asked`: asked after the work began; `approved`: asked in time and approved after it began;
   * `would_be`: the work has begun, so approving now sends it on to HR; null: in time.
   */
  lateness: 'asked' | 'approved' | 'would_be' | null;
}

/** For a reader of the person's extra work (`attendance.holiday_work.read`); null otherwise. */
export async function dutyRequestFacts(
  s: ScopedSession,
  id: string,
  options: { now?: Date } = {},
): Promise<DutyRequestFacts | null> {
  const orgId = s.actor.orgId;
  const [found] = await s.tx
    .select({ request: attendanceDutyRequests })
    .from(attendanceDutyRequests)
    .innerJoin(people, eq(people.id, attendanceDutyRequests.personId))
    .where(
      and(
        eq(attendanceDutyRequests.orgId, orgId),
        eq(attendanceDutyRequests.id, id),
        await personCondition(s, p['attendance.holiday_work.read']),
      ),
    );
  if (!found) return null;
  const row = found.request;
  const zone = await timeZoneOf(s.tx, orgId);
  const starts = await workStarts(s, [row], zone);
  const begunBy = (at: Date) => hadBegun(at, row.workDate, starts.get(keyOf(row)), zone);
  const [approval] = await s.tx
    .select({ submittedAt: approvalRequests.submittedAt })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, orgId),
        eq(approvalRequests.entityType, DUTY_REQUEST_ENTITY),
        eq(approvalRequests.entityId, row.id),
      ),
    );
  const lateness = row.late
    ? approval?.submittedAt && begunBy(approval.submittedAt)
      ? 'asked'
      : 'approved'
    : row.status === 'pending' && begunBy(options.now ?? clockNow())
      ? 'would_be'
      : null;
  return {
    workDate: row.workDate,
    duty: row.kind as DutyKind,
    plannedMinutes: row.plannedMinutes,
    reason: row.reason,
    lateness,
  };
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
  const starts = await workStarts(c.trusted, [row], zone);
  if (!hadBegun(c.at, row.workDate, starts.get(keyOf(row)), zone)) return;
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

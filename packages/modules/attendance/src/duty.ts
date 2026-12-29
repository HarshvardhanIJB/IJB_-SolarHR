import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, lte } from '@solarhr/db/orm';
import {
  approvalAssignments,
  approvalRequests,
  approvalRequestSteps,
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
  NotFoundError,
  submitForApproval,
  ValidationError,
  withdrawRequest,
  withdrawRequestAsSystem,
  notify,
  type ApprovalOutcomeContext,
  type ScopedSession,
} from '@solarhr/core';
import { z } from 'zod';
import { addDays, shiftSpan } from './engine';
import { overtimeClassesOn, personCondition } from '@solarhr/module-people';
import { peopleReportingTo } from '@solarhr/module-org';
import { AUDIT, DUTY_REQUEST_ENTITY } from './constants';
import { attendancePermissions as p } from './permissions';
import { now as clockNow } from './clock';
import { loadDirectory, recomputeDays, trustedSession } from './compute';
import { attendanceEvents } from './events';
import { ownPerson } from './person';
import {
  dutyWasApproved,
  isPeriodLocked,
  overtimeStandingFor,
  type OvertimeStanding,
} from './seams';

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

/** Of these requests, those whose current round two different people have approved. */
async function approvedByTwo(
  ex: Executor,
  orgId: string,
  requestIds: readonly string[],
): Promise<Set<string>> {
  if (requestIds.length === 0) return new Set();
  const rows = await ex
    .select({ id: approvalRequests.entityId, by: approvalAssignments.actedBy })
    .from(approvalRequests)
    .innerJoin(approvalRequestSteps, eq(approvalRequestSteps.requestId, approvalRequests.id))
    .innerJoin(approvalAssignments, eq(approvalAssignments.requestStepId, approvalRequestSteps.id))
    .where(
      and(
        eq(approvalRequests.orgId, orgId),
        eq(approvalRequests.entityType, DUTY_REQUEST_ENTITY),
        inArray(approvalRequests.entityId, [...requestIds]),
        eq(approvalRequestSteps.round, approvalRequests.round),
        eq(approvalAssignments.status, 'approved'),
      ),
    );
  const people = new Map<string, Set<string>>();
  for (const row of rows) {
    if (!row.by) continue;
    people.set(row.id, (people.get(row.id) ?? new Set()).add(row.by));
  }
  return new Set([...people].filter(([, by]) => by.size >= 2).map(([id]) => id));
}

/**
 * The approvals a day's extra work can rest on, keyed `person|date|kind`: approved before the work
 * began, or late and passed by two different people. Where the start was known at the decision,
 * whether it was late was settled then and is not worked out again. Where none was known and the
 * decision fell on or after the day, a check-in recorded since (a late sync, a regularisation) that
 * shows the work had begun takes the approval's effect away. The workflow as it is now is not relied
 * on for the second person.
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
  const two = await approvedByTwo(
    s.tx,
    orgId,
    rows.filter((r) => r.late).map((r) => r.id),
  );
  const zone = await timeZoneOf(s.tx, orgId);
  // Decided on the day or after it with no start known then: the check-ins are looked at again.
  const unknown = rows.filter(
    (r) => !r.late && !r.workStartAt && businessDate(zone, r.decidedAt!) >= r.workDate,
  );
  // As off-day keys, so that the first check-in answers and never a shift rostered since.
  const checkedIn = await workStarts(
    s,
    unknown.map((r) => ({ ...r, kind: 'off_day' })),
    zone,
  );
  for (const row of rows) {
    const found = unknown.includes(row)
      ? checkedIn.get(keyOf({ ...row, kind: 'off_day' }))
      : undefined;
    const beganFirst = found !== undefined && row.decidedAt!.getTime() >= found.getTime();
    if (row.late ? two.has(row.id) : !beganFirst)
      out.set(keyOf(row), { id: row.id, minutes: row.plannedMinutes });
  }
  return out;
}

/**
 * A request that can lead nowhere must not stop a new one: one sent back (it is asked again, not
 * resubmitted), and one approved that counts for nothing.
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

/** Sends a request for approval: the worker is its maker; a late one goes on to HR. */
async function submitDuty(s: ScopedSession, row: DutyRequestRow, at: Date): Promise<void> {
  await submitForApproval(
    s,
    {
      entityType: DUTY_REQUEST_ENTITY,
      entityId: row.id,
      makerId: s.actor.userId!,
      title:
        row.kind === 'overtime'
          ? `Overtime, ${row.workDate}`
          : `Work on a weekly off or holiday, ${row.workDate}`,
      facts: {
        subjectId: row.personId,
        ...(row.legalEntityId ? { legalEntityId: row.legalEntityId } : {}),
        ...(row.departmentId ? { departmentId: row.departmentId } : {}),
        late: row.late,
      },
    },
    { now: at },
  );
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
  // Extra work needs approval only of those with a class: for the rest a request would change
  // nothing and yet hold the month's close.
  const classes = await overtimeClassesOn(s.tx, orgId, [personId], input.workDate);
  if (!classes.has(personId)) throw new ConflictError('errors.attendance.dutyNoClass');
  // Nobody is left waiting on a request that could never be passed.
  if (await isPeriodLocked(s, { personId, date: input.workDate }))
    throw new ConflictError('errors.attendance.dutyPeriodClosed');
  const key = { personId, workDate: input.workDate, kind: input.kind };
  const start = (await workStarts(s, [key], zone)).get(keyOf(key));
  const began = hadBegun(at, input.workDate, start, zone);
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
      workStartAt: start ?? null,
      // Asking for it is the worker's consent to it.
      consentAt: at,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) throw new ConflictError('errors.attendance.dutyAlreadyAsked');
  await submitDuty(s, row, at);
  await s.audit({
    action: 'attendance.duty.request',
    entityType: AUDIT.duty,
    entityId: id,
    after: { kind: input.kind, workDate: input.workDate, late: began },
    metadata: { personId: personId },
  });
  return row;
}

/**
 * The statutory quarterly figure is shown to the approver and listed for HR. An approval past it is
 * refused only where the company has chosen to make it bind.
 */
async function assertWithinCeiling(
  t: ScopedSession,
  row: { personId: string; workDate: string; plannedMinutes: number },
  at: Date,
): Promise<void> {
  const zone = await timeZoneOf(t.tx, t.actor.orgId);
  const standing = await overtimeStandingFor(t, {
    personId: row.personId,
    date: row.workDate,
    today: businessDate(zone, at),
  });
  if (
    standing?.ceilingBinds &&
    standing.quarterUsedMinutes + row.plannedMinutes > standing.quarterLimitMinutes
  )
    throw new ConflictError('errors.attendance.dutyOverQuarter');
}

export const dutyProposalSchema = dutyRequestSchema.extend({ personId: z.uuid() });
export type DutyProposalInput = z.input<typeof dutyProposalSchema>;

/**
 * The people the caller is the reporting manager of who have an overtime class today: those to whom
 * extra work can be proposed. Anyone else needs no approval for it.
 */
export async function myDutyReports(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<{ personId: string; name: string }[]> {
  if (!s.actor.userId) throw new AccessDeniedError();
  const orgId = s.actor.orgId;
  const today = businessDate(await timeZoneOf(s.tx, orgId), options.now ?? clockNow());
  const reports = await peopleReportingTo(s.tx, orgId, s.actor.userId, today);
  if (reports.length === 0) return [];
  const classes = await overtimeClassesOn(
    s.tx,
    orgId,
    reports.map((r) => r.personId),
    today,
  );
  return reports
    .filter((r) => r.userId && classes.has(r.personId))
    .map((r) => ({ personId: r.personId, name: r.fullName }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * A reporting manager proposes extra work to someone who reports to them. It counts for nothing until
 * that person accepts it in their own sign-in.
 */
export async function proposeDuty(
  s: ScopedSession,
  raw: DutyProposalInput,
  options: { now?: Date } = {},
): Promise<{ id: string }> {
  if (!s.actor.userId) throw new AccessDeniedError();
  const parsed = dutyProposalSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.attendance.badDutyRequest');
  const input = parsed.data;
  const orgId = s.actor.orgId;
  const at = options.now ?? clockNow();
  const report = (await peopleReportingTo(s.tx, orgId, s.actor.userId, input.workDate)).find(
    (r) => r.personId === input.personId,
  );
  // Someone who cannot sign in could never accept: nothing is proposed to them.
  if (!report?.userId) throw new AccessDeniedError();
  const system = trustedSession(s);
  const seat = (
    await loadDirectory(system, [input.personId], input.workDate, input.workDate)
  ).seatOf(input.personId, input.workDate);
  if (!seat) throw new ConflictError('errors.attendance.noSeat');
  const classes = await overtimeClassesOn(s.tx, orgId, [input.personId], input.workDate);
  if (!classes.has(input.personId)) throw new ConflictError('errors.attendance.dutyNoClass');
  if (await isPeriodLocked(system, { personId: input.personId, date: input.workDate }))
    throw new ConflictError('errors.attendance.dutyPeriodClosed');
  await assertWithinCeiling(system, input, at);
  const [row] = await system.tx
    .insert(attendanceDutyRequests)
    .values({
      orgId,
      personId: input.personId,
      legalEntityId: seat.legalEntityId,
      departmentId: seat.departmentId,
      workDate: input.workDate,
      kind: input.kind,
      plannedMinutes: input.plannedMinutes,
      reason: input.reason,
      askedBy: 'manager',
      status: 'proposed',
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .onConflictDoNothing()
    .returning({ id: attendanceDutyRequests.id });
  if (!row) throw new ConflictError('errors.attendance.dutyAlreadyAsked');
  await s.audit({
    action: 'attendance.duty.propose',
    entityType: AUDIT.duty,
    entityId: row.id,
    after: { kind: input.kind, workDate: input.workDate },
    metadata: { personId: input.personId },
  });
  await notify(system, {
    event: attendanceEvents.dutyProposed,
    recipients: [report.userId],
    vars: { date: input.workDate },
    link: { path: '/staff/attendance/extra-work' },
  });
  return { id: row.id };
}

/**
 * The proposals nobody answered in a month that is closing: they count for nothing and can no longer
 * be accepted, so both people are told. Called inside the close, which has checked its own right.
 */
export async function lapseProposals(
  t: ScopedSession,
  input: { personIds: readonly string[]; from: string; to: string },
): Promise<number> {
  if (input.personIds.length === 0) return 0;
  const orgId = t.actor.orgId;
  const open = await t.tx
    .select({
      id: attendanceDutyRequests.id,
      personId: attendanceDutyRequests.personId,
      date: attendanceDutyRequests.workDate,
      manager: attendanceDutyRequests.createdBy,
      worker: people.userId,
    })
    .from(attendanceDutyRequests)
    .innerJoin(people, eq(people.id, attendanceDutyRequests.personId))
    .where(
      and(
        eq(attendanceDutyRequests.orgId, orgId),
        eq(attendanceDutyRequests.status, 'proposed'),
        inArray(attendanceDutyRequests.personId, [...input.personIds]),
        gte(attendanceDutyRequests.workDate, input.from),
        lte(attendanceDutyRequests.workDate, input.to),
      ),
    );
  for (const row of open) {
    await t.tx
      .update(attendanceDutyRequests)
      .set({ status: 'withdrawn' })
      .where(eq(attendanceDutyRequests.id, row.id));
    await t.audit({
      action: 'attendance.duty.lapsed',
      entityType: AUDIT.duty,
      entityId: row.id,
      before: { status: 'proposed' },
      after: { status: 'withdrawn' },
      metadata: { personId: row.personId },
    });
    const recipients = [row.worker, row.manager].filter((x): x is string => Boolean(x));
    if (recipients.length > 0)
      await notify(t, {
        event: attendanceEvents.dutyLapsed,
        recipients,
        vars: { date: row.date },
        link: { path: '/staff/attendance/extra-work' },
      });
  }
  return open.length;
}

/** A proposal that was never answered and whose month closed. */
export const hasLapsed = (row: { status: string; askedBy: string; consentAt: Date | null }) =>
  row.status === 'withdrawn' && row.askedBy === 'manager' && row.consentAt === null;

/**
 * The worker's own answer to a proposal. Refusing has no consequence and is recorded. Accepting before
 * the work begins settles it, the manager's proposal being the approval; accepting after it began
 * makes it a late one, which goes to the manager and HR like any other.
 */
export async function answerDutyProposal(
  s: ScopedSession,
  input: { id: string; accept: boolean },
  options: { now?: Date } = {},
): Promise<void> {
  if (!s.actor.userId) throw new AccessDeniedError();
  const orgId = s.actor.orgId;
  const at = options.now ?? clockNow();
  const { personId } = await ownPerson(s);
  const [row] = await s.tx
    .select()
    .from(attendanceDutyRequests)
    .where(
      and(
        eq(attendanceDutyRequests.orgId, orgId),
        eq(attendanceDutyRequests.id, input.id),
        eq(attendanceDutyRequests.personId, personId),
      ),
    );
  if (!row) throw new NotFoundError();
  if (hasLapsed(row)) throw new ConflictError('errors.attendance.dutyLapsed');
  if (row.status !== 'proposed') throw new ConflictError('errors.attendance.dutyNotProposed');
  const system = trustedSession(s);
  const answered = async (
    set: Partial<typeof attendanceDutyRequests.$inferInsert>,
  ): Promise<DutyRequestRow> => {
    const [updated] = await system.tx
      .update(attendanceDutyRequests)
      .set({ ...set, updatedBy: s.actor.userId })
      .where(
        and(eq(attendanceDutyRequests.id, row.id), eq(attendanceDutyRequests.status, 'proposed')),
      )
      .returning();
    if (!updated) throw new ConflictError('errors.attendance.dutyNotProposed');
    await s.audit({
      action: input.accept ? 'attendance.duty.accept' : 'attendance.duty.decline',
      entityType: AUDIT.duty,
      entityId: row.id,
      before: { status: 'proposed' },
      after: { status: updated.status, late: updated.late },
      metadata: { personId },
    });
    if (row.createdBy)
      await notify(system, {
        event: attendanceEvents.dutyAnswered,
        recipients: [row.createdBy],
        vars: { date: row.workDate, answer: input.accept ? 'accepted' : 'declined' },
        link: { path: '/staff/attendance/extra-work' },
      });
    return updated;
  };
  if (!input.accept) {
    await answered({ status: 'declined', declinedAt: at });
    return;
  }
  if (await isPeriodLocked(system, { personId, date: row.workDate }))
    throw new ConflictError('errors.attendance.dutyPeriodClosed');
  const zone = await timeZoneOf(s.tx, orgId);
  const start = (await workStarts(system, [row], zone)).get(keyOf(row));
  if (hadBegun(at, row.workDate, start, zone)) {
    const late = await answered({
      status: 'pending',
      late: true,
      workStartAt: start ?? null,
      consentAt: at,
    });
    await submitDuty(s, late, at);
    return;
  }
  await assertWithinCeiling(system, row, at);
  await answered({ status: 'approved', consentAt: at, decidedAt: at, workStartAt: start ?? null });
  await applyApproval(system, row, at);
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

/** The proposals the caller made as a manager, newest day first, with what became of each. */
export async function myDutyProposals(
  s: ScopedSession,
): Promise<{ id: string; name: string; workDate: string; kind: DutyKind; status: string }[]> {
  if (!s.actor.userId) throw new AccessDeniedError();
  const rows = await s.tx
    .select({
      id: attendanceDutyRequests.id,
      name: people.fullName,
      workDate: attendanceDutyRequests.workDate,
      kind: attendanceDutyRequests.kind,
      status: attendanceDutyRequests.status,
      askedBy: attendanceDutyRequests.askedBy,
      consentAt: attendanceDutyRequests.consentAt,
    })
    .from(attendanceDutyRequests)
    .innerJoin(people, eq(people.id, attendanceDutyRequests.personId))
    .where(
      and(
        eq(attendanceDutyRequests.orgId, s.actor.orgId),
        eq(attendanceDutyRequests.askedBy, 'manager'),
        eq(attendanceDutyRequests.createdBy, s.actor.userId),
      ),
    )
    .orderBy(desc(attendanceDutyRequests.workDate), asc(people.fullName))
    .limit(100);
  return rows.map(({ askedBy, consentAt, ...r }) => ({
    ...r,
    kind: r.kind as DutyKind,
    status: hasLapsed({ status: r.status, askedBy, consentAt }) ? 'lapsed' : r.status,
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
  /** For someone eligible for statutory overtime: where they stand. Null for anyone else. */
  standing: OvertimeStanding | null;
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
  // Undecided, what the next approval would find; decided, what was found then.
  let lateness: DutyRequestFacts['lateness'] = null;
  if (row.late) {
    const asked = approval?.submittedAt;
    lateness =
      asked && hadBegun(asked, row.workDate, row.workStartAt ?? undefined, zone)
        ? 'asked'
        : 'approved';
  } else if (row.status === 'pending') {
    const start = (await workStarts(s, [row], zone)).get(keyOf(row));
    if (hadBegun(options.now ?? clockNow(), row.workDate, start, zone)) lateness = 'would_be';
  }
  return {
    workDate: row.workDate,
    duty: row.kind as DutyKind,
    plannedMinutes: row.plannedMinutes,
    reason: row.reason,
    lateness,
    standing: await overtimeStandingFor(trustedSession(s), {
      personId: row.personId,
      date: row.workDate,
      today: businessDate(zone, options.now ?? clockNow()),
    }),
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
  await assertWithinCeiling(c.trusted, row, c.at);
  if (row.late) return;
  const zone = await timeZoneOf(c.trusted.tx, orgId);
  const starts = await workStarts(c.trusted, [row], zone);
  const start = starts.get(keyOf(row));
  const late = hadBegun(c.at, row.workDate, start, zone);
  // What this yes was judged by is kept: a roster corrected afterwards does not judge it again.
  await c.trusted.tx
    .update(attendanceDutyRequests)
    .set({ late, workStartAt: start ?? null })
    .where(eq(attendanceDutyRequests.id, row.id));
  return late ? { facts: { late: true } } : undefined;
}

async function settle(
  c: ApprovalOutcomeContext,
  status: 'approved' | 'rejected' | 'sent_back' | 'withdrawn',
): Promise<void> {
  await c.trusted.tx
    .update(attendanceDutyRequests)
    .set({
      status,
      // When the approver decided, for the record.
      ...(status === 'sent_back' ? {} : { decidedAt: c.request.decidedAt ?? clockNow() }),
      updatedBy: c.session.actor.userId,
    })
    .where(
      and(
        eq(attendanceDutyRequests.orgId, c.session.actor.orgId),
        eq(attendanceDutyRequests.id, c.request.entityId),
        // One HR has closed as turned down stays so when its approval is closed with it.
        inArray(attendanceDutyRequests.status, ['pending', 'sent_back']),
      ),
    );
}

/** A sent-back request HR may close: nobody but its maker could otherwise clear it. */
export interface SentBackDutyRequest {
  id: string;
  name: string;
  workDate: string;
  kind: DutyKind;
  reason: string;
}

/** Sent-back requests in the reader's scope. Needs `attendance.duty.close`. */
export async function sentBackDutyRequests(s: ScopedSession): Promise<SentBackDutyRequest[]> {
  const inScope = await personCondition(s, p['attendance.duty.close']);
  const rows = await s.tx
    .select({
      id: attendanceDutyRequests.id,
      name: people.fullName,
      workDate: attendanceDutyRequests.workDate,
      kind: attendanceDutyRequests.kind,
      reason: attendanceDutyRequests.reason,
    })
    .from(attendanceDutyRequests)
    .innerJoin(people, eq(people.id, attendanceDutyRequests.personId))
    .where(
      and(
        eq(attendanceDutyRequests.orgId, s.actor.orgId),
        eq(attendanceDutyRequests.status, 'sent_back'),
        inScope,
      ),
    )
    .orderBy(asc(attendanceDutyRequests.workDate), asc(people.fullName));
  return rows.map((r) => ({ ...r, kind: r.kind as DutyKind }));
}

/**
 * HR closes a sent-back request as turned down, saying why: the request no longer holds the month's
 * close, its approval is closed as HR's doing, the trail keeps the reason and the person is told.
 * Never one's own. Needs `attendance.duty.close` for the person.
 */
export async function closeSentBackDuty(
  s: ScopedSession,
  input: { id: string; reason: string },
  options: { now?: Date } = {},
): Promise<void> {
  const inScope = await personCondition(s, p['attendance.duty.close']);
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 500)
    throw new ValidationError('errors.attendance.closeReason');
  const orgId = s.actor.orgId;
  const [found] = await s.tx
    .select({ request: attendanceDutyRequests, userId: people.userId })
    .from(attendanceDutyRequests)
    .innerJoin(people, eq(people.id, attendanceDutyRequests.personId))
    .where(
      and(
        eq(attendanceDutyRequests.orgId, orgId),
        eq(attendanceDutyRequests.id, input.id),
        inScope,
      ),
    );
  if (!found) throw new NotFoundError();
  const row = found.request;
  if (!s.actor.userId || found.userId === s.actor.userId || row.createdBy === s.actor.userId)
    throw new AccessDeniedError();
  if (row.status !== 'sent_back') throw new ConflictError('errors.attendance.dutyNotSentBack');
  const at = options.now ?? clockNow();
  const system = trustedSession(s);
  await system.tx
    .update(attendanceDutyRequests)
    .set({ status: 'rejected', decidedAt: at, updatedBy: s.actor.userId })
    .where(eq(attendanceDutyRequests.id, row.id));
  const [approval] = await s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, orgId),
        eq(approvalRequests.entityType, DUTY_REQUEST_ENTITY),
        eq(approvalRequests.entityId, row.id),
      ),
    );
  if (approval)
    await withdrawRequestAsSystem(
      system,
      approval.id,
      { comment: reason, causedBy: { entityType: AUDIT.duty, entityId: row.id }, closedBy: 'hr' },
      { now: at },
    );
  await s.audit({
    action: 'attendance.duty.close_sent_back',
    entityType: AUDIT.duty,
    entityId: row.id,
    before: { status: 'sent_back' },
    after: { status: 'rejected', reason },
    metadata: { personId: row.personId },
  });
  if (row.createdBy)
    await notify(system, {
      event: attendanceEvents.dutyClosed,
      recipients: [row.createdBy],
      vars: { date: row.workDate, reason },
      link: { path: '/staff/attendance/extra-work' },
    });
}

/**
 * An approval for a day already worked changes what that day gave: the day is computed again (which
 * raises the comp off claim) and overtime already worked out is worked out again, in the approval's
 * own transaction.
 */
async function applyApproval(
  trusted: ScopedSession,
  row: { personId: string; workDate: string },
  at: Date,
): Promise<void> {
  const worked = await recomputeDays(trusted, {
    personIds: [row.personId],
    from: row.workDate,
    to: row.workDate,
    now: at,
  });
  // "Approved" with nothing to show for it would be lost without trace: refused instead.
  if (worked.skipped > 0) throw new ConflictError('errors.attendance.dutyDayNotWorkedOut');
  if (worked.unraised > 0) throw new ConflictError('errors.attendance.dutyNoClaim');
  await dutyWasApproved(trusted, { personId: row.personId, date: row.workDate }, { now: at });
}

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
  await applyApproval(c.trusted, row, c.request.decidedAt ?? clockNow());
}

export function registerDutyApproval(): void {
  defineApprovalEntity({
    entityType: DUTY_REQUEST_ENTITY,
    subject: 'person',
    readPermission: p['attendance.holiday_work.read'],
    // HR closes a sent-back one through `closeSentBackDuty`.
    systemWithdrawable: true,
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

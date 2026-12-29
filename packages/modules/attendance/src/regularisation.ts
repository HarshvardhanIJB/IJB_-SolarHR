import { and, asc, desc, eq, gte, inArray, lte, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  attendanceDayMarkers,
  attendancePunches,
  attendanceRegularisations,
  people,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  businessDate,
  defineApprovalEntity,
  hasPermission,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { now as clockNow } from './clock';
import { REGULARISATION_ENTITY, REGULARISATION_KINDS, type RegularisationKind } from './constants';
import { loadDirectory, orgTimeZone, recomputeDays } from './compute';
import { addDays, localDateOf } from './engine';
import { attendancePermissions as p } from './permissions';
import { can, ownPerson } from './person';
import { policyBook, readCorrectionPolicy, readGradePolicy } from './policy';
import { lastCorrectionDay, WORKING_LOOKAHEAD, type WindowUnit } from './pure/correction';
import { isWeeklyOff } from './engine';
import { regularisationsResource } from './resources';
import { assertPeriodOpen, cycleFor, holidaysFor } from './seams';

/*
 * Corrections (ATT-05). An employee asks for a missed or wrong punch to be fixed, or for a whole
 * day to count as work from home or on duty, with a reason. The reporting manager decides through
 * the approval engine (the maker cannot approve). Approval appends punches or a marker with source
 * "regularisation" and recomputes the day; nothing already recorded is edited. A day in a closed
 * period cannot be corrected (the period-lock seam).
 */

export type RegularisationRow = typeof attendanceRegularisations.$inferSelect;

export interface RegularisationRequest {
  workDate: string;
  kind: RegularisationKind;
  /** Wall-clock instants (ISO) for missed punch / wrong time. */
  requestedIn?: string | null | undefined;
  requestedOut?: string | null | undefined;
  reason: string;
}

const REASON_MIN = 5;
const REASON_MAX = 500;

function parseInstant(value: string | null | undefined, code: string): Date | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new ValidationError(code);
  return d;
}

export interface CorrectionWindow {
  /** The last day a correction of this day may be asked for. */
  lastDay: string;
  /** Whether today is still within it. */
  open: boolean;
  days: number;
  unit: WindowUnit;
  /** The period's cut-off, when the policy stops corrections there. */
  cutOffDate: string | null;
}

/**
 * Until when a person may ask for a day to be corrected: the policy's window in calendar or working
 * days, and never after the period's cut-off where the policy says so. Null where the person had no
 * job or no policy applies.
 */
export async function correctionWindow(
  s: ScopedSession,
  input: { personId: string; date: string },
  options: { now?: Date } = {},
): Promise<CorrectionWindow | null> {
  const at = options.now ?? clockNow();
  const today = businessDate(await orgTimeZone(s), at);
  const until = addDays(input.date, WORKING_LOOKAHEAD);
  const directory = await loadDirectory(s, [input.personId], input.date, until);
  const seat = directory.seatOf(input.personId, input.date);
  if (!seat) return null;
  const book = await policyBook(s);
  const policy = readGradePolicy(book, seat.gradeCode, input.date, seat.locationCode);
  if (!policy) return null;
  const how = readCorrectionPolicy(book, seat.gradeCode, seat.locationCode, input.date);
  const rule = { days: policy.regularisationWindowDays, ...how };
  let holidays = new Set<string>();
  if (rule.unit === 'working') {
    const entries = await holidaysFor(s, {
      from: input.date,
      to: until,
      legalEntityId: seat.legalEntityId,
      locationId: seat.locationId,
      stateCode: seat.stateCode,
    });
    holidays = new Set(entries.map((e) => e.date));
  }
  const cycle = rule.untilCutOff ? await cycleFor(s, input) : null;
  const lastDay = lastCorrectionDay({
    workDate: input.date,
    rule,
    cutOffDate: cycle?.cutOffDate ?? null,
    isWorkingDay: (date) => {
      const roster = directory.rosterOf(input.personId, seat, date);
      return !holidays.has(date) && !(roster.offDays && isWeeklyOff(date, roster.offDays));
    },
  });
  return {
    lastDay,
    open: today <= lastDay,
    days: rule.days,
    unit: rule.unit,
    cutOffDate: cycle?.cutOffDate ?? null,
  };
}

export async function requestRegularisation(
  s: ScopedSession,
  input: RegularisationRequest,
  options: { now?: Date } = {},
): Promise<RegularisationRow> {
  if (!can(s, p['attendance.regularisation.request'])) throw new AccessDeniedError();
  const at = options.now ?? clockNow();
  const { personId } = await ownPerson(s);
  if (!REGULARISATION_KINDS.includes(input.kind))
    throw new ValidationError('errors.attendance.badKind');
  const reason = input.reason.trim();
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) {
    throw new ValidationError('errors.attendance.reasonLength');
  }
  const timeZone = await orgTimeZone(s);
  const today = businessDate(timeZone, at);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.workDate) || input.workDate > today) {
    throw new ValidationError('errors.attendance.badDate');
  }
  const directory = await loadDirectory(s, [personId], input.workDate, input.workDate);
  const seat = directory.seatOf(personId, input.workDate);
  if (!seat) throw new ValidationError('errors.attendance.noEmployment');
  const window = await correctionWindow(s, { personId, date: input.workDate }, { now: at });
  // With no policy in force only the day itself can be corrected.
  if (window ? !window.open : input.workDate < today)
    throw new ValidationError('errors.attendance.outsideWindow');
  await assertPeriodOpen(s, { personId, date: input.workDate });

  let requestedIn: Date | null = null;
  let requestedOut: Date | null = null;
  if (input.kind === 'missed_punch' || input.kind === 'wrong_time') {
    requestedIn = parseInstant(input.requestedIn, 'errors.attendance.badTime');
    requestedOut = parseInstant(input.requestedOut, 'errors.attendance.badTime');
    if (!requestedIn && !requestedOut) throw new ValidationError('errors.attendance.timeRequired');
    if (requestedIn && requestedOut && requestedOut <= requestedIn) {
      throw new ValidationError('errors.attendance.badTime');
    }
    for (const t of [requestedIn, requestedOut]) {
      if (!t) continue;
      if (t > at) throw new ValidationError('errors.attendance.futureTime');
      // Check-ins belong to the day; a check-out may fall just after midnight (night shifts).
      const day = localDateOf(t.getTime(), timeZone);
      if (day !== input.workDate && day !== addDays(input.workDate, 1)) {
        throw new ValidationError('errors.attendance.badTime');
      }
    }
    if (requestedIn && localDateOf(requestedIn.getTime(), timeZone) !== input.workDate) {
      throw new ValidationError('errors.attendance.badTime');
    }
  }

  const [pending] = await s.tx
    .select({ id: attendanceRegularisations.id })
    .from(attendanceRegularisations)
    .where(
      and(
        eq(attendanceRegularisations.orgId, s.actor.orgId),
        eq(attendanceRegularisations.personId, personId),
        eq(attendanceRegularisations.workDate, input.workDate),
        eq(attendanceRegularisations.status, 'pending'),
      ),
    );
  if (pending) throw new ConflictError('errors.attendance.alreadyPending');

  const row = await s.create(regularisationsResource, {
    personId,
    workDate: input.workDate,
    kind: input.kind,
    requestedIn,
    requestedOut,
    reason,
    legalEntityId: seat.legalEntityId,
    departmentId: seat.departmentId,
    status: 'pending',
  });
  await submitForApproval(
    s,
    {
      entityType: REGULARISATION_ENTITY,
      entityId: row.id,
      makerId: s.actor.userId!,
      title: `Attendance correction, ${input.workDate}`,
      facts: {
        subjectId: personId,
        ...(seat.legalEntityId ? { legalEntityId: seat.legalEntityId } : {}),
        departmentId: seat.departmentId,
      },
    },
    { now: at },
  );
  return row;
}

export interface RegularisationView extends RegularisationRow {
  personName: string;
  approvalRequestId: string | null;
}

export async function listRegularisations(
  s: ScopedSession,
  filter: {
    status?: RegularisationRow['status'][];
    from?: string;
    to?: string;
    personId?: string;
  } = {},
): Promise<RegularisationView[]> {
  const rows = await s.list(regularisationsResource, {
    where: and(
      filter.status ? inArray(attendanceRegularisations.status, filter.status) : undefined,
      filter.from ? gte(attendanceRegularisations.workDate, filter.from) : undefined,
      filter.to ? lte(attendanceRegularisations.workDate, filter.to) : undefined,
      filter.personId ? eq(attendanceRegularisations.personId, filter.personId) : undefined,
    ),
    orderBy: [desc(attendanceRegularisations.createdAt)],
    limit: 500,
  });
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
        eq(approvalRequests.entityType, REGULARISATION_ENTITY),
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

/** Declares the approval entity once, at import. */
export function registerRegularisationApproval(): void {
  defineApprovalEntity({
    entityType: REGULARISATION_ENTITY,
    subject: 'person',
    readPermission: p['attendance.regularisation.read'],
    onApproved: async ({ session, trusted, request }) => {
      const [row] = await trusted.tx
        .select()
        .from(attendanceRegularisations)
        .where(
          and(
            eq(attendanceRegularisations.orgId, trusted.actor.orgId),
            eq(attendanceRegularisations.id, request.entityId),
          ),
        );
      if (!row) throw new ValidationError('errors.attendance.notFound');
      // A closed period refuses the correction: the decision rolls back.
      await assertPeriodOpen(trusted, { personId: row.personId, date: row.workDate });
      const approver = session.actor.userId;
      if (row.kind === 'wfh' || row.kind === 'on_duty') {
        await trusted.tx
          .insert(attendanceDayMarkers)
          .values({
            orgId: row.orgId,
            personId: row.personId,
            workDate: row.workDate,
            kind: row.kind,
            source: 'regularisation',
            regularisationId: row.id,
            createdBy: approver,
          })
          .onConflictDoNothing();
      } else {
        for (const [direction, time] of [
          ['in', row.requestedIn],
          ['out', row.requestedOut],
        ] as const) {
          if (!time) continue;
          await trusted.tx
            .insert(attendancePunches)
            .values({
              orgId: row.orgId,
              personId: row.personId,
              punchedAt: time,
              direction,
              kind: 'office',
              source: 'regularisation',
              idempotencyKey: `reg:${row.id}:${direction}`,
              regularisationId: row.id,
              createdBy: approver,
            })
            .onConflictDoNothing();
        }
      }
      await trusted.update(regularisationsResource, row.id, {
        status: 'approved',
        decidedAt: new Date(),
      });
      await recomputeDays(trusted, {
        personIds: [row.personId],
        from: row.workDate,
        to: row.workDate,
      });
    },
    onRejected: async ({ trusted, request }) => {
      await trusted.update(regularisationsResource, request.entityId, {
        status: 'rejected',
        decidedAt: new Date(),
      });
    },
    onSentBack: async ({ trusted, request }) => {
      await trusted.update(regularisationsResource, request.entityId, { status: 'sent_back' });
    },
    onWithdrawn: async ({ trusted, request }) => {
      await trusted.update(regularisationsResource, request.entityId, {
        status: 'withdrawn',
        decidedAt: new Date(),
      });
    },
  });
}

export interface RegularisationMatch {
  id: string;
  personName: string;
  workDate: string;
  status: RegularisationRow['status'];
  /** The viewer's own correction (it opens under "My attendance"). */
  mine: boolean;
}

/**
 * Global search (UI-07): corrections in the viewer's read scope (the rule of
 * `listRegularisations`) where the person's name holds every word, newest first. The reason is not
 * searched. One statement. `words` are lower case.
 */
export async function findRegularisations(
  s: ScopedSession,
  words: readonly string[],
  limit: number,
): Promise<RegularisationMatch[]> {
  const read = p['attendance.regularisation.read'];
  if (words.length === 0 || !hasPermission(s.actor, read)) return [];
  const scope = await s.where(regularisationsResource, read);
  return s.tx
    .select({
      id: attendanceRegularisations.id,
      personName: people.fullName,
      workDate: attendanceRegularisations.workDate,
      status: attendanceRegularisations.status,
      mine: sql<boolean>`coalesce(${people.userId} = ${s.actor.userId}, false)`,
    })
    .from(attendanceRegularisations)
    .innerJoin(people, eq(people.id, attendanceRegularisations.personId))
    .where(and(scope, ...words.map((word) => sql`strpos(lower(${people.fullName}), ${word}) > 0`)))
    .orderBy(desc(attendanceRegularisations.createdAt))
    .limit(limit);
}

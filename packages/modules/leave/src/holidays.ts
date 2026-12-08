import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  employments,
  leaveHolidayCalendarVersions,
  leaveHolidayCalendars,
  leaveHolidays,
  legalEntities,
  locations,
  positionVersions,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  defineApprovalEntity,
  hasPermission,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { loadDirectory, type HolidayEntry, type HolidayQuery } from '@solarhr/module-attendance';
import { now as clockNow } from './clock';
import {
  AUDIT,
  CALENDAR_ENTITY,
  HOLIDAY_KINDS,
  HOLIDAY_SCOPES,
  type HolidayKind,
  type HolidayScope,
} from './constants';
import { leavePermissions as p } from './permissions';
import { orgToday, trustedSession } from './person';
import { recomputeAttendance } from './recompute';
import { calendarVersionsResource, calendarsResource, holidaysResource } from './resources';
import { isDate } from './pure';

/*
 * Holiday calendars (LVE-01). A calendar is for one year and applies to everyone, a legal entity, a
 * state or a location. Its holidays live in versions: a draft is edited, a submitted version is
 * frozen and decided through the approval engine, a published one is what attendance and leave read.
 * A change is a new draft copied from the published version. Fixed holidays are days off for
 * everyone at the place; optional holidays are taken by choice, against a quota from the policy.
 */

export type CalendarRow = typeof leaveHolidayCalendars.$inferSelect;
export type CalendarVersionRow = typeof leaveHolidayCalendarVersions.$inferSelect;
export type HolidayRow = typeof leaveHolidays.$inferSelect;

export interface HolidayInput {
  date: string;
  label: string;
  kind: HolidayKind;
}

// ---------------------------------------------------------------------------------------------
// What attendance and leave read

/** Specificity of a scope: a location's calendar names a holiday before a state's, an entity's, or the whole company's. */
const SPECIFICITY: Record<string, number> = { location: 3, state: 2, legal_entity: 1, all: 0 };

/**
 * Fixed holidays that apply at a place between two dates, from the published versions. Read with the
 * caller's transaction as derived data: attendance calls this while computing days for anyone.
 */
export async function holidaysAt(s: ScopedSession, query: HolidayQuery): Promise<HolidayEntry[]> {
  const place = [sql`${leaveHolidayCalendars.scopeType} = 'all'`];
  if (query.legalEntityId)
    place.push(
      sql`(${leaveHolidayCalendars.scopeType} = 'legal_entity' and ${leaveHolidayCalendars.scopeRef} = ${query.legalEntityId})`,
    );
  if (query.stateCode)
    place.push(
      sql`(${leaveHolidayCalendars.scopeType} = 'state' and ${leaveHolidayCalendars.scopeRef} = ${query.stateCode})`,
    );
  if (query.locationId)
    place.push(
      sql`(${leaveHolidayCalendars.scopeType} = 'location' and ${leaveHolidayCalendars.scopeRef} = ${query.locationId})`,
    );
  const rows = await s.tx
    .select({
      date: leaveHolidays.date,
      label: leaveHolidays.label,
      scopeType: leaveHolidayCalendars.scopeType,
    })
    .from(leaveHolidays)
    .innerJoin(
      leaveHolidayCalendarVersions,
      eq(leaveHolidayCalendarVersions.id, leaveHolidays.versionId),
    )
    .innerJoin(
      leaveHolidayCalendars,
      eq(leaveHolidayCalendars.id, leaveHolidayCalendarVersions.calendarId),
    )
    .where(
      and(
        eq(leaveHolidays.orgId, s.actor.orgId),
        eq(leaveHolidayCalendarVersions.status, 'published'),
        eq(leaveHolidays.kind, 'fixed'),
        gte(leaveHolidays.date, query.from),
        lte(leaveHolidays.date, query.to),
        or(...place),
      ),
    )
    .orderBy(asc(leaveHolidays.date));
  const byDate = new Map<string, { label: string; rank: number }>();
  for (const row of rows) {
    const rank = SPECIFICITY[row.scopeType] ?? 0;
    const have = byDate.get(row.date);
    if (!have || rank > have.rank) byDate.set(row.date, { label: row.label, rank });
  }
  return [...byDate].map(([date, v]) => ({ date, label: v.label }));
}

/** The provider registered with attendance. */
export const holidayProvider = (s: ScopedSession, query: HolidayQuery) => holidaysAt(s, query);

// ---------------------------------------------------------------------------------------------
// Reading calendars

export interface CalendarView extends CalendarRow {
  scopeLabel: string;
  published: (CalendarVersionRow & { holidayCount: number }) | null;
  open: (CalendarVersionRow & { holidayCount: number; approvalRequestId: string | null }) | null;
  versions: number;
}

async function scopeLabels(s: ScopedSession): Promise<Map<string, string>> {
  const t = trustedSession(s);
  const [entities, places] = await Promise.all([
    t.tx
      .select({ id: legalEntities.id, name: legalEntities.legalName })
      .from(legalEntities)
      .where(eq(legalEntities.orgId, s.actor.orgId)),
    t.tx
      .select({ id: locations.id, name: locations.name })
      .from(locations)
      .where(eq(locations.orgId, s.actor.orgId)),
  ]);
  return new Map([...entities, ...places].map((x) => [x.id, x.name]));
}

/** Calendars of a year (or all years) with their published and open versions. Needs `leave.holiday.read`. */
export async function listCalendars(
  s: ScopedSession,
  filter: { year?: number } = {},
): Promise<CalendarView[]> {
  const calendars = await s.list(calendarsResource, {
    where: filter.year ? eq(leaveHolidayCalendars.year, filter.year) : undefined,
    orderBy: [desc(leaveHolidayCalendars.year), asc(leaveHolidayCalendars.name)],
  });
  if (calendars.length === 0) return [];
  const versions = await s.list(calendarVersionsResource, {
    where: inArray(
      leaveHolidayCalendarVersions.calendarId,
      calendars.map((c) => c.id),
    ),
  });
  const counts = await s.tx
    .select({ versionId: leaveHolidays.versionId, n: sql<number>`count(*)::int` })
    .from(leaveHolidays)
    .where(
      and(
        eq(leaveHolidays.orgId, s.actor.orgId),
        inArray(
          leaveHolidays.versionId,
          versions.map((v) => v.id),
        ),
      ),
    )
    .groupBy(leaveHolidays.versionId);
  const requests = await s.tx
    .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, CALENDAR_ENTITY),
        inArray(
          approvalRequests.entityId,
          versions.map((v) => v.id),
        ),
      ),
    )
    .orderBy(asc(approvalRequests.createdAt));
  const labels = await scopeLabels(s);
  const countOf = new Map(counts.map((c) => [c.versionId, c.n]));
  const requestOf = new Map(requests.map((r) => [r.entityId, r.id]));
  return calendars.map((calendar) => {
    const mine = versions.filter((v) => v.calendarId === calendar.id);
    const published = mine.find((v) => v.status === 'published');
    const open = mine.find((v) => v.status === 'draft' || v.status === 'pending');
    return {
      ...calendar,
      scopeLabel:
        calendar.scopeType === 'all'
          ? ''
          : calendar.scopeType === 'state'
            ? (calendar.scopeRef ?? '')
            : (labels.get(calendar.scopeRef ?? '') ?? ''),
      published: published ? { ...published, holidayCount: countOf.get(published.id) ?? 0 } : null,
      open: open
        ? {
            ...open,
            holidayCount: countOf.get(open.id) ?? 0,
            approvalRequestId: requestOf.get(open.id) ?? null,
          }
        : null,
      versions: mine.length,
    };
  });
}

export interface CalendarDetail {
  calendar: CalendarView;
  holidays: { versionId: string; items: HolidayRow[] }[];
}

/** One calendar with the holidays of its published and open versions. */
export async function getCalendar(s: ScopedSession, id: string): Promise<CalendarDetail> {
  const calendar = (await listCalendars(s)).find((c) => c.id === id);
  if (!calendar) throw new NotFoundError();
  const versionIds = [calendar.published?.id, calendar.open?.id].filter((x): x is string => !!x);
  const items = versionIds.length
    ? await s.list(holidaysResource, {
        where: inArray(leaveHolidays.versionId, versionIds),
        orderBy: [asc(leaveHolidays.date)],
      })
    : [];
  return {
    calendar,
    holidays: versionIds.map((versionId) => ({
      versionId,
      items: items.filter((h) => h.versionId === versionId),
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// Changing calendars

export interface CreateCalendarInput {
  year: number;
  name: string;
  scopeType: HolidayScope;
  scopeRef: string | null;
}

async function checkScopeRef(s: ScopedSession, scopeType: HolidayScope, scopeRef: string | null) {
  if (scopeType === 'all') {
    if (scopeRef !== null) throw new ValidationError('errors.leave.badScope');
    return;
  }
  if (!scopeRef) throw new ValidationError('errors.leave.badScope');
  const t = trustedSession(s);
  if (scopeType === 'state') {
    if (!/^[A-Z]{2}$/.test(scopeRef)) throw new ValidationError('errors.leave.badScope');
    return;
  }
  const table = scopeType === 'legal_entity' ? legalEntities : locations;
  const [row] = await t.tx
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.orgId, s.actor.orgId), eq(table.id, scopeRef)));
  if (!row) throw new ValidationError('errors.leave.badScope');
}

/** Creates a calendar for a year with an empty draft. Needs `leave.holiday.manage`. */
export async function createCalendar(
  s: ScopedSession,
  input: CreateCalendarInput,
): Promise<CalendarView> {
  const name = input.name.trim();
  if (name.length < 2 || name.length > 80)
    throw new ValidationError('errors.leave.badCalendarName');
  if (!Number.isInteger(input.year) || input.year < 2000 || input.year > 2100) {
    throw new ValidationError('errors.leave.badYear');
  }
  if (!HOLIDAY_SCOPES.includes(input.scopeType)) throw new ValidationError('errors.leave.badScope');
  if (!hasPermission(s.actor, p['leave.holiday.manage'])) throw new AccessDeniedError();
  await checkScopeRef(s, input.scopeType, input.scopeRef);
  const [clash] = await s.tx
    .select({ id: leaveHolidayCalendars.id })
    .from(leaveHolidayCalendars)
    .where(
      and(
        eq(leaveHolidayCalendars.orgId, s.actor.orgId),
        eq(leaveHolidayCalendars.year, input.year),
        eq(leaveHolidayCalendars.scopeType, input.scopeType),
        input.scopeRef === null
          ? isNull(leaveHolidayCalendars.scopeRef)
          : eq(leaveHolidayCalendars.scopeRef, input.scopeRef),
      ),
    );
  if (clash) throw new ConflictError('errors.leave.calendarExists');
  const calendar = await s.create(calendarsResource, {
    year: input.year,
    name,
    scopeType: input.scopeType,
    scopeRef: input.scopeRef,
  });
  await s.create(calendarVersionsResource, {
    calendarId: calendar.id,
    versionNo: 1,
    status: 'draft',
  });
  return (await listCalendars(s)).find((c) => c.id === calendar.id)!;
}

/** Starts a draft of a published calendar (a copy of its holidays) so a change can be proposed. */
export async function startCalendarChange(
  s: ScopedSession,
  calendarId: string,
): Promise<CalendarVersionRow> {
  const calendar = (await listCalendars(s)).find((c) => c.id === calendarId);
  if (!calendar) throw new NotFoundError();
  if (calendar.open) throw new ConflictError('errors.leave.calendarHasOpenVersion');
  const draft = await s.create(calendarVersionsResource, {
    calendarId,
    versionNo: calendar.versions + 1,
    status: 'draft',
  });
  if (calendar.published) {
    const current = await s.list(holidaysResource, {
      where: eq(leaveHolidays.versionId, calendar.published.id),
    });
    for (const h of current) {
      await s.create(holidaysResource, {
        versionId: draft.id,
        date: h.date,
        label: h.label,
        kind: h.kind,
      });
    }
  }
  return draft;
}

function checkHolidays(year: number, holidays: readonly HolidayInput[]): void {
  const seen = new Set<string>();
  for (const h of holidays) {
    if (!isDate(h.date) || Number(h.date.slice(0, 4)) !== year)
      throw new ValidationError('errors.leave.holidayDate');
    const label = h.label.trim();
    if (label.length < 2 || label.length > 80)
      throw new ValidationError('errors.leave.holidayLabel');
    if (!HOLIDAY_KINDS.includes(h.kind)) throw new ValidationError('errors.leave.holidayKind');
    if (seen.has(h.date)) throw new ValidationError('errors.leave.holidayDuplicate');
    seen.add(h.date);
  }
  if (holidays.length > 120) throw new ValidationError('errors.leave.tooManyHolidays');
}

/** Replaces the holidays of a draft. A version that was submitted can no longer be edited. */
export async function saveHolidays(
  s: ScopedSession,
  input: { versionId: string; holidays: readonly HolidayInput[] },
): Promise<{ count: number }> {
  if (!hasPermission(s.actor, p['leave.holiday.manage'])) throw new AccessDeniedError();
  const version = await s.get(calendarVersionsResource, input.versionId);
  if (version.status !== 'draft') throw new ConflictError('errors.leave.calendarFrozen');
  const calendar = await s.get(calendarsResource, version.calendarId);
  checkHolidays(calendar.year, input.holidays);
  await s.tx
    .delete(leaveHolidays)
    .where(and(eq(leaveHolidays.orgId, s.actor.orgId), eq(leaveHolidays.versionId, version.id)));
  if (input.holidays.length > 0) {
    await s.tx.insert(leaveHolidays).values(
      input.holidays.map((h) => ({
        orgId: s.actor.orgId,
        versionId: version.id,
        date: h.date,
        label: h.label.trim(),
        kind: h.kind,
        createdBy: s.actor.userId,
        updatedBy: s.actor.userId,
      })),
    );
  }
  await s.audit({
    action: 'leave.holiday.replace',
    entityType: AUDIT.calendar,
    entityId: calendar.id,
    after: { versionId: version.id, count: input.holidays.length },
  });
  return { count: input.holidays.length };
}

/** Sends a draft for approval; from then on its holidays are frozen. */
export async function submitCalendar(
  s: ScopedSession,
  versionId: string,
  options: { now?: Date } = {},
): Promise<CalendarVersionRow> {
  if (!hasPermission(s.actor, p['leave.holiday.manage'])) throw new AccessDeniedError();
  const version = await s.get(calendarVersionsResource, versionId);
  if (version.status !== 'draft') throw new ConflictError('errors.leave.calendarFrozen');
  const calendar = await s.get(calendarsResource, version.calendarId);
  const [{ n } = { n: 0 }] = await s.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(leaveHolidays)
    .where(and(eq(leaveHolidays.orgId, s.actor.orgId), eq(leaveHolidays.versionId, versionId)));
  if (n === 0) throw new ValidationError('errors.leave.calendarEmpty');
  const updated = await s.update(calendarVersionsResource, versionId, {
    status: 'pending',
    submittedAt: new Date(),
  });
  await submitForApproval(
    s,
    {
      entityType: CALENDAR_ENTITY,
      entityId: versionId,
      makerId: s.actor.userId!,
      title: `Holiday calendar ${calendar.year}, ${calendar.name}`,
      facts: { holidays: n },
    },
    { now: options.now ?? clockNow() },
  );
  return updated;
}

// ---------------------------------------------------------------------------------------------
// Publishing: attendance is told about every person and day the change touches

/** People employed on a date at the place a calendar applies to. */
export async function peopleAtScope(
  s: ScopedSession,
  scope: { scopeType: string; scopeRef: string | null },
  date: string,
): Promise<string[]> {
  const t = trustedSession(s);
  const conditions = [
    eq(employments.orgId, s.actor.orgId),
    lte(employments.startDate, date),
    or(isNull(employments.endDate), gte(employments.endDate, date)),
    lte(positionVersions.effectiveFrom, date),
    or(isNull(positionVersions.effectiveTo), gte(positionVersions.effectiveTo, date)),
  ];
  if (scope.scopeType === 'legal_entity')
    conditions.push(eq(positionVersions.legalEntityId, scope.scopeRef!));
  if (scope.scopeType === 'location')
    conditions.push(eq(positionVersions.locationId, scope.scopeRef!));
  if (scope.scopeType === 'state') conditions.push(eq(locations.stateCode, scope.scopeRef!));
  const rows = await t.tx
    .selectDistinct({ id: employments.personId })
    .from(employments)
    .innerJoin(positionVersions, eq(positionVersions.positionId, employments.positionId))
    .leftJoin(locations, eq(locations.id, positionVersions.locationId))
    .where(and(...conditions));
  return rows.map((r) => r.id);
}

const key = (h: { date: string; label: string; kind: string }) => `${h.date}|${h.label}|${h.kind}`;

/** Makes a version the published one (the previous published version is superseded) and recomputes what changed. */
export async function publishVersion(
  trusted: ScopedSession,
  versionId: string,
  options: { now?: Date } = {},
): Promise<{ changedDates: string[]; people: number }> {
  const [version] = await trusted.tx
    .select()
    .from(leaveHolidayCalendarVersions)
    .where(
      and(
        eq(leaveHolidayCalendarVersions.orgId, trusted.actor.orgId),
        eq(leaveHolidayCalendarVersions.id, versionId),
      ),
    );
  if (!version || version.status !== 'pending')
    throw new ConflictError('errors.leave.calendarNotPending');
  const [calendar] = await trusted.tx
    .select()
    .from(leaveHolidayCalendars)
    .where(eq(leaveHolidayCalendars.id, version.calendarId));
  const [previous] = await trusted.tx
    .select()
    .from(leaveHolidayCalendarVersions)
    .where(
      and(
        eq(leaveHolidayCalendarVersions.calendarId, version.calendarId),
        eq(leaveHolidayCalendarVersions.status, 'published'),
      ),
    );
  const load = (id: string) =>
    trusted.tx
      .select()
      .from(leaveHolidays)
      .where(and(eq(leaveHolidays.orgId, trusted.actor.orgId), eq(leaveHolidays.versionId, id)));
  const before = previous ? await load(previous.id) : [];
  const after = await load(version.id);
  if (previous)
    await trusted.update(calendarVersionsResource, previous.id, { status: 'superseded' });
  await trusted.update(calendarVersionsResource, version.id, {
    status: 'published',
    publishedAt: new Date(),
  });

  const was = new Set(before.map(key));
  const is = new Set(after.map(key));
  const changed = new Set<string>();
  for (const h of before) if (!is.has(key(h))) changed.add(h.date);
  for (const h of after) if (!was.has(key(h))) changed.add(h.date);
  const changedDates = [...changed].sort();
  const people = new Set<string>();
  for (const date of changedDates) {
    const ids = await peopleAtScope(trusted, calendar!, date);
    for (const id of ids) people.add(id);
    await recomputeAttendance(trusted, {
      personIds: ids,
      from: date,
      to: date,
      ...(options.now ? { now: options.now } : {}),
    });
  }
  await trusted.audit({
    action: 'leave.holiday.publish',
    entityType: AUDIT.calendar,
    entityId: calendar!.id,
    after: { versionId, changedDates: changedDates.length, people: people.size },
  });
  return { changedDates, people: people.size };
}

/** Declares the calendar approval entity once, at import. */
export function registerCalendarApproval(): void {
  defineApprovalEntity({
    entityType: CALENDAR_ENTITY,
    subject: 'none',
    noSubjectReason: 'A holiday calendar applies to everyone at a place, not one person.',
    readPermission: p['leave.holiday.read'],
    onApproved: async ({ trusted, request }) => {
      await publishVersion(trusted, request.entityId);
    },
    onRejected: async ({ trusted, request }) => {
      await trusted.update(calendarVersionsResource, request.entityId, { status: 'rejected' });
    },
    onSentBack: async ({ trusted, request }) => {
      await trusted.update(calendarVersionsResource, request.entityId, { status: 'draft' });
    },
    onWithdrawn: async ({ trusted, request }) => {
      await trusted.update(calendarVersionsResource, request.entityId, { status: 'withdrawn' });
    },
  });
}

// ---------------------------------------------------------------------------------------------
// What a person sees: holidays at their place, and the optional ones to choose from

export interface PersonHoliday {
  id: string;
  date: string;
  label: string;
  kind: HolidayKind;
  calendarName: string;
}

/** Published holidays (fixed and optional) at the place a person works, for a year. */
export async function holidaysOfPerson(
  s: ScopedSession,
  input: { personId: string; year: number },
): Promise<PersonHoliday[]> {
  const t = trustedSession(s);
  const today = await orgToday(s);
  const asOf = today.startsWith(String(input.year)) ? today : `${input.year}-01-01`;
  const seat = (await loadDirectory(t, [input.personId], asOf, asOf)).seatOf(input.personId, asOf);
  if (!seat) return [];
  const place = [sql`${leaveHolidayCalendars.scopeType} = 'all'`];
  if (seat.legalEntityId)
    place.push(
      sql`(${leaveHolidayCalendars.scopeType} = 'legal_entity' and ${leaveHolidayCalendars.scopeRef} = ${seat.legalEntityId})`,
    );
  if (seat.stateCode)
    place.push(
      sql`(${leaveHolidayCalendars.scopeType} = 'state' and ${leaveHolidayCalendars.scopeRef} = ${seat.stateCode})`,
    );
  if (seat.locationId)
    place.push(
      sql`(${leaveHolidayCalendars.scopeType} = 'location' and ${leaveHolidayCalendars.scopeRef} = ${seat.locationId})`,
    );
  const rows = await t.tx
    .select({
      id: leaveHolidays.id,
      date: leaveHolidays.date,
      label: leaveHolidays.label,
      kind: leaveHolidays.kind,
      calendarName: leaveHolidayCalendars.name,
    })
    .from(leaveHolidays)
    .innerJoin(
      leaveHolidayCalendarVersions,
      eq(leaveHolidayCalendarVersions.id, leaveHolidays.versionId),
    )
    .innerJoin(
      leaveHolidayCalendars,
      eq(leaveHolidayCalendars.id, leaveHolidayCalendarVersions.calendarId),
    )
    .where(
      and(
        eq(leaveHolidays.orgId, s.actor.orgId),
        eq(leaveHolidayCalendarVersions.status, 'published'),
        eq(leaveHolidayCalendars.year, input.year),
        or(...place),
      ),
    )
    .orderBy(asc(leaveHolidays.date));
  return rows.map((r) => ({ ...r, kind: r.kind as HolidayKind }));
}

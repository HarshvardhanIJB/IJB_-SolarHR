import { and, asc, eq, gte, inArray, lt, or, isNull, lte } from '@solarhr/db/orm';
import {
  attendanceCheckIns,
  attendancePositions,
  attendancePunches,
  employments,
  locations,
  people,
} from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  businessDate,
  type Geofence,
  type ScopedSession,
} from '@solarhr/core';
import { requestDownload } from '@solarhr/core/documents';
import { personCondition } from '@solarhr/module-people';
import { now as clockNow } from './clock';
import { loadDirectory, orgTimeZone, trustedSession } from './compute';
import { AUDIT } from './constants';
import { addDays, dayWindow } from './engine';
import { attendancePermissions as p } from './permissions';
import { can, dayContext } from './person';
import { policyBook, readGradePolicy } from './policy';
import { acceptedAmong, retentionDaysOf } from './positions';

/*
 * Seeing where people punched and checked in. A person sees their own. Anyone else needs
 * `attendance.location.view` for that person, and every such view is audited: one row per person
 * shown, naming the day (and the site on the site's page). Positions leave the server only through
 * these functions; there is no export of them.
 */

export interface PlacedEvent {
  id: string;
  type: 'punch' | 'check_in';
  at: string;
  /** Punches only. */
  direction: 'in' | 'out' | null;
  kind: string | null;
  locationStatus: string | null;
  distanceM: number | null;
  /** Check-ins only. */
  place: string | null;
  note: string | null;
  hasPhoto: boolean;
  /** Null when no position is held for it: never recorded, or removed after the period. */
  position: { lat: number; lng: number; accuracyM: number } | null;
  /** The boundary a punch was judged against, as it was then. */
  fence: Geofence | null;
}

export interface PersonDayLocations {
  person: { id: string; name: string };
  date: string;
  own: boolean;
  events: PlacedEvent[];
}

export interface SiteDayLocations {
  site: { id: string; name: string };
  date: string;
  people: { person: { id: string; name: string }; events: PlacedEvent[] }[];
}

async function isOwn(s: ScopedSession, personId: string): Promise<boolean> {
  if (!s.actor.userId) return false;
  const rows = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        eq(people.id, personId),
        eq(people.userId, s.actor.userId),
      ),
    );
  return rows.length > 0;
}

/** Those of the people whose positions the caller may see. */
async function viewable(s: ScopedSession, personIds: readonly string[]) {
  if (personIds.length === 0) return [];
  const condition = await personCondition(s, p['attendance.location.view']);
  return s.tx
    .select({ id: people.id, name: people.fullName, userId: people.userId })
    .from(people)
    .where(and(condition, inArray(people.id, [...personIds])))
    .orderBy(asc(people.fullName), asc(people.id));
}

type Window = { from: string; to: string };

/** Punches and check-ins of the people on one date, placed, oldest first for each person. */
async function eventsOf(
  s: ScopedSession,
  date: string,
  windows: ReadonlyMap<string, Window>,
): Promise<Map<string, PlacedEvent[]>> {
  const ids = [...windows.keys()];
  const out = new Map<string, PlacedEvent[]>(ids.map((id) => [id, []]));
  if (ids.length === 0) return out;
  const all = [...windows.values()];
  const from = all.map((w) => w.from).sort()[0]!;
  const to = all
    .map((w) => w.to)
    .sort()
    .at(-1)!;
  const punches = await s.tx
    .select()
    .from(attendancePunches)
    .where(
      and(
        eq(attendancePunches.orgId, s.actor.orgId),
        inArray(attendancePunches.personId, ids),
        gte(attendancePunches.punchedAt, new Date(from)),
        lt(attendancePunches.punchedAt, new Date(to)),
      ),
    )
    .orderBy(asc(attendancePunches.punchedAt), asc(attendancePunches.id));
  const checkIns = await s.tx
    .select()
    .from(attendanceCheckIns)
    .where(
      and(
        eq(attendanceCheckIns.orgId, s.actor.orgId),
        inArray(attendanceCheckIns.personId, ids),
        eq(attendanceCheckIns.workDate, date),
      ),
    )
    .orderBy(asc(attendanceCheckIns.recordedAt), asc(attendanceCheckIns.id));
  const positions = await s.tx
    .select()
    .from(attendancePositions)
    .where(
      and(
        eq(attendancePositions.orgId, s.actor.orgId),
        inArray(attendancePositions.personId, ids),
        eq(attendancePositions.workDate, date),
      ),
    );
  const byPunch = new Map(positions.map((row) => [row.punchId, row]));
  const byCheckIn = new Map(positions.map((row) => [row.checkInId, row]));
  const placed = (row: (typeof positions)[number] | undefined) => ({
    position: row ? { lat: row.latitude, lng: row.longitude, accuracyM: row.accuracyM } : null,
    fence: (row?.fence ?? null) as Geofence | null,
  });

  for (const punch of punches) {
    const window = windows.get(punch.personId)!;
    const ms = punch.punchedAt.getTime();
    if (ms < Date.parse(window.from) || ms >= Date.parse(window.to)) continue;
    out.get(punch.personId)!.push({
      id: punch.id,
      type: 'punch',
      at: punch.punchedAt.toISOString(),
      direction: punch.direction as 'in' | 'out',
      kind: punch.kind,
      locationStatus: punch.locationStatus,
      distanceM: punch.locationDistanceM,
      place: null,
      note: null,
      hasPhoto: false,
      ...placed(byPunch.get(punch.id)),
    });
  }
  for (const checkIn of checkIns) {
    out.get(checkIn.personId)!.push({
      id: checkIn.id,
      type: 'check_in',
      at: checkIn.recordedAt.toISOString(),
      direction: null,
      kind: null,
      locationStatus: null,
      distanceM: null,
      place: checkIn.place,
      note: checkIn.note,
      hasPhoto: checkIn.photoDocumentId !== null,
      ...placed(byCheckIn.get(checkIn.id)),
    });
  }
  for (const list of out.values()) list.sort((a, b) => a.at.localeCompare(b.at));
  return out;
}

/** Where one person punched and checked in on one day. */
export async function viewDayLocations(
  s: ScopedSession,
  input: { personId: string; date: string },
): Promise<PersonDayLocations> {
  const own = await isOwn(s, input.personId);
  let name: string;
  if (own) {
    if (!can(s, p['attendance.punch.self']) && !can(s, p['attendance.record.read']))
      throw new AccessDeniedError();
    const [row] = await s.tx
      .select({ name: people.fullName })
      .from(people)
      .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, input.personId)));
    name = row!.name;
  } else {
    if (!can(s, p['attendance.location.view'])) throw new AccessDeniedError();
    const [row] = await viewable(s, [input.personId]);
    if (!row) throw new NotFoundError();
    name = row.name;
    // Written before anything is read back, so the view is on record even if it then fails.
    await s.audit({
      action: 'attendance.location.view',
      entityType: AUDIT.locationView,
      entityId: input.personId,
      metadata: { personId: input.personId, date: input.date },
    });
  }
  const day = await dayContext(s, input.personId, input.date);
  const events = await eventsOf(s, input.date, new Map([[input.personId, day.window]]));
  return {
    person: { id: input.personId, name },
    date: input.date,
    own,
    events: events.get(input.personId) ?? [],
  };
}

/** The work locations a day can be looked at for. */
export async function locationSites(s: ScopedSession): Promise<{ id: string; name: string }[]> {
  if (!can(s, p['attendance.location.view'])) throw new AccessDeniedError();
  return s.tx
    .select({ id: locations.id, name: locations.name })
    .from(locations)
    .where(and(eq(locations.orgId, s.actor.orgId), eq(locations.active, true)))
    .orderBy(asc(locations.name), asc(locations.id));
}

/** People employed on the date, whatever their scope. */
async function employedOn(s: ScopedSession, date: string): Promise<string[]> {
  const rows = await s.tx
    .selectDistinct({ id: employments.personId })
    .from(employments)
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        lte(employments.startDate, date),
        or(isNull(employments.endDate), gte(employments.endDate, date)),
      ),
    );
  return rows.map((r) => r.id);
}

/**
 * A site's day: the people in the viewer's own scope whose work location it was, or who punched or
 * checked in against it, with where each of them did so.
 */
export async function viewSiteDay(
  s: ScopedSession,
  input: { siteId: string; date: string },
): Promise<SiteDayLocations> {
  if (!can(s, p['attendance.location.view'])) throw new AccessDeniedError();
  const [site] = await s.tx
    .select({ id: locations.id, name: locations.name })
    .from(locations)
    .where(and(eq(locations.orgId, s.actor.orgId), eq(locations.id, input.siteId)));
  if (!site) throw new NotFoundError();

  const inScope = await viewable(s, await employedOn(s, input.date));
  const ids = inScope.map((r) => r.id);
  const timeZone = await orgTimeZone(s);
  const directory = await loadDirectory(s, ids, addDays(input.date, -1), addDays(input.date, 1));
  const marked = new Set(
    ids.length === 0
      ? []
      : (
          await s.tx
            .selectDistinct({ personId: attendancePositions.personId })
            .from(attendancePositions)
            .where(
              and(
                eq(attendancePositions.orgId, s.actor.orgId),
                eq(attendancePositions.workDate, input.date),
                eq(attendancePositions.siteId, site.id),
                inArray(attendancePositions.personId, ids),
              ),
            )
        ).map((r) => r.personId),
  );
  const windows = new Map<string, Window>();
  for (const id of ids) {
    const seat = directory.seatOf(id, input.date);
    if (seat?.locationId !== site.id && !marked.has(id)) continue;
    const shiftOn = (date: string) => {
      const on = directory.seatOf(id, date);
      return on ? directory.rosterOf(id, on, date).shift : null;
    };
    windows.set(
      id,
      dayWindow({
        date: input.date,
        timeZone,
        shift: shiftOn(input.date),
        previousShift: shiftOn(addDays(input.date, -1)),
        nextShift: shiftOn(addDays(input.date, 1)),
      }),
    );
  }
  const events = await eventsOf(s, input.date, windows);
  const shown = inScope.filter((r) => (events.get(r.id)?.length ?? 0) > 0);
  for (const person of shown) {
    if (s.actor.userId !== null && person.userId === s.actor.userId) continue;
    await s.audit({
      action: 'attendance.location.view',
      entityType: AUDIT.locationView,
      entityId: person.id,
      metadata: { personId: person.id, date: input.date, siteId: site.id },
    });
  }
  return {
    site,
    date: input.date,
    people: shown.map((r) => ({
      person: { id: r.id, name: r.name },
      events: events.get(r.id)!,
    })),
  };
}

/**
 * People in the viewer's scope whose policy checks location today and who have not accepted the
 * notice in force. `refuse` means they cannot punch at an office or site until they do.
 */
export async function noticePending(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<{
  /** Null when no period is set: nothing is stored, and there is nothing to accept. */
  retentionDays: number | null;
  people: { personId: string; name: string; mode: 'flag' | 'refuse' }[];
}> {
  if (!can(s, p['attendance.location.view'])) throw new AccessDeniedError();
  const today = businessDate(await orgTimeZone(s), options.now ?? clockNow());
  const inScope = await viewable(s, await employedOn(s, today));
  const directory = await loadDirectory(
    s,
    inScope.map((r) => r.id),
    today,
    today,
  );
  const retentionDays = await retentionDaysOf(s);
  if (retentionDays === null) return { retentionDays, people: [] };
  const accepted = await acceptedAmong(
    s,
    inScope.map((r) => r.id),
    retentionDays,
  );
  const book = await policyBook(s);
  const out: { personId: string; name: string; mode: 'flag' | 'refuse' }[] = [];
  for (const person of inScope) {
    const seat = directory.seatOf(person.id, today);
    if (!seat || person.userId === null) continue;
    const mode = readGradePolicy(book, seat.gradeCode, today, seat.locationCode)?.capture
      .locationCheck;
    if ((mode !== 'flag' && mode !== 'refuse') || accepted.has(person.id)) continue;
    out.push({ personId: person.id, name: person.name, mode });
  }
  return { retentionDays, people: out };
}

/** A short-lived link to a check-in photo. A view of someone else's is audited. */
export async function viewCheckInPhoto(
  s: ScopedSession,
  checkInId: string,
): Promise<{ url: string; expiresInSeconds: number }> {
  const [row] = await s.tx
    .select({
      personId: attendanceCheckIns.personId,
      documentId: attendanceCheckIns.photoDocumentId,
      date: attendanceCheckIns.workDate,
    })
    .from(attendanceCheckIns)
    .where(and(eq(attendanceCheckIns.orgId, s.actor.orgId), eq(attendanceCheckIns.id, checkInId)));
  if (!row?.documentId) throw new NotFoundError();
  if (!(await isOwn(s, row.personId))) {
    if (!can(s, p['attendance.location.view'])) throw new NotFoundError();
    if ((await viewable(s, [row.personId])).length === 0) throw new NotFoundError();
    await s.audit({
      action: 'attendance.location.photo',
      entityType: AUDIT.locationView,
      entityId: checkInId,
      metadata: { personId: row.personId, date: row.date },
    });
  }
  const download = await requestDownload(trustedSession(s), row.documentId);
  return { url: download.url, expiresInSeconds: download.expiresInSeconds };
}

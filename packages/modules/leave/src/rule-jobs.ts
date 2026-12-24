import { and, desc, eq, gte, inArray, isNull, lte, or } from '@solarhr/db/orm';
import {
  attendanceLocations,
  employments,
  leaveAbsenceAlerts,
  leaveRequests,
  locations,
  orgs,
  people,
  type Database,
} from '@solarhr/db';
import {
  AccessDeniedError,
  distanceMeters,
  hasPermission,
  systemActor,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import { dailyRecords, loadDirectory } from '@solarhr/module-attendance';
import { now as clockNow } from './clock';
import { AUDIT } from './constants';
import { leaveEvents } from './events';
import { listLeaveTypes, typeIneligibility } from './leave-types';
import { postLedgerEntry } from './ledger';
import { notifyHr } from './notify-hr';
import { leavePermissions as p } from './permissions';
import { orgToday, personFacts, trustedSession } from './person';
import { absenceAlertsResource } from './resources';
import { baseLocationsOn, readLeaveSettings } from './settings';
import { proposeYearEnd } from './year-end';
import { absenceSpells, addDays, readTypeRules, rotationCycles, type DayMark } from './pure';

/*
 * The background work of the company's rules: site rotation blocks as cycles complete, telling HR of
 * absence without leave, and proposing the close of a leave year. Each is safe to run twice.
 */

/** How far back a posting is followed. */
const POSTING_DAYS = 730;
const ABSENCE_LOOKBACK_DAYS = 90;

interface Point {
  lat: number;
  lng: number;
}

/** A centre for each location that has one: attendance's boundary first, else its geofence. */
async function centres(t: ScopedSession): Promise<Map<string, Point>> {
  const rows = await t.tx
    .select({ id: locations.id, geofence: locations.geofence })
    .from(locations)
    .where(eq(locations.orgId, t.actor.orgId));
  const out = new Map<string, Point>();
  for (const row of rows) {
    const fence = row.geofence as
      { type: 'circle'; lat: number; lng: number } | { type: 'polygon'; points: Point[] } | null;
    if (!fence) continue;
    if (fence.type === 'circle') out.set(row.id, { lat: fence.lat, lng: fence.lng });
    else if (fence.points.length > 0) {
      const sum = fence.points.reduce((a, b) => ({ lat: a.lat + b.lat, lng: a.lng + b.lng }), {
        lat: 0,
        lng: 0,
      });
      out.set(row.id, { lat: sum.lat / fence.points.length, lng: sum.lng / fence.points.length });
    }
  }
  const boundaries = await t.tx
    .select()
    .from(attendanceLocations)
    .where(eq(attendanceLocations.orgId, t.actor.orgId));
  for (const b of boundaries) {
    out.set(b.locationId, { lat: Number(b.centreLat), lng: Number(b.centreLng) });
  }
  return out;
}

/** The daily records of a person over any length of range. */
async function recordsOver(t: ScopedSession, personId: string, from: string, to: string) {
  const out: Awaited<ReturnType<typeof dailyRecords>> = [];
  for (let start = from; start <= to; start = addDays(start, 365)) {
    const end = addDays(start, 364) < to ? addDays(start, 364) : to;
    out.push(...(await dailyRecords(t, { personIds: [personId], from: start, to: end })));
  }
  return out;
}

export interface PostingStatus {
  personId: string;
  personName: string;
  /** Why no rotation leave is earned although the person is at a project site. */
  missing: 'base' | 'coordinates';
}

/** People at project sites for whom the distance from base cannot be known. Needs `leave.balance.read`. */
export async function missingPostingData(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<PostingStatus[]> {
  if (!hasPermission(s.actor, p['leave.settings.manage'])) throw new AccessDeniedError();
  const t = trustedSession(s);
  const today = await orgToday(s, options.now ?? clockNow());
  const types = await listLeaveTypes(t, { asOf: today });
  if (!types.some((x) => readTypeRules(x.version?.rules).rotation)) return [];
  const sites = await t.tx
    .select({ id: locations.id })
    .from(locations)
    .where(and(eq(locations.orgId, s.actor.orgId), eq(locations.kind, 'project_site')));
  const siteIds = new Set(sites.map((x) => x.id));
  if (siteIds.size === 0) return [];
  const staff = await t.tx
    .selectDistinct({ id: people.id, name: people.fullName })
    .from(people)
    .innerJoin(employments, eq(employments.personId, people.id))
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        lte(employments.startDate, today),
        or(isNull(employments.endDate), gte(employments.endDate, today)),
      ),
    );
  const ids = staff.map((x) => x.id);
  const directory = await loadDirectory(t, ids, today, today);
  const bases = await baseLocationsOn(t, ids, today);
  const points = await centres(t);
  const out: PostingStatus[] = [];
  for (const person of staff) {
    const at = directory.seatOf(person.id, today)?.locationId;
    if (!at || !siteIds.has(at)) continue;
    const base = bases.get(person.id);
    if (!base) out.push({ personId: person.id, personName: person.name, missing: 'base' });
    else if (base.locationId !== at && (!points.has(at) || !points.has(base.locationId))) {
      out.push({ personId: person.id, personName: person.name, missing: 'coordinates' });
    }
  }
  return out.sort((a, b) => a.personName.localeCompare(b.personName));
}

/** Credits a block of rotation leave for every cycle completed at a distant site. */
export async function runRotationGrants(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<{ granted: number }> {
  if (!hasPermission(s.actor, p['leave.accrual.run'])) throw new AccessDeniedError();
  const t = trustedSession(s);
  const today = await orgToday(s, options.now ?? clockNow());
  const summary = { granted: 0 };
  const types = (await listLeaveTypes(t, { asOf: today })).filter(
    (x) => readTypeRules(x.version?.rules).rotation,
  );
  if (types.length === 0) return summary;
  const staff = await t.tx
    .selectDistinct({ id: employments.personId })
    .from(employments)
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        lte(employments.startDate, today),
        or(isNull(employments.endDate), gte(employments.endDate, today)),
      ),
    );
  const ids = staff.map((x) => x.id);
  const bases = await baseLocationsOn(t, ids, today);
  if (bases.size === 0) return summary;
  const points = await centres(t);
  const facts = await personFacts(t, [...bases.keys()], today);
  const directory = await loadDirectory(t, [...bases.keys()], addDays(today, -POSTING_DAYS), today);
  for (const [personId, base] of bases) {
    const earliest = addDays(today, -POSTING_DAYS);
    const from = base.effectiveFrom > earliest ? base.effectiveFrom : earliest;
    const upTo = addDays(today, -1);
    const home = points.get(base.locationId);
    if (from > upTo || !home) continue;
    const records = await recordsOver(t, personId, from, upTo);
    const away = new Set(
      records
        .filter((r) => r.status === 'absent' || r.status === 'on_leave')
        .map((r) => r.workDate),
    );
    const person = facts.get(personId);
    for (const type of types) {
      const rule = readTypeRules(type.version!.rules).rotation!;
      if (!person || typeIneligibility(type.version!, person)) continue;
      const atSite = (date: string): boolean => {
        const seat = directory.seatOf(personId, date);
        if (!seat?.locationId || seat.locationId === base.locationId || away.has(date))
          return false;
        const site = points.get(seat.locationId);
        return !!site && distanceMeters(home, site) > rule.distanceKm * 1000;
      };
      for (const cycle of rotationCycles({ from, upTo, cycleDays: rule.daysAtSite, atSite })) {
        const effectiveOn = addDays(cycle.to, 1);
        // A block does not add to the next: it lapses when the next could be earned.
        const expiresOn = addDays(cycle.to, rule.daysAtSite);
        if (expiresOn < today) continue;
        const seat = directory.seatOf(personId, cycle.to);
        const posted = await postLedgerEntry(t, {
          personId,
          leaveTypeId: type.id,
          kind: 'credit',
          milliDays: Math.round(rule.leaveDays * 1000),
          effectiveOn,
          expiresOn,
          sourceType: 'rotation',
          idempotencyKey: `rotation:${personId}:${type.id}:${cycle.from}`,
          explanation: [
            {
              code: 'rotation.earned',
              params: { from: cycle.from, to: cycle.to, expiresOn },
              versionIds: [],
            },
          ],
          legalEntityId: seat?.legalEntityId ?? null,
          departmentId: seat?.departmentId ?? null,
          createdBy: null,
        });
        if (!posted.duplicate) summary.granted += 1;
      }
    }
  }
  return summary;
}

/** Tells HR, once for each spell, of people absent without leave for so many working days. */
export async function runAbsenceAlerts(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<{ alerts: number }> {
  if (!hasPermission(s.actor, p['leave.lop.manage'])) throw new AccessDeniedError();
  const t = trustedSession(s);
  const today = await orgToday(s, options.now ?? clockNow());
  const settings = await readLeaveSettings(t);
  const summary = { alerts: 0 };
  const threshold = settings.absenceAlertDays;
  if (!threshold) return summary;
  const from = addDays(today, -ABSENCE_LOOKBACK_DAYS);
  const to = addDays(today, -1);
  const staff = await t.tx
    .selectDistinct({ id: people.id, name: people.fullName })
    .from(people)
    .innerJoin(employments, eq(employments.personId, people.id))
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        lte(employments.startDate, to),
        or(isNull(employments.endDate), gte(employments.endDate, today)),
      ),
    );
  if (staff.length === 0) return summary;
  const ids = staff.map((x) => x.id);
  const records = await dailyRecords(t, { personIds: ids, from, to });
  // Asking for leave is contact, whether or not it has been decided.
  const asked = await t.tx
    .select({
      personId: leaveRequests.personId,
      from: leaveRequests.fromDate,
      to: leaveRequests.toDate,
    })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.orgId, s.actor.orgId),
        inArray(leaveRequests.personId, ids),
        inArray(leaveRequests.status, ['pending', 'approved', 'sent_back']),
        gte(leaveRequests.toDate, from),
      ),
    );
  const directory = await loadDirectory(t, ids, today, today);
  for (const person of staff) {
    const mine = records.filter((r) => r.personId === person.id);
    const leave = asked.filter((r) => r.personId === person.id);
    const spells = absenceSpells(
      mine.map((r) => ({
        date: r.workDate,
        mark: (leave.some((l) => l.from <= r.workDate && l.to >= r.workDate)
          ? 'other'
          : r.status === 'absent'
            ? 'absent'
            : r.status === 'weekly_off' || r.status === 'holiday'
              ? 'off'
              : 'other') as DayMark,
      })),
      threshold,
    );
    for (const spell of spells) {
      const seat = directory.seatOf(person.id, today);
      const [added] = await t.tx
        .insert(leaveAbsenceAlerts)
        .values({
          orgId: s.actor.orgId,
          personId: person.id,
          fromDate: spell.from,
          toDate: spell.to,
          workingDays: spell.workingDays,
          legalEntityId: seat?.legalEntityId ?? null,
          departmentId: seat?.departmentId ?? null,
        })
        .onConflictDoNothing()
        .returning({ id: leaveAbsenceAlerts.id });
      if (!added) continue;
      summary.alerts += 1;
      await t.audit({
        action: 'leave.absence.alert',
        entityType: AUDIT.absence,
        entityId: added.id,
        metadata: { personId: person.id, from: spell.from, to: spell.to },
      });
      await notifyHr(t, {
        event: leaveEvents.absentWithoutLeave,
        vars: {
          name: person.name,
          from: spell.from,
          to: spell.to,
          days: String(spell.workingDays),
        },
        path: '/staff/leave/loss-of-pay',
        today,
      });
    }
  }
  return summary;
}

export interface AbsenceAlertView {
  id: string;
  personId: string;
  personName: string;
  fromDate: string;
  toDate: string;
  workingDays: number;
}

/** Spells HR has been told about, newest first. Needs `leave.lop.read`. */
export async function listAbsenceAlerts(s: ScopedSession): Promise<AbsenceAlertView[]> {
  const rows = await s.list(absenceAlertsResource, {
    orderBy: [desc(leaveAbsenceAlerts.fromDate)],
    limit: 200,
  });
  if (rows.length === 0) return [];
  const t = trustedSession(s);
  const names = await t.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        inArray(people.id, [...new Set(rows.map((r) => r.personId))]),
      ),
    );
  return rows.map((r) => ({
    id: r.id,
    personId: r.personId,
    personName: names.find((n) => n.id === r.personId)?.name ?? '',
    fromDate: r.fromDate,
    toDate: r.toDate,
    workingDays: r.workingDays,
  }));
}

export interface LeaveRulesJobResult {
  orgs: number;
  granted: number;
  alerts: number;
  proposals: number;
  errors: number;
}

/** Nightly: rotation blocks, absence alerts and the year-end proposal, organisation by organisation. */
export async function runLeaveRulesJob(
  db: Database,
  options: { now: Date },
): Promise<LeaveRulesJobResult> {
  const result: LeaveRulesJobResult = { orgs: 0, granted: 0, alerts: 0, proposals: 0, errors: 0 };
  for (const org of await db.select({ id: orgs.id }).from(orgs)) {
    result.orgs += 1;
    try {
      await withScope(db, systemActor(org.id), async (s) => {
        result.granted += (await runRotationGrants(s, options)).granted;
        result.alerts += (await runAbsenceAlerts(s, options)).alerts;
        const proposal = await proposeYearEnd(s, options);
        if (proposal.lines > 0) result.proposals += 1;
      });
    } catch {
      result.errors += 1;
    }
  }
  return result;
}

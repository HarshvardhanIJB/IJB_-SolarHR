import { and, eq, inArray } from '@solarhr/db/orm';
import { people } from '@solarhr/db';
import { getSubjectResolver, hasPermission, listInbox, type ScopedSession } from '@solarhr/core';
import { teamGrid, type TeamGrid } from '@solarhr/module-attendance';
import { teamCalendar } from '@solarhr/module-leave';
import { probationTracker } from '@solarhr/module-joining';
import { listDirectory } from '@solarhr/module-people';
import { myTeam, recentPeriods } from '@solarhr/module-period-close';
import { addDays, orgDay, settle } from './context';
import {
  countPresence,
  layoutCalendar,
  presenceOf,
  sortByPresence,
  type CalendarDay,
  type CalendarEntry,
  type Presence,
  type PresenceCounts,
  type VerifyCandidate,
  pickVerification,
} from './pure';

/*
 * The team space (ESS-02): the people who report to the signed-in person, read live from seats.
 * Who is in comes from attendance's own day records, leave and holidays from leave, joiners from
 * the directory at the access level the viewer holds, probation ends from joining; each read applies
 * its own scope, so a manager never sees pay or an identifier here (none of these reads carries one).
 */

export const CALENDAR_WEEKS = 6;

/** At most this many legal entities of the viewer's team are asked about (each answer reads a whole line). */
const TEAM_ENTITIES = 4;

export interface TeamMember {
  personId: string;
  name: string;
  title: string | null;
  department: string | null;
  employeeCode: string | null;
  presence: Presence;
  /** The leave type when on leave today. */
  leaveType: string | null;
  /** How much of the record the viewer may open: the manager's reduced set or the full one. */
  level: 'full' | 'basic';
}

export interface TeamWaiting {
  requestId: string;
  entityType: string;
  title: string;
  makerName: string | null;
  submittedAt: string;
  stepName: string;
}

export interface TeamVerification {
  periodId: string;
  from: string;
  to: string;
  cutOffDate: string;
  status: string;
  confirmed: number;
  stale: number;
  unconfirmed: number;
  total: number;
  /** Why the viewer cannot confirm yet, or null when they can. */
  blocked: string | null;
}

export interface TeamData {
  today: string;
  /** False when the viewer holds no attendance read for others: presence is then unknown. */
  hasAttendance: boolean;
  members: TeamMember[];
  counts: PresenceCounts;
  calendar: { from: string; to: string; days: CalendarDay[] };
  waiting: TeamWaiting[];
  verification: TeamVerification | null;
}

/** The people below the viewer in the reporting line (person ids), or none. */
export async function teamPersonIds(s: ScopedSession): Promise<string[]> {
  const ids = await getSubjectResolver().team({ db: s.tx, actor: s.actor });
  if (ids.length === 0) return [];
  const rows = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, [...ids])));
  return rows.map((row) => row.id);
}

export async function hasReports(s: ScopedSession): Promise<boolean> {
  return (await teamPersonIds(s)).length > 0;
}

function membersOf(
  roster: Awaited<ReturnType<typeof listDirectory>>,
  grid: TeamGrid | null,
  teamIds: ReadonlySet<string>,
  leaveToday: ReadonlyMap<string, string>,
  today: string,
): TeamMember[] {
  const cells = new Map((grid?.people ?? []).map((p) => [p.personId, p.cells[today]]));
  return sortByPresence(
    roster
      .filter((row) => teamIds.has(row.personId) && row.status !== 'exited')
      .map((row) => {
        const onLeave = leaveToday.get(row.personId) ?? null;
        const presence = grid ? presenceOf(cells.get(row.personId)) : 'unknown';
        return {
          personId: row.personId,
          name: row.fullName,
          title: row.title,
          department: row.department,
          employeeCode: row.employeeCode,
          presence: onLeave && presence === 'unknown' ? ('on_leave' as const) : presence,
          leaveType: onLeave,
          level: row.level,
        };
      }),
  );
}

export async function loadTeam(s: ScopedSession, options: { now?: Date } = {}): Promise<TeamData> {
  const day = await orgDay(s, options.now);
  const horizon = addDays(day.today, CALENDAR_WEEKS * 7 - 1);
  const teamIds = new Set(await teamPersonIds(s));
  const roster = await settle(() => listDirectory(s, { limit: 500 }));
  const grid = await settle(() =>
    teamGrid(s, { from: day.today, to: day.today }, { now: day.now }),
  );
  const calendar = await settle(() => teamCalendar(s, { from: day.today, to: horizon }));
  // Every probation not yet decided: which of them end inside the calendar is judged below against
  // the page's day, not by the tracker's own state, which follows the server's day.
  const probation = await settle(() =>
    probationTracker(s, { states: ['on_track', 'ending_soon', 'due', 'overdue'] }),
  );
  const inbox = await settle(() => listInbox(s, { limit: 500, at: day.now }));
  const periods = await settle(() => recentPeriods(s, { monthsBack: 2 }, { now: day.now }));
  const rosterRows = (roster ?? []).filter((row) => teamIds.has(row.personId));

  const leaveToday = new Map<string, string>();
  const entries: CalendarEntry[] = [];
  for (const e of calendar?.entries ?? []) {
    if (!teamIds.has(e.personId)) continue;
    entries.push({
      id: `leave:${e.requestId}`,
      kind: e.status === 'approved' ? 'leave' : 'leave_waiting',
      from: e.fromDate,
      to: e.toDate,
      title: e.personName,
      detail: e.typeName,
    });
    if (e.status === 'approved' && e.fromDate <= day.today && e.toDate >= day.today) {
      leaveToday.set(e.personId, e.typeName);
    }
  }
  for (const h of calendar?.holidays ?? []) {
    entries.push({
      id: `holiday:${h.id}`,
      kind: 'holiday',
      from: h.date,
      to: h.date,
      title: h.label,
    });
  }
  for (const row of rosterRows) {
    if (row.dateOfJoining && row.dateOfJoining >= day.today && row.dateOfJoining <= horizon) {
      entries.push({
        id: `joiner:${row.personId}`,
        kind: 'joiner',
        from: row.dateOfJoining,
        to: row.dateOfJoining,
        title: row.fullName,
        detail: row.title,
      });
    }
  }
  for (const item of probation?.items ?? []) {
    if (!teamIds.has(item.personId)) continue;
    if (item.endDate >= day.today && item.endDate <= horizon) {
      entries.push({
        id: `probation:${item.employmentId}`,
        kind: 'probation_end',
        from: item.endDate,
        to: item.endDate,
        title: item.name,
        detail: item.positionTitle,
      });
    }
  }

  const members = membersOf(rosterRows, grid, teamIds, leaveToday, day.today);
  const nameOf = new Map(rosterRows.map((r) => [r.personId, r.fullName]));

  // Work waiting for the viewer's decision that was raised by someone in the team.
  const makerUsers = inbox?.length
    ? await s.tx
        .select({ userId: people.userId, id: people.id })
        .from(people)
        .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, [...teamIds])))
    : [];
  const personOfUser = new Map(
    makerUsers.filter((r) => r.userId).map((r) => [r.userId as string, r.id]),
  );
  const waiting: TeamWaiting[] = (inbox ?? [])
    .filter((item) => personOfUser.has(item.makerId))
    .map((item) => ({
      requestId: item.requestId,
      entityType: item.entityType,
      title: item.title,
      makerName: nameOf.get(personOfUser.get(item.makerId)!) ?? null,
      submittedAt: item.submittedAt.toISOString(),
      stepName: item.stepName,
    }));

  // The verification of the viewer's own team: in each legal entity the team works in, the newest period
  // not yet closed that has begun on the page's day; the one that needs the viewer soonest is shown.
  const teamEntities = new Set(
    rosterRows.map((row) => row.legalEntityId).filter((id): id is string => id !== null),
  );
  const newest = new Map<string, NonNullable<typeof periods>['periods'][number]>();
  for (const p of periods?.periods ?? []) {
    // With no entity known for the team (a directory that shows none), the periods the viewer's own
    // access already limits to are all asked about.
    if (teamEntities.size > 0 && !teamEntities.has(p.legalEntityId)) continue;
    if (p.status === 'closed' || p.from > day.today) continue;
    if (!newest.has(p.legalEntityId)) newest.set(p.legalEntityId, p);
  }
  const candidates: VerifyCandidate[] = [];
  if (hasPermission(s.actor, 'period.verify.team')) {
    for (const p of [...newest.values()].slice(0, TEAM_ENTITIES)) {
      const view = await settle(() => myTeam(s, { periodId: p.id }, { now: day.now }));
      if (!view?.group) continue;
      candidates.push({
        periodId: p.id,
        legalEntityId: p.legalEntityId,
        from: p.from,
        to: p.to,
        cutOffDate: p.cutOffDate,
        status: p.status,
        group: view.group,
        blocked: view.blocked,
      });
    }
  }
  const chosen = pickVerification(candidates);
  const verification: TeamVerification | null = chosen
    ? {
        periodId: chosen.periodId,
        from: chosen.from,
        to: chosen.to,
        cutOffDate: chosen.cutOffDate,
        status: chosen.status,
        confirmed: chosen.group.confirmed,
        stale: chosen.group.stale,
        unconfirmed: chosen.group.unconfirmed,
        total: chosen.group.total,
        blocked: chosen.blocked,
      }
    : null;

  return {
    today: day.today,
    hasAttendance: grid !== null,
    members,
    counts: countPresence(members.map((m) => m.presence)),
    calendar: {
      from: day.today,
      to: horizon,
      days: layoutCalendar(entries, { from: day.today, to: horizon }),
    },
    waiting,
    verification,
  };
}

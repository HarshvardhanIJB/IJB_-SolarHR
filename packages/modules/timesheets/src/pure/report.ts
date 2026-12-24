/*
 * The productivity figures, from rows the caller was already allowed to read. Totals therefore
 * differ by viewer: nothing here widens what was passed in.
 */

export interface LoggedRow {
  personId: string;
  date: string;
  projectCode: string;
  minutes: number;
}

export interface PersonInfo {
  personId: string;
  name: string;
  /** The reporting manager's person id; null for no manager. */
  teamId: string | null;
  teamName: string | null;
}

export interface Bucket {
  key: string;
  name: string;
  minutes: number;
  people: number;
}

export interface UtilisationRow {
  key: string;
  name: string;
  loggedMinutes: number;
  availableMinutes: number;
  /** One decimal; null when nothing was available. */
  utilisation: number | null;
}

export function utilisationPercent(logged: number, available: number): number | null {
  return available > 0 ? Math.round((logged * 1000) / available) / 10 : null;
}

const byMinutes = <T extends { name: string }>(minutes: (row: T) => number) => {
  return (a: T, b: T) => minutes(b) - minutes(a) || a.name.localeCompare(b.name);
};

export function hoursByProject(
  rows: readonly LoggedRow[],
  names: ReadonlyMap<string, string>,
): Bucket[] {
  const buckets = new Map<string, { minutes: number; people: Set<string> }>();
  for (const row of rows) {
    const b = buckets.get(row.projectCode) ?? { minutes: 0, people: new Set<string>() };
    b.minutes += row.minutes;
    b.people.add(row.personId);
    buckets.set(row.projectCode, b);
  }
  return [...buckets]
    .map(([key, b]) => ({
      key,
      name: names.get(key) ?? key,
      minutes: b.minutes,
      people: b.people.size,
    }))
    .sort(byMinutes((r) => r.minutes));
}

/**
 * Logged ÷ available for groups of people. `available` is per person for the same dates; a person
 * with no rows still counts, so idle time shows.
 */
export function utilisationBy(
  people: readonly PersonInfo[],
  rows: readonly LoggedRow[],
  available: ReadonlyMap<string, number>,
  group: 'person' | 'team',
  noTeam = '',
): UtilisationRow[] {
  const logged = new Map<string, number>();
  for (const row of rows) logged.set(row.personId, (logged.get(row.personId) ?? 0) + row.minutes);
  const groups = new Map<string, { name: string; logged: number; available: number }>();
  for (const person of people) {
    const key = group === 'person' ? person.personId : (person.teamId ?? '');
    const name = group === 'person' ? person.name : (person.teamName ?? noTeam);
    const g = groups.get(key) ?? { name, logged: 0, available: 0 };
    g.logged += logged.get(person.personId) ?? 0;
    g.available += available.get(person.personId) ?? 0;
    groups.set(key, g);
  }
  return [...groups]
    .map(([key, g]) => ({
      key,
      name: g.name,
      loggedMinutes: g.logged,
      availableMinutes: g.available,
      utilisation: utilisationPercent(g.logged, g.available),
    }))
    .sort(byMinutes((r) => r.loggedMinutes));
}

export function totalUtilisation(rows: readonly UtilisationRow[]) {
  const logged = rows.reduce((sum, r) => sum + r.loggedMinutes, 0);
  const available = rows.reduce((sum, r) => sum + r.availableMinutes, 0);
  return {
    loggedMinutes: logged,
    availableMinutes: available,
    utilisation: utilisationPercent(logged, available),
  };
}

export interface AttendanceRow {
  personId: string;
  date: string;
  status: string;
  workedMinutes: number;
  late: boolean;
}

export interface TrendRow {
  teamId: string;
  teamName: string;
  weekFrom: string;
  presentDays: number;
  leaveDays: number;
  absentDays: number;
  lateDays: number;
  /** Average of the worked minutes of the days present; null with none. */
  averageWorkedMinutes: number | null;
}

const PRESENT = new Set(['present', 'work_from_home', 'on_duty']);

/** Attendance per team and week. A half day counts half present and, when unexplained, half absent. */
export function attendanceTrends(
  people: readonly PersonInfo[],
  records: readonly AttendanceRow[],
  weekStartOf: (date: string) => string,
  noTeam = '',
): TrendRow[] {
  const teamOf = new Map(
    people.map((p) => [p.personId, { id: p.teamId ?? '', name: p.teamName ?? noTeam }]),
  );
  type Acc = Omit<TrendRow, 'averageWorkedMinutes'> & { worked: number; workedDays: number };
  const rows = new Map<string, Acc>();
  for (const r of records) {
    const team = teamOf.get(r.personId);
    if (!team) continue;
    const weekFrom = weekStartOf(r.date);
    const key = `${team.id}|${weekFrom}`;
    const acc =
      rows.get(key) ??
      ({
        teamId: team.id,
        teamName: team.name,
        weekFrom,
        presentDays: 0,
        leaveDays: 0,
        absentDays: 0,
        lateDays: 0,
        worked: 0,
        workedDays: 0,
      } satisfies Acc);
    rows.set(key, acc);
    if (PRESENT.has(r.status)) acc.presentDays += 1;
    else if (r.status === 'half_day') {
      acc.presentDays += 0.5;
      acc.absentDays += 0.5;
    } else if (r.status === 'on_leave') acc.leaveDays += 1;
    else if (r.status === 'absent') acc.absentDays += 1;
    if (r.late) acc.lateDays += 1;
    if (r.workedMinutes > 0 && (PRESENT.has(r.status) || r.status === 'half_day')) {
      acc.worked += r.workedMinutes;
      acc.workedDays += 1;
    }
  }
  return [...rows.values()]
    .map(({ worked, workedDays, ...row }) => ({
      ...row,
      averageWorkedMinutes: workedDays > 0 ? Math.round(worked / workedDays) : null,
    }))
    .sort((a, b) => a.teamName.localeCompare(b.teamName) || a.weekFrom.localeCompare(b.weekFrom));
}

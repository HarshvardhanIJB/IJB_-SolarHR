import { and, asc, eq, gte, inArray, lte, sql } from '@solarhr/db/orm';
import {
  timesheetEntries,
  timesheetProjectTasks,
  timesheetVersions,
  timesheetWeeks,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ValidationError,
  hasPermission,
  type ScopedSession,
} from '@solarhr/core';
import { exportRecords, type CellValue, type ImportSpec } from '@solarhr/core/excel';
import { dailyRecords } from '@solarhr/module-attendance';
import { closedDatesOf } from '@solarhr/module-period-close';
import { loadSummaries, personCondition, type PersonSummary } from '@solarhr/module-people';
import { now as clockNow } from './clock';
import { MAX_REPORT_DAYS } from './constants';
import { loadDays, orgSettings, today as orgToday, type PersonDay } from './context';
import { timesheetPermissions as p, type TimesheetPermission } from './permissions';
import { allProjects } from './projects';
import {
  addDays,
  attendanceTrends,
  availableMinutes,
  datesIn,
  decimalHours,
  hoursByProject,
  isClosedWeek,
  isDate,
  totalUtilisation,
  utilisationBy,
  weekRange,
  type Bucket,
  type DateRange,
  type LoggedRow,
  type PersonInfo,
  type TrendRow,
  type UtilisationRow,
} from './pure';

/*
 * Where the hours went. Only approved hours are counted; hours waiting for approval are shown
 * apart. Every figure is computed from the people the reader's scope holds, so totals differ by
 * reader.
 */

export interface ReportInput {
  from?: string | undefined;
  to?: string | undefined;
}

export interface Productivity {
  from: string;
  to: string;
  today: string;
  people: number;
  total: { loggedMinutes: number; availableMinutes: number; utilisation: number | null };
  waitingMinutes: number;
  /** Finished weeks that attendance closed before they were sent (or whose hours were refused). */
  notSubmitted: { personId: string; name: string; weekFrom: string; typedMinutes: number }[];
  projects: Bucket[];
  teams: UtilisationRow[];
  persons: UtilisationRow[];
  trends: TrendRow[];
}

/** The last four complete weeks by default. */
async function rangeOf(s: ScopedSession, input: ReportInput, at: Date) {
  const today = await orgToday(s, at);
  const settings = await orgSettings(s);
  const thisWeek = weekRange(today, settings.weekStartDay);
  const from = input.from ?? addDays(thisWeek.from, -28);
  const to = input.to ?? addDays(thisWeek.from, -1);
  if (!isDate(from) || !isDate(to) || to < from) {
    throw new ValidationError('errors.timesheets.badDate');
  }
  if (datesIn({ from, to }).length > MAX_REPORT_DAYS) {
    throw new ValidationError('errors.timesheets.rangeTooLong');
  }
  return { range: { from, to }, today, weekStartDay: settings.weekStartDay };
}

type EntryRow = {
  personId: string;
  date: string;
  projectCode: string;
  task: string | null;
  minutes: number;
  note: string | null;
  version: number;
  approved: boolean;
};

/** The approved and the waiting lines of the given people between two dates. */
async function entriesOf(
  s: ScopedSession,
  ids: readonly string[],
  range: DateRange,
): Promise<EntryRow[]> {
  if (ids.length === 0) return [];
  const rows = await s.tx
    .select({
      e: timesheetEntries,
      task: timesheetProjectTasks.name,
      version: timesheetVersions.version,
      status: timesheetVersions.status,
    })
    .from(timesheetEntries)
    .innerJoin(timesheetVersions, eq(timesheetVersions.id, timesheetEntries.versionId))
    .leftJoin(timesheetProjectTasks, eq(timesheetProjectTasks.id, timesheetEntries.taskId))
    .where(
      and(
        eq(timesheetEntries.orgId, s.actor.orgId),
        inArray(timesheetEntries.personId, [...ids]),
        inArray(timesheetVersions.status, ['approved', 'submitted']),
        eq(timesheetEntries.leftOut, false),
        gte(timesheetEntries.workDate, range.from),
        lte(timesheetEntries.workDate, range.to),
      ),
    )
    .orderBy(asc(timesheetEntries.workDate), asc(timesheetEntries.projectCode));
  return rows.map(({ e, task, version, status }) => ({
    personId: e.personId,
    date: e.workDate,
    projectCode: e.projectCode,
    task,
    minutes: e.minutes,
    note: e.note,
    version,
    approved: status === 'approved',
  }));
}

/** Weeks of the range that have a version waiting on top of an approved one must not count twice. */
async function approvedWeekKeys(
  s: ScopedSession,
  ids: readonly string[],
  range: DateRange,
): Promise<{ personId: string; from: string; to: string }[]> {
  if (ids.length === 0) return [];
  const rows = await s.tx
    .select()
    .from(timesheetWeeks)
    .where(
      and(
        eq(timesheetWeeks.orgId, s.actor.orgId),
        inArray(timesheetWeeks.personId, [...ids]),
        lte(timesheetWeeks.weekStart, range.to),
        gte(timesheetWeeks.weekEnd, range.from),
      ),
    );
  return rows
    .filter((w) => w.approvedVersion !== null)
    .map((w) => ({ personId: w.personId, from: w.weekStart, to: w.weekEnd }));
}

async function closedUnsent(
  s: ScopedSession,
  members: readonly PersonSummary[],
  range: DateRange,
  today: string,
  weekStartDay: number,
): Promise<Productivity['notSubmitted']> {
  const weeks: DateRange[] = [];
  for (
    let week = weekRange(range.from, weekStartDay);
    week.from <= range.to && week.to < today;
    week = weekRange(addDays(week.to, 1), weekStartDay)
  ) {
    weeks.push(week);
  }
  if (members.length === 0) return [];
  const out: Productivity['notSubmitted'] = await leftOutHours(s, members, range, weekStartDay);
  if (weeks.length === 0) return out;
  const ids = members.map((m) => m.personId);
  const rows = await s.tx
    .select({
      week: timesheetWeeks,
      // Everything typed: every line of the version, and what was typed on closed days and set
      // aside. The version's total counts only what can still be approved.
      typed: sql<number>`((
        select coalesce(sum(e.minutes), 0) from timesheet_entries e
         where e.version_id = ${timesheetVersions.id}
      ) + (
        select coalesce(sum((u ->> 'minutes')::int), 0)
          from jsonb_array_elements(coalesce(${timesheetVersions.sent} -> 'unsent', '[]'::jsonb)) u
      ))::int`,
    })
    .from(timesheetWeeks)
    .innerJoin(
      timesheetVersions,
      and(
        eq(timesheetVersions.weekId, timesheetWeeks.id),
        eq(timesheetVersions.version, timesheetWeeks.currentVersion),
      ),
    )
    .where(
      and(
        eq(timesheetWeeks.orgId, s.actor.orgId),
        inArray(timesheetWeeks.personId, ids),
        lte(timesheetWeeks.weekStart, weeks[weeks.length - 1]!.from),
        gte(timesheetWeeks.weekStart, weeks[0]!.from),
      ),
    );
  const stored = new Map(rows.map((r) => [`${r.week.personId}|${r.week.weekStart}`, r]));
  const span = { from: weeks[0]!.from, to: weeks[weeks.length - 1]!.to };
  const days = await loadDays(s, ids, span);
  const closed = await closedDatesOf(s, { personIds: ids, ...span });
  for (const member of members) {
    for (const week of weeks) {
      const row = stored.get(`${member.personId}|${week.from}`);
      if (row && (row.week.approvedVersion !== null || row.week.status === 'submitted')) continue;
      const dates = datesIn(week);
      const asked = (days.get(member.personId) ?? []).some(
        (d) => dates.includes(d.date) && d.asked && availableMinutes(d) > 0,
      );
      if (!row && !asked) continue;
      if (!isClosedWeek(dates, closed.get(member.personId) ?? new Set())) continue;
      out.push({
        personId: member.personId,
        name: member.fullName,
        weekFrom: week.from,
        typedMinutes: row?.typed ?? 0,
      });
    }
  }
  return out.sort((a, b) => `${a.name}|${a.weekFrom}`.localeCompare(`${b.name}|${b.weekFrom}`));
}

/** Hours of closed days that were left behind when the rest of their week was sent. */
async function leftOutHours(
  s: ScopedSession,
  members: readonly PersonSummary[],
  range: DateRange,
  weekStartDay: number,
): Promise<Productivity['notSubmitted']> {
  const rows = await s.tx
    .select({ e: timesheetEntries })
    .from(timesheetEntries)
    .innerJoin(timesheetVersions, eq(timesheetVersions.id, timesheetEntries.versionId))
    .innerJoin(timesheetWeeks, eq(timesheetWeeks.id, timesheetVersions.weekId))
    .where(
      and(
        eq(timesheetEntries.orgId, s.actor.orgId),
        inArray(
          timesheetEntries.personId,
          members.map((m) => m.personId),
        ),
        eq(timesheetEntries.leftOut, true),
        // Once, from the version that counts: a correction carries the same marks while it waits.
        eq(
          timesheetVersions.version,
          sql`coalesce(${timesheetWeeks.approvedVersion}, ${timesheetWeeks.currentVersion})`,
        ),
        inArray(timesheetVersions.status, ['approved', 'submitted']),
        gte(timesheetEntries.workDate, range.from),
        lte(timesheetEntries.workDate, range.to),
      ),
    );
  // Hours typed on top of what was sent, on a day since closed: set aside on the version, not a line.
  const aside = await s.tx
    .select({ personId: timesheetVersions.personId, sent: timesheetVersions.sent })
    .from(timesheetVersions)
    .innerJoin(timesheetWeeks, eq(timesheetWeeks.id, timesheetVersions.weekId))
    .where(
      and(
        eq(timesheetVersions.orgId, s.actor.orgId),
        inArray(
          timesheetVersions.personId,
          members.map((m) => m.personId),
        ),
        eq(
          timesheetVersions.version,
          sql`coalesce(${timesheetWeeks.approvedVersion}, ${timesheetWeeks.currentVersion})`,
        ),
        inArray(timesheetVersions.status, ['approved', 'submitted']),
        lte(timesheetWeeks.weekStart, range.to),
        gte(timesheetWeeks.weekEnd, range.from),
        sql`jsonb_array_length(coalesce(${timesheetVersions.sent} -> 'unsent', '[]'::jsonb)) > 0`,
      ),
    );
  const lines = [
    ...rows.map(({ e }) => ({ personId: e.personId, date: e.workDate, minutes: e.minutes })),
    ...aside.flatMap((v) =>
      (v.sent?.unsent ?? [])
        .filter((e) => e.date >= range.from && e.date <= range.to)
        .map((e) => ({ personId: v.personId, date: e.date, minutes: e.minutes })),
    ),
  ];
  const names = new Map(members.map((m) => [m.personId, m.fullName]));
  const sums = new Map<string, Productivity['notSubmitted'][number]>();
  for (const e of lines) {
    const weekFrom = weekRange(e.date, weekStartDay).from;
    const key = `${e.personId}|${weekFrom}`;
    const row = sums.get(key) ?? {
      personId: e.personId,
      name: names.get(e.personId) ?? '',
      weekFrom,
      typedMinutes: 0,
    };
    row.typedMinutes += e.minutes;
    sums.set(key, row);
  }
  return [...sums.values()];
}

async function gather(
  s: ScopedSession,
  permission: TimesheetPermission,
  input: ReportInput,
  at: Date,
) {
  if (!hasPermission(s.actor, p[permission])) throw new AccessDeniedError();
  const { range, today, weekStartDay } = await rangeOf(s, input, at);
  const summaries = await loadSummaries(s, await personCondition(s, p[permission]));
  const allIds = summaries.map((x) => x.personId);
  const entries = await entriesOf(s, allIds, range);
  // Available time runs only up to today, on the days the setting asks for a timesheet.
  const until = range.to < today ? range.to : today;
  const days =
    until >= range.from
      ? await loadDays(s, allIds, { from: range.from, to: until })
      : new Map<string, PersonDay[]>();
  // Who is in the denominator: the days a person is asked to fill a timesheet, and any other day
  // with approved hours. Hours still waiting add nothing to either side.
  const approvedOnes = entries.filter((e) => e.approved);
  const logged = new Set(approvedOnes.map((e) => `${e.personId}|${e.date}`));
  const available = new Map<string, number>();
  for (const [personId, list] of days) {
    available.set(
      personId,
      list
        .filter((d) => d.asked || logged.has(`${personId}|${d.date}`))
        .reduce((sum, d) => sum + availableMinutes(d), 0),
    );
  }
  const withData = new Set(approvedOnes.map((e) => e.personId));
  const members = summaries.filter(
    (x) => withData.has(x.personId) || (days.get(x.personId) ?? []).some((d) => d.asked),
  );
  return { range, today, weekStartDay, entries, available, members };
}

const infoOf = (x: PersonSummary): PersonInfo => ({
  personId: x.personId,
  name: x.fullName,
  teamId: x.managerPersonId,
  teamName: x.managerName,
});

export async function productivity(
  s: ScopedSession,
  input: ReportInput = {},
  options: { now?: Date } = {},
): Promise<Productivity> {
  const at = options.now ?? clockNow();
  const { range, today, weekStartDay, entries, available, members } = await gather(
    s,
    'timesheets.report.read',
    input,
    at,
  );
  const ids = members.map((m) => m.personId);
  const approvedWeeks = await approvedWeekKeys(s, ids, range);
  const approved: LoggedRow[] = entries.filter((e) => e.approved);
  // A correction of an approved week is not new hours, so it is not counted as waiting.
  const waiting = entries.filter(
    (e) =>
      !e.approved &&
      !approvedWeeks.some((w) => w.personId === e.personId && w.from <= e.date && w.to >= e.date),
  );
  const names = new Map((await allProjects(s)).map((x) => [x.code, x.name]));
  const persons = members.map(infoOf);
  const byPerson = utilisationBy(persons, approved, available, 'person');
  const yesterday = addDays(today, -1);
  const over = range.to < yesterday ? range.to : yesterday;
  const records =
    hasPermission(s.actor, 'attendance.record.read') && ids.length > 0 && over >= range.from
      ? await dailyRecords(s, { personIds: ids, from: range.from, to: over })
      : [];
  return {
    from: range.from,
    to: range.to,
    today,
    people: members.length,
    total: totalUtilisation(byPerson),
    waitingMinutes: waiting.reduce((sum, e) => sum + e.minutes, 0),
    notSubmitted: await closedUnsent(s, members, range, today, weekStartDay),
    projects: hoursByProject(approved, names),
    teams: utilisationBy(persons, approved, available, 'team'),
    persons: byPerson,
    trends: attendanceTrends(
      persons,
      records.map((r) => ({
        personId: r.personId,
        date: r.workDate,
        status: r.status,
        workedMinutes: r.workedMinutes,
        late: r.flags.includes('late'),
      })),
      (date) => weekRange(date, weekStartDay).from,
    ),
  };
}

/* Export only. The sheet holds what the reader's scope holds: approved hours, line by line. */
function exportSpec(rows: Record<string, CellValue>[]): ImportSpec {
  return {
    key: 'timesheets.hours',
    version: 1,
    title: 'Timesheet hours',
    sheetName: 'Hours',
    permissions: {
      import: 'timesheets.export.read',
      export: p['timesheets.export.read'],
    },
    columns: [
      { key: 'code', header: 'Employee code', type: 'text', example: 'E0001' },
      {
        key: 'name',
        header: 'Name',
        type: 'text',
        example: 'Demo Person',
        allowFormulaChars: false,
      },
      { key: 'department', header: 'Department', type: 'text', example: 'Projects' },
      { key: 'date', header: 'Date', type: 'date', example: '2026-12-07' },
      { key: 'projectCode', header: 'Project code', type: 'text', example: 'SITE-ALPHA' },
      { key: 'project', header: 'Project', type: 'text', example: 'Demo Site Alpha' },
      { key: 'task', header: 'Task', type: 'text', example: 'Installation' },
      { key: 'hours', header: 'Hours', type: 'decimal', example: 7.5 },
      { key: 'note', header: 'Note', type: 'text', example: 'Array wiring' },
    ],
    commit: async () => {
      throw new Error('This sheet is export only');
    },
    exportRows: async () => rows,
  };
}

export async function exportHours(
  s: ScopedSession,
  input: ReportInput = {},
  options: { now?: Date } = {},
): Promise<{ fileName: string; base64: string; rows: number }> {
  const at = options.now ?? clockNow();
  const { range, entries, members } = await gather(s, 'timesheets.export.read', input, at);
  const who = new Map(members.map((m) => [m.personId, m]));
  const names = new Map((await allProjects(s)).map((x) => [x.code, x.name]));
  const rows = entries
    .filter((e) => e.approved && who.has(e.personId))
    .map((e): Record<string, CellValue> => {
      const person = who.get(e.personId)!;
      return {
        code: person.employeeCode ?? undefined,
        name: person.fullName,
        department: person.department ?? undefined,
        date: e.date,
        projectCode: e.projectCode,
        project: names.get(e.projectCode) ?? e.projectCode,
        task: e.task ?? undefined,
        hours: decimalHours(e.minutes),
        note: e.note ?? undefined,
      };
    })
    .sort((a, b) => `${a.name}|${a.date}`.localeCompare(`${b.name}|${b.date}`));
  const out = await exportRecords(s, exportSpec(rows));
  return {
    fileName: `timesheet-hours-${range.from}-to-${range.to}.xlsx`,
    base64: out.bytes.toString('base64'),
    rows: out.rows,
  };
}

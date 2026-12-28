import { and, asc, desc, eq, gte, inArray, isNotNull, lte, ne, sql } from '@solarhr/db/orm';
import {
  people,
  timesheetBreaks,
  timesheetEntries,
  timesheetVersions,
  timesheetWeeks,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  getVisibleRequest,
  hasPermission,
  listInbox,
  resubmitRequest,
  submitForApproval,
  withdrawRequest,
  type ScopedSession,
} from '@solarhr/core';
import { dailyRecords, ownPerson } from '@solarhr/module-attendance';
import { closedDatesOf } from '@solarhr/module-period-close';
import { personCondition } from '@solarhr/module-people';
import { now as clockNow } from './clock';
import { AUDIT, WEEK_ENTITY } from './constants';
import {
  loadDays,
  lockGrid,
  orgSettings,
  seatLine,
  today as orgToday,
  type PersonDay,
} from './context';
import { timesheetPermissions as p } from './permissions';
import { allProjects, canLog, type ProjectView } from './projects';
import {
  addDays,
  availableMinutes,
  compareWithAttendance,
  datesIn,
  dayKind,
  isClosedWeek,
  isDate,
  isNotSubmitted,
  oneLineEach,
  sameCounted,
  sameDay,
  unsentHours,
  validateWeek,
  weekRange,
  type AttendanceCheck,
  type BreakInput,
  type DateRange,
  type DayKind,
  type EntryInput,
  type LeavePortion,
} from './pure';

/*
 * The week. A person's hours are written into the current version while it is a draft or was sent
 * back; submitting hands that version to the approval engine; an approved week changes only by a
 * further version that is approved in its turn. Days in a closed attendance period never change.
 */

export type WeekRow = typeof timesheetWeeks.$inferSelect;
export type VersionRow = typeof timesheetVersions.$inferSelect;
export type WeekStatus =
  | 'not_started'
  | 'draft'
  | 'submitted'
  | 'sent_back'
  | 'rejected'
  | 'approved'
  /** Attendance closed before it was sent. */
  | 'not_submitted';

const EDITABLE = new Set(['draft', 'sent_back']);
const REASON_MIN = 5;
const REASON_MAX = 500;

type Lines = { entries: StoredEntry[]; breaks: BreakInput[] };

/** `lines` with the given days taken from `source` instead. */
function withDays(lines: Lines, source: Lines, days: ReadonlySet<string>): Lines {
  const merge = <T extends { date: string }>(own: T[], other: T[]) => [
    ...own.filter((l) => !days.has(l.date)),
    ...other.filter((l) => days.has(l.date)),
  ];
  return {
    entries: merge(lines.entries, source.entries),
    breaks: merge(lines.breaks, source.breaks),
  };
}

/**
 * What a sent-back first version had sent. On a day that has closed since, this stands: what was
 * submitted before a day closed stays submitted.
 */
const sentOf = (version: VersionRow | null, approvedVersion: number | null): Lines | null =>
  version && version.status === 'sent_back' && approvedVersion === null ? version.sent : null;

/** Hours a version has set aside: typed, never sent, their day now closed. */
const setAside = (version: VersionRow | null): StoredEntry[] => version?.sent?.unsent ?? [];

/**
 * The lines of a version as they stand: a sent-back week's closed days as sent, and beside them
 * the hours typed there that were never sent.
 */
function standingLines(
  version: VersionRow | null,
  approvedVersion: number | null,
  written: Lines,
  locked: ReadonlySet<string>,
): { lines: Lines; unsent: StoredEntry[] } {
  const sent = sentOf(version, approvedVersion);
  if (!sent) return { lines: written, unsent: setAside(version) };
  return {
    lines: withDays(written, sent, locked),
    unsent: unsentHours(written.entries, sent.entries, locked, setAside(version)),
  };
}

/** A stored line. `leftOut`: its day closed before it was sent, so it counts nowhere. */
export type StoredEntry = EntryInput & { leftOut: boolean };

const sumCounted = (entries: readonly StoredEntry[]) =>
  entries.filter((e) => !e.leftOut).reduce((sum, e) => sum + e.minutes, 0);

export interface WeekDayView {
  date: string;
  kind: DayKind;
  holiday: string | null;
  leave: LeavePortion | null;
  availableMinutes: number;
  /** Attendance's worked minutes; null when there is nothing to compare with. */
  workedMinutes: number | null;
  loggedMinutes: number;
  /** Hours on a day that closed before they were sent: "not submitted, period closed". */
  leftOutMinutes: number;
  breakMinutes: number;
  check: AttendanceCheck;
  /** In a closed attendance period: never changed. */
  locked: boolean;
  editable: boolean;
}

export interface WeekProject {
  code: string;
  name: string;
  tasks: { id: string; name: string; active: boolean }[];
  /** Dates of the week on which this person may log to it. */
  dates: string[];
}

export interface WeekHistory {
  version: number;
  status: string;
  submittedOn: string | null;
  totalMinutes: number;
  correctionReason: string | null;
  decisionComment: string | null;
}

export interface WeekView {
  weekId: string | null;
  personId: string;
  personName: string;
  from: string;
  to: string;
  today: string;
  status: WeekStatus;
  version: number;
  approvedVersion: number | null;
  correctionReason: string | null;
  decisionComment: string | null;
  approvalRequestId: string | null;
  submittedOn: string | null;
  days: WeekDayView[];
  entries: StoredEntry[];
  breaks: BreakInput[];
  /** While a correction is open or waiting: what the approved version holds. */
  approved: { entries: StoredEntry[]; breaks: BreakInput[] } | null;
  projects: WeekProject[];
  history: WeekHistory[];
  totals: { loggedMinutes: number; availableMinutes: number; workedMinutes: number };
  toleranceMinutes: number;
  maxDayMinutes: number;
  canEdit: boolean;
  canSubmit: boolean;
  canCorrect: boolean;
  /** Every day is in a closed attendance period: nothing can be changed any more. */
  closed: boolean;
  /** A waiting correction changes a closed day: it can only be rejected. */
  approvalBlocked: boolean;
  /** A correction was not sent before attendance closed: the approved hours stand. */
  correctionLapsed: boolean;
  /** Why the latest correction was refused, while the approved week stands. */
  refusedReason: string | null;
}

const lockPerson = (s: ScopedSession, personId: string) =>
  s.tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`timesheets:${s.actor.orgId}:${personId}`}, 0))`,
  );

/**
 * The week's row, held: a decision being made on it is waited for, and what is read next is what it
 * left. Every write and every decision takes the week before its version.
 */
async function holdWeek(s: ScopedSession, weekId: string): Promise<WeekRow> {
  const [week] = await s.tx
    .select()
    .from(timesheetWeeks)
    .where(and(eq(timesheetWeeks.orgId, s.actor.orgId), eq(timesheetWeeks.id, weekId)))
    .for('update');
  return week!;
}

async function weeksNear(s: ScopedSession, personId: string, date: string): Promise<WeekRow[]> {
  return s.tx
    .select()
    .from(timesheetWeeks)
    .where(
      and(
        eq(timesheetWeeks.orgId, s.actor.orgId),
        eq(timesheetWeeks.personId, personId),
        gte(timesheetWeeks.weekStart, addDays(date, -14)),
        lte(timesheetWeeks.weekStart, addDays(date, 14)),
      ),
    );
}

async function locate(
  s: ScopedSession,
  personId: string,
  date: string,
): Promise<{ range: DateRange; week: WeekRow | null }> {
  if (!isDate(date)) throw new ValidationError('errors.timesheets.badDate');
  const settings = await orgSettings(s);
  const rows = await weeksNear(s, personId, date);
  const range = weekRange(
    date,
    settings.weekStartDay,
    rows.map((w) => ({ from: w.weekStart, to: w.weekEnd })),
  );
  return { range, week: rows.find((w) => w.weekStart === range.from) ?? null };
}

async function versionsOf(s: ScopedSession, weekId: string): Promise<VersionRow[]> {
  return s.tx
    .select()
    .from(timesheetVersions)
    .where(and(eq(timesheetVersions.orgId, s.actor.orgId), eq(timesheetVersions.weekId, weekId)))
    .orderBy(desc(timesheetVersions.version));
}

export async function linesOf(
  s: ScopedSession,
  versionId: string,
): Promise<{ entries: StoredEntry[]; breaks: BreakInput[] }> {
  const entries = await s.tx
    .select()
    .from(timesheetEntries)
    .where(
      and(eq(timesheetEntries.orgId, s.actor.orgId), eq(timesheetEntries.versionId, versionId)),
    )
    .orderBy(asc(timesheetEntries.workDate), asc(timesheetEntries.projectCode));
  const breaks = await s.tx
    .select()
    .from(timesheetBreaks)
    .where(and(eq(timesheetBreaks.orgId, s.actor.orgId), eq(timesheetBreaks.versionId, versionId)))
    .orderBy(asc(timesheetBreaks.workDate));
  return {
    entries: entries.map((e) => ({
      date: e.workDate,
      projectCode: e.projectCode,
      taskId: e.taskId,
      minutes: e.minutes,
      note: e.note,
      leftOut: e.leftOut,
    })),
    breaks: breaks.map((b) => ({ date: b.workDate, minutes: b.minutes })),
  };
}

/**
 * The closed days among the dates of a week. A write passes `hold`, so a period close under way is
 * waited for and none can commit between this check and the write.
 */
export async function lockedDates(
  s: ScopedSession,
  personId: string,
  dates: readonly string[],
  options: { hold?: boolean } = {},
): Promise<Set<string>> {
  if (dates.length === 0) return new Set();
  const closed = await closedDatesOf(s, {
    personIds: [personId],
    from: dates[0]!,
    to: dates[dates.length - 1]!,
    ...(options.hold ? { hold: true } : {}),
  });
  return closed.get(personId) ?? new Set();
}

/** Attendance's worked minutes per date, for those days that are over. */
async function workedByDate(s: ScopedSession, personId: string, range: DateRange, today: string) {
  const out = new Map<string, number>();
  if (!hasPermission(s.actor, 'attendance.record.read')) return out;
  const records = await dailyRecords(s, { personIds: [personId], from: range.from, to: range.to });
  for (const r of records) {
    if (r.workDate < today || (r.workDate === today && r.lastOutAt)) {
      out.set(r.workDate, r.workedMinutes);
    }
  }
  return out;
}

async function lineOn(s: ScopedSession, days: readonly PersonDay[]): Promise<string[]> {
  const seat = days.filter((d) => d.seat).at(-1)?.seat;
  return seat ? seatLine(s, seat.positionId, days.filter((d) => d.seat).at(-1)!.date) : [];
}

function weekProjects(
  projects: readonly ProjectView[],
  dates: readonly string[],
  line: readonly string[],
  used: ReadonlySet<string>,
): WeekProject[] {
  return projects
    .map((x) => ({
      code: x.code,
      name: x.name,
      tasks: x.tasks,
      dates: dates.filter((date) => canLog(x, date, line)),
    }))
    .filter((x) => x.dates.length > 0 || used.has(x.code));
}

async function buildView(
  s: ScopedSession,
  input: {
    personId: string;
    range: DateRange;
    week: WeekRow | null;
    own: boolean;
    at: Date;
  },
): Promise<WeekView> {
  const { personId, range, week, own } = input;
  const settings = await orgSettings(s);
  const today = await orgToday(s, input.at);
  const dates = datesIn(range);
  const days = (await loadDays(s, [personId], range)).get(personId)!;
  const versions = week ? await versionsOf(s, week.id) : [];
  const locked = await lockedDates(s, personId, dates);
  const closed = isClosedWeek(dates, locked);
  const latest = versions.find((v) => v.version === week?.currentVersion) ?? null;
  const counted = versions.find((v) => v.version === week?.approvedVersion) ?? null;
  // A correction that closed unsent no longer stands in front of the approved week.
  const correctionLapsed =
    closed && counted !== null && latest !== counted && EDITABLE.has(latest?.status ?? '');
  const current = correctionLapsed ? counted : latest;
  const onRecord = current ? await linesOf(s, current.id) : { entries: [], breaks: [] };
  const { lines, unsent: aside } = standingLines(
    current,
    week?.approvedVersion ?? null,
    onRecord,
    locked,
  );
  const shown = [...lines.entries, ...aside];
  const approvedRow = counted && counted !== current ? counted : null;
  const approved = approvedRow ? await linesOf(s, approvedRow.id) : null;
  const worked = await workedByDate(s, personId, range, today);
  const [person] = await s.tx
    .select({ name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, personId)));
  const stored: WeekStatus = current ? (current.status as WeekStatus) : 'not_started';
  const lapsed =
    (week !== null || days.some((d) => d.asked)) &&
    isNotSubmitted(stored, week?.approvedVersion ?? null, closed);
  const status: WeekStatus = lapsed ? 'not_submitted' : stored;
  const open = status === 'not_started' || EDITABLE.has(status) || status === 'rejected';
  // Hours of a first version on a closed day that were never sent are not submitted.
  const unsent = counted === null && current?.status === 'draft';
  const view: WeekDayView[] = days.map((day) => {
    const dayLines = shown.filter((e) => e.date === day.date);
    const typed = dayLines.reduce((sum, e) => sum + e.minutes, 0);
    const leftOut = dayLines
      .filter((e) => e.leftOut || (unsent && locked.has(e.date)))
      .reduce((sum, e) => sum + e.minutes, 0);
    const logged = typed - leftOut;
    const got = worked.get(day.date) ?? null;
    return {
      date: day.date,
      kind: dayKind(day),
      holiday: day.holiday,
      leave: day.leave,
      availableMinutes: availableMinutes(day),
      workedMinutes: got,
      loggedMinutes: logged,
      leftOutMinutes: leftOut,
      breakMinutes: lines.breaks.find((b) => b.date === day.date)?.minutes ?? 0,
      // Nothing logged on a week still being filled is not yet a difference.
      check:
        leftOut === 0 && (logged > 0 || status === 'submitted' || status === 'approved')
          ? compareWithAttendance(logged, got, settings.toleranceMinutes)
          : 'none',
      locked: locked.has(day.date),
      editable:
        own &&
        open &&
        ((day.employed && day.asked) || typed > 0) &&
        day.date <= today &&
        !locked.has(day.date),
    };
  });
  const canEdit = view.some((d) => d.editable);
  const used = new Set(shown.map((e) => e.projectCode));
  return {
    weekId: week?.id ?? null,
    personId,
    personName: person?.name ?? '',
    from: range.from,
    to: range.to,
    today,
    status,
    version: current?.version ?? 1,
    approvedVersion: week?.approvedVersion ?? null,
    correctionReason: current?.correctionReason ?? null,
    decisionComment: current?.decisionComment ?? null,
    approvalRequestId: current?.approvalRequestId ?? null,
    submittedOn: current?.submittedOn ?? null,
    days: view,
    entries: shown,
    breaks: lines.breaks,
    approved,
    projects: weekProjects(await allProjects(s), dates, await lineOn(s, days), used),
    history: versions.map((v) => ({
      version: v.version,
      status: closed && EDITABLE.has(v.status) ? 'not_submitted' : v.status,
      submittedOn: v.submittedOn,
      totalMinutes: v.totalMinutes,
      correctionReason: v.correctionReason,
      decisionComment: v.decisionComment,
    })),
    totals: {
      loggedMinutes: view.reduce((sum, d) => sum + d.loggedMinutes, 0),
      availableMinutes: view.reduce((sum, d) => sum + d.availableMinutes, 0),
      workedMinutes: view.reduce((sum, d) => sum + (d.workedMinutes ?? 0), 0),
    },
    toleranceMinutes: settings.toleranceMinutes,
    maxDayMinutes: settings.maxDayMinutes,
    canEdit,
    canSubmit: own && canEdit && current !== null && EDITABLE.has(current.status),
    canCorrect: own && status === 'approved' && view.some((d) => !d.locked),
    closed,
    approvalBlocked:
      status === 'submitted' &&
      approved !== null &&
      [...locked].some((date) => !sameCounted(date, approved, lines)),
    correctionLapsed,
    refusedReason:
      status === 'approved' && versions[0]?.status === 'rejected'
        ? versions[0].decisionComment
        : null,
  };
}

async function me(s: ScopedSession): Promise<{ personId: string; fullName: string }> {
  if (!hasPermission(s.actor, p['timesheets.week.submit'])) throw new AccessDeniedError();
  return ownPerson(s);
}

/** True when the setting asks this person for a timesheet in the week of `date`, or one exists. */
export async function isAskedFor(
  s: ScopedSession,
  personId: string,
  date: string,
): Promise<boolean> {
  const { range, week } = await locate(s, personId, date);
  if (week) return true;
  const days = (await loadDays(s, [personId], range)).get(personId)!;
  return days.some((d) => d.asked);
}

/** The signed-in person's week containing `weekOf` (default today). */
export async function myWeek(
  s: ScopedSession,
  input: { weekOf?: string | undefined } = {},
  options: { now?: Date } = {},
): Promise<WeekView> {
  const { personId } = await me(s);
  const at = options.now ?? clockNow();
  const { range, week } = await locate(s, personId, input.weekOf ?? (await orgToday(s, at)));
  const view = await buildView(s, { personId, range, week, own: true, at });
  if (!week && !(await isAskedFor(s, personId, range.from))) {
    throw new NotFoundError('errors.timesheets.notAsked');
  }
  return view;
}

export interface SaveWeekInput {
  weekOf: string;
  entries: EntryInput[];
  breaks: BreakInput[];
}

/** Saves the draft of the signed-in person's week, replacing its lines. */
export async function saveWeek(
  s: ScopedSession,
  input: SaveWeekInput,
  options: { now?: Date } = {},
): Promise<WeekView> {
  const { personId } = await me(s);
  const at = options.now ?? clockNow();
  await lockPerson(s, personId);
  // Before the start day is read: a week first stored here must be on the grid in force.
  await lockGrid(s, 'share');
  const { range, week: located } = await locate(s, personId, input.weekOf);
  const found = located ? await holdWeek(s, located.id) : null;
  const dates = datesIn(range);
  const today = await orgToday(s, at);
  const settings = await orgSettings(s);
  const days = (await loadDays(s, [personId], range)).get(personId)!;
  if (!found && !days.some((d) => d.asked)) throw new NotFoundError('errors.timesheets.notAsked');

  const versions = found ? await versionsOf(s, found.id) : [];
  const current = versions.find((v) => v.version === found?.currentVersion) ?? null;
  if (current && !EDITABLE.has(current.status) && current.status !== 'rejected') {
    throw new ConflictError('errors.timesheets.notEditable');
  }
  const stored = current ? await linesOf(s, current.id) : { entries: [], breaks: [] };
  const next = {
    entries: input.entries.map((e): StoredEntry => ({
      ...e,
      note: e.note?.trim() || null,
      leftOut: false,
    })),
    breaks: input.breaks.filter((b) => b.minutes !== 0),
  };

  const locked = await lockedDates(s, personId, dates, { hold: true });
  if (isClosedWeek(dates, locked)) throw new ConflictError('errors.timesheets.periodClosed');
  // In a correction, a day whose period closed after it was changed goes back to what was approved.
  const approvedRow =
    found?.approvedVersion && current?.version !== found.approvedVersion
      ? versions.find((v) => v.version === found.approvedVersion)
      : undefined;
  const approved = approvedRow ? await linesOf(s, approvedRow.id) : null;
  // A closed day keeps what is stored (with its left-out marks) or goes back to what was
  // approved. After a send-back, submitting settles it against what was sent; until then what was
  // typed there stays stored. The screen sends back what it showed: a cell with both parts in one.
  const standing = approved ?? stored;
  const before = standingLines(current, found?.approvedVersion ?? null, stored, locked);
  const shown = {
    entries: oneLineEach([...before.lines.entries, ...before.unsent]),
    breaks: before.lines.breaks,
  };
  for (const date of locked) {
    if (![stored, standing, shown].some((lines) => sameDay(date, lines, next))) {
      throw new ConflictError('errors.timesheets.periodClosed');
    }
  }
  Object.assign(next, withDays(next, standing, locked));
  // On an open day the set-aside hours are now in what was just typed.
  const stillAside = setAside(current).filter((e) => locked.has(e.date));
  // Only lines that are new or changed are checked: a saved line outlives a project that closed.
  const key = (e: EntryInput) => `${e.date}|${e.projectCode}|${e.taskId ?? ''}|${e.minutes}`;
  const kept = new Set([...stored.entries, ...standing.entries, ...shown.entries].map(key));
  const problems = validateWeek({
    // A closed day cannot be changed, so what it holds is not judged again.
    entries: next.entries.filter((e) => !locked.has(e.date)),
    breaks: next.breaks.filter((b) => !locked.has(b.date)),
    dates,
    today,
    employed: new Set(days.filter((d) => d.employed).map((d) => d.date)),
    maxDayMinutes: settings.maxDayMinutes,
  });
  if (problems.length > 0) {
    throw new ValidationError(`errors.timesheets.${problems[0]!.code}`);
  }
  const projects = new Map((await allProjects(s)).map((x) => [x.code, x]));
  const line = await lineOn(s, days);
  for (const e of next.entries) {
    if (kept.has(key(e))) continue;
    const project = projects.get(e.projectCode);
    const day = days.find((d) => d.date === e.date)!;
    if (!day.asked) throw new ValidationError('errors.timesheets.notAsked');
    if (!project || !canLog(project, e.date, line)) {
      throw new ValidationError('errors.timesheets.projectClosed');
    }
    if (e.taskId && !project.tasks.some((t) => t.id === e.taskId && t.active)) {
      throw new ValidationError('errors.timesheets.taskClosed');
    }
  }
  const seat = days.filter((d) => d.seat).at(-1)?.seat ?? null;

  let week = found;
  if (!week) {
    const [row] = await s.tx
      .insert(timesheetWeeks)
      .values({
        orgId: s.actor.orgId,
        personId,
        weekStart: range.from,
        weekEnd: range.to,
        legalEntityId: seat?.legalEntityId ?? null,
        departmentId: seat?.departmentId ?? null,
        createdBy: s.actor.userId,
      })
      .returning();
    week = row!;
  }
  let version = current;
  if (!version || version.status === 'rejected') {
    const number = (versions[0]?.version ?? 0) + 1;
    const [row] = await s.tx
      .insert(timesheetVersions)
      .values({
        orgId: s.actor.orgId,
        weekId: week.id,
        personId,
        version: number,
        createdBy: s.actor.userId,
      })
      .returning();
    version = row!;
    if (current) {
      await s.audit({
        action: 'timesheets.week.reopen',
        entityType: AUDIT.week,
        entityId: week.id,
        before: { status: 'rejected', version: current.version },
        after: { status: 'draft', version: number },
      });
    }
  }
  await s.tx.delete(timesheetEntries).where(eq(timesheetEntries.versionId, version.id));
  await s.tx.delete(timesheetBreaks).where(eq(timesheetBreaks.versionId, version.id));
  if (next.entries.length > 0) {
    await s.tx.insert(timesheetEntries).values(
      next.entries.map((e) => ({
        orgId: s.actor.orgId,
        versionId: version.id,
        personId,
        workDate: e.date,
        projectCode: e.projectCode,
        taskId: e.taskId,
        minutes: e.minutes,
        note: e.note,
        leftOut: e.leftOut,
      })),
    );
  }
  if (next.breaks.length > 0) {
    await s.tx.insert(timesheetBreaks).values(
      next.breaks.map((b) => ({
        orgId: s.actor.orgId,
        versionId: version.id,
        personId,
        workDate: b.date,
        minutes: b.minutes,
      })),
    );
  }
  const counting = standingLines(current, found?.approvedVersion ?? null, next, locked).lines;
  await s.tx
    .update(timesheetVersions)
    .set({
      totalMinutes: sumCounted(counting.entries),
      // A sent-back version keeps what it sent; any other holds only what is set aside.
      ...(version.sent || stillAside.length > 0
        ? {
            sent: {
              entries: version.sent?.entries ?? [],
              breaks: version.sent?.breaks ?? [],
              unsent: stillAside,
            },
          }
        : {}),
      updatedBy: s.actor.userId,
    })
    .where(eq(timesheetVersions.id, version.id));
  const [saved] = await s.tx
    .update(timesheetWeeks)
    .set({
      status: version.status,
      currentVersion: version.version,
      legalEntityId: seat?.legalEntityId ?? null,
      departmentId: seat?.departmentId ?? null,
      updatedBy: s.actor.userId,
    })
    .where(eq(timesheetWeeks.id, week.id))
    .returning();
  return buildView(s, { personId, range, week: saved!, own: true, at });
}

/** Sends the saved week to the approver. */
export async function submitWeek(
  s: ScopedSession,
  input: { weekOf: string },
  options: { now?: Date } = {},
): Promise<WeekView> {
  const { personId } = await me(s);
  const at = options.now ?? clockNow();
  await lockPerson(s, personId);
  const { range, week: located } = await locate(s, personId, input.weekOf);
  if (!located) throw new ValidationError('errors.timesheets.nothingSaved');
  const week = await holdWeek(s, located.id);
  const versions = await versionsOf(s, week.id);
  const current = versions.find((v) => v.version === week.currentVersion)!;
  if (!EDITABLE.has(current.status)) throw new ConflictError('errors.timesheets.notEditable');
  const dates = datesIn(range);
  const locked = await lockedDates(s, personId, dates, { hold: true });
  if (isClosedWeek(dates, locked)) throw new ConflictError('errors.timesheets.periodClosed');
  const written = await linesOf(s, current.id);
  const days = (await loadDays(s, [personId], range)).get(personId)!;
  const previous = versions.find((v) => v.version === week.approvedVersion);
  const sent = sentOf(current, week.approvedVersion);
  const standing = standingLines(current, week.approvedVersion, written, locked);
  // Hours set aside when their day was closed count again once it is open: the cell shows them.
  const unsent = standing.unsent.filter((e) => locked.has(e.date));
  const back = standing.unsent.filter((e) => !locked.has(e.date));
  const reopened = new Set(back.map((e) => e.date));
  const folded = oneLineEach([
    ...standing.lines.entries.filter((e) => reopened.has(e.date)),
    ...back,
  ]).map((e) => ({ ...e, leftOut: false }));
  const lines = {
    entries: [...standing.lines.entries.filter((e) => !reopened.has(e.date)), ...folded],
    breaks: standing.lines.breaks,
  };
  if (previous) {
    const approved = await linesOf(s, previous.id);
    if (dates.every((d) => sameCounted(d, approved, lines))) {
      throw new ValidationError('errors.timesheets.nothingChanged');
    }
    for (const date of locked) {
      if (!sameCounted(date, approved, lines)) {
        throw new ConflictError('errors.timesheets.periodClosed');
      }
    }
  }
  // After a period closes only what was already sent may still be approved: a week never sent
  // leaves the closed days' hours behind, kept and shown as not submitted. A sent-back one keeps
  // the closed days as it sent them, their marks included.
  // In a week never approved, hours left out of a day that has since reopened count again.
  const settled = previous
    ? lines.entries
    : lines.entries.map((e) => (locked.has(e.date) ? e : { ...e, leftOut: false }));
  const sendable =
    previous || sent
      ? settled.filter((e) => !e.leftOut)
      : settled.filter((e) => !locked.has(e.date));
  // Checked again as at saving: a leaving date or the daily maximum may have changed since.
  const settings = await orgSettings(s);
  const today = await orgToday(s, at);
  const problems = validateWeek({
    entries: lines.entries.filter((e) => !locked.has(e.date)),
    breaks: lines.breaks.filter((b) => !locked.has(b.date)),
    dates,
    today,
    employed: new Set(days.filter((d) => d.employed).map((d) => d.date)),
    maxDayMinutes: settings.maxDayMinutes,
  });
  if (problems.length > 0) throw new ValidationError(`errors.timesheets.${problems[0]!.code}`);
  const available = days
    .filter((d) => !locked.has(d.date))
    .reduce((sum, d) => sum + availableMinutes(d), 0);
  if (sendable.length === 0 && available > 0) throw new ValidationError('errors.timesheets.empty');
  if (sent) {
    // The closed days go back to what was sent; anything typed on them since never was.
    for (const table of [timesheetEntries, timesheetBreaks]) {
      if (locked.size === 0) break;
      await s.tx
        .delete(table)
        .where(and(eq(table.versionId, current.id), inArray(table.workDate, [...locked])));
    }
    const frozen = sent.entries.filter((e) => locked.has(e.date));
    if (frozen.length > 0) {
      await s.tx.insert(timesheetEntries).values(
        frozen.map((e) => ({
          orgId: s.actor.orgId,
          versionId: current.id,
          personId,
          workDate: e.date,
          projectCode: e.projectCode,
          taskId: e.taskId,
          minutes: e.minutes,
          note: e.note,
          leftOut: e.leftOut,
        })),
      );
    }
    const rests = sent.breaks.filter((x) => locked.has(x.date));
    if (rests.length > 0) {
      await s.tx.insert(timesheetBreaks).values(
        rests.map((x) => ({
          orgId: s.actor.orgId,
          versionId: current.id,
          personId,
          workDate: x.date,
          minutes: x.minutes,
        })),
      );
    }
  }
  if (reopened.size > 0) {
    await s.tx
      .delete(timesheetEntries)
      .where(
        and(
          eq(timesheetEntries.versionId, current.id),
          inArray(timesheetEntries.workDate, [...reopened]),
        ),
      );
    await s.tx.insert(timesheetEntries).values(
      folded.map((e) => ({
        orgId: s.actor.orgId,
        versionId: current.id,
        personId,
        workDate: e.date,
        projectCode: e.projectCode,
        taskId: e.taskId,
        minutes: e.minutes,
        note: e.note,
        leftOut: false,
      })),
    );
  }
  if (!previous) {
    const open = dates.filter((d) => !locked.has(d));
    if (open.length > 0) {
      await s.tx
        .update(timesheetEntries)
        .set({ leftOut: false })
        .where(
          and(eq(timesheetEntries.versionId, current.id), inArray(timesheetEntries.workDate, open)),
        );
    }
    if (!sent && locked.size > 0) {
      await s.tx
        .update(timesheetEntries)
        .set({ leftOut: true })
        .where(
          and(
            eq(timesheetEntries.versionId, current.id),
            inArray(timesheetEntries.workDate, [...locked]),
          ),
        );
    }
  }
  await s.tx
    .update(timesheetVersions)
    .set({
      totalMinutes: sumCounted(sendable),
      sent: { ...(await linesOf(s, current.id)), unsent },
    })
    .where(eq(timesheetVersions.id, current.id));
  await s.tx
    .update(timesheetVersions)
    .set({
      status: 'submitted',
      submittedAt: at,
      submittedOn: await orgToday(s, at),
      decisionComment: null,
      updatedBy: s.actor.userId,
    })
    .where(eq(timesheetVersions.id, current.id));
  await s.tx
    .update(timesheetWeeks)
    .set({ status: 'submitted', updatedBy: s.actor.userId })
    .where(eq(timesheetWeeks.id, week.id));
  const facts = {
    subjectId: personId,
    ...(week.legalEntityId ? { legalEntityId: week.legalEntityId } : {}),
    ...(week.departmentId ? { departmentId: week.departmentId } : {}),
  };
  const title = `${previous ? 'Timesheet correction' : 'Timesheet'}, week of ${range.from}`;
  if (current.status === 'sent_back' && current.approvalRequestId) {
    await resubmitRequest(s, current.approvalRequestId, { facts, title }, { now: at });
  } else {
    const request = await submitForApproval(
      s,
      { entityType: WEEK_ENTITY, entityId: current.id, makerId: s.actor.userId!, title, facts },
      { now: at },
    );
    await s.tx
      .update(timesheetVersions)
      .set({ approvalRequestId: request.id })
      .where(eq(timesheetVersions.id, current.id));
  }
  await s.audit({
    action: 'timesheets.week.submit',
    entityType: AUDIT.week,
    entityId: week.id,
    before: { status: current.status },
    after: { status: 'submitted', version: current.version, weekStart: range.from },
  });
  const [saved] = await s.tx.select().from(timesheetWeeks).where(eq(timesheetWeeks.id, week.id));
  return buildView(s, { personId, range, week: saved!, own: true, at });
}

async function ownWeekRow(s: ScopedSession, weekId: string, personId: string): Promise<WeekRow> {
  const [week] = await s.tx
    .select()
    .from(timesheetWeeks)
    .where(
      and(
        eq(timesheetWeeks.orgId, s.actor.orgId),
        eq(timesheetWeeks.id, weekId),
        eq(timesheetWeeks.personId, personId),
      ),
    )
    .for('update');
  if (!week) throw new NotFoundError('errors.timesheets.notFound');
  return week;
}

/** Opens the next version of an approved week, starting from what was approved. */
export async function startCorrection(
  s: ScopedSession,
  input: { weekId: string; reason: string },
  options: { now?: Date } = {},
): Promise<WeekView> {
  const { personId } = await me(s);
  await lockPerson(s, personId);
  const week = await ownWeekRow(s, input.weekId, personId);
  const reason = input.reason.trim();
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) {
    throw new ValidationError('errors.timesheets.reasonLength');
  }
  const versions = await versionsOf(s, week.id);
  const current = versions.find((v) => v.version === week.currentVersion)!;
  if (current.status !== 'approved') throw new ConflictError('errors.timesheets.notApproved');
  const range = { from: week.weekStart, to: week.weekEnd };
  const locked = await lockedDates(s, personId, datesIn(range), { hold: true });
  if (isClosedWeek(datesIn(range), locked)) {
    throw new ConflictError('errors.timesheets.periodClosed');
  }
  const lines = await linesOf(s, current.id);
  const number = versions[0]!.version + 1;
  const [next] = await s.tx
    .insert(timesheetVersions)
    .values({
      orgId: s.actor.orgId,
      weekId: week.id,
      personId,
      version: number,
      correctionReason: reason,
      totalMinutes: current.totalMinutes,
      ...(setAside(current).length > 0
        ? { sent: { entries: [], breaks: [], unsent: setAside(current) } }
        : {}),
      createdBy: s.actor.userId,
    })
    .returning();
  if (lines.entries.length > 0) {
    await s.tx.insert(timesheetEntries).values(
      lines.entries.map((e) => ({
        orgId: s.actor.orgId,
        versionId: next!.id,
        personId,
        workDate: e.date,
        projectCode: e.projectCode,
        taskId: e.taskId,
        minutes: e.minutes,
        note: e.note,
        leftOut: e.leftOut,
      })),
    );
  }
  if (lines.breaks.length > 0) {
    await s.tx.insert(timesheetBreaks).values(
      lines.breaks.map((b) => ({
        orgId: s.actor.orgId,
        versionId: next!.id,
        personId,
        workDate: b.date,
        minutes: b.minutes,
      })),
    );
  }
  const [saved] = await s.tx
    .update(timesheetWeeks)
    .set({ status: 'draft', currentVersion: number, updatedBy: s.actor.userId })
    .where(eq(timesheetWeeks.id, week.id))
    .returning();
  await s.audit({
    action: 'timesheets.week.correct',
    entityType: AUDIT.week,
    entityId: week.id,
    before: { status: 'approved', version: current.version },
    after: { status: 'draft', version: number },
  });
  return buildView(s, {
    personId,
    range,
    week: saved!,
    own: true,
    at: options.now ?? clockNow(),
  });
}

/** The request of the person's own correction that was sent back and is still open, if any. */
async function openCorrectionRequest(
  s: ScopedSession,
  weekId: string,
  personId: string,
): Promise<string | null> {
  const [row] = await s.tx
    .select({ request: timesheetVersions.approvalRequestId })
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
        eq(timesheetWeeks.id, weekId),
        eq(timesheetWeeks.personId, personId),
        eq(timesheetVersions.status, 'sent_back'),
        isNotNull(timesheetWeeks.approvedVersion),
        ne(timesheetVersions.version, timesheetWeeks.approvedVersion),
      ),
    );
  return row?.request ?? null;
}

/** Drops a correction that is not waiting: the approved version stands again. */
export async function discardCorrection(
  s: ScopedSession,
  input: { weekId: string },
  options: { now?: Date } = {},
): Promise<WeekView> {
  const { personId } = await me(s);
  await lockPerson(s, personId);
  // A sent-back request is still open: it is withdrawn with the correction. Before the week is
  // held, because whoever acts on a request holds it first and the week second.
  const sentBack = await openCorrectionRequest(s, input.weekId, personId);
  if (sentBack) await withdrawRequest(s, sentBack, {}, { now: options.now ?? clockNow() });
  const week = await ownWeekRow(s, input.weekId, personId);
  const versions = await versionsOf(s, week.id);
  const current = versions.find((v) => v.version === week.currentVersion)!;
  if (
    !week.approvedVersion ||
    current.version === week.approvedVersion ||
    !EDITABLE.has(current.status)
  ) {
    throw new ConflictError('errors.timesheets.notEditable');
  }
  await s.tx
    .update(timesheetVersions)
    .set({ status: 'rejected', updatedBy: s.actor.userId })
    .where(eq(timesheetVersions.id, current.id));
  const [saved] = await s.tx
    .update(timesheetWeeks)
    .set({
      status: 'approved',
      currentVersion: week.approvedVersion,
      updatedBy: s.actor.userId,
    })
    .where(eq(timesheetWeeks.id, week.id))
    .returning();
  await s.audit({
    action: 'timesheets.week.discard_correction',
    entityType: AUDIT.week,
    entityId: week.id,
    before: { version: current.version },
    after: { version: week.approvedVersion },
  });
  return buildView(s, {
    personId,
    range: { from: week.weekStart, to: week.weekEnd },
    week: saved!,
    own: true,
    at: options.now ?? clockNow(),
  });
}

/**
 * One week for a reader: someone whose scope holds the person, or an approver of its request (a
 * delegate included, who may hold no timesheet scope of their own).
 */
export async function openWeek(
  s: ScopedSession,
  input: { id: string },
  options: { now?: Date } = {},
): Promise<WeekView> {
  if (!hasPermission(s.actor, p['timesheets.week.read'])) throw new AccessDeniedError();
  // The id of a week, or of one of its versions (what an approval request names).
  const [byVersion] = await s.tx
    .select({ weekId: timesheetVersions.weekId })
    .from(timesheetVersions)
    .where(and(eq(timesheetVersions.orgId, s.actor.orgId), eq(timesheetVersions.id, input.id)));
  const [week] = await s.tx
    .select()
    .from(timesheetWeeks)
    .where(
      and(
        eq(timesheetWeeks.orgId, s.actor.orgId),
        eq(timesheetWeeks.id, byVersion?.weekId ?? input.id),
      ),
    );
  if (!week) throw new NotFoundError('errors.timesheets.notFound');
  const [visible] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(await personCondition(s, p['timesheets.week.read']), eq(people.id, week.personId)));
  if (!visible) {
    const versions = await versionsOf(s, week.id);
    const requestId = versions.find((v) => v.version === week.currentVersion)?.approvalRequestId;
    if (!requestId) throw new NotFoundError('errors.timesheets.notFound');
    // Throws NotFoundError unless the engine lets this actor see the request.
    await getVisibleRequest(s, requestId);
  }
  return buildView(s, {
    personId: week.personId,
    range: { from: week.weekStart, to: week.weekEnd },
    week,
    own: false,
    at: options.now ?? clockNow(),
  });
}

export interface WaitingWeek {
  requestId: string;
  weekId: string;
  personName: string;
  from: string;
  to: string;
  totalMinutes: number;
  version: number;
  correctionReason: string | null;
  submittedOn: string | null;
  onBehalf: boolean;
}

/** The weeks waiting for the signed-in person's decision (delegated ones included). */
export async function waitingWeeks(s: ScopedSession): Promise<WaitingWeek[]> {
  if (!hasPermission(s.actor, p['timesheets.week.read'])) throw new AccessDeniedError();
  const inbox = await listInbox(s, { entityType: WEEK_ENTITY, limit: 200 });
  if (inbox.length === 0) return [];
  const rows = await s.tx
    .select({ version: timesheetVersions, week: timesheetWeeks, name: people.fullName })
    .from(timesheetVersions)
    .innerJoin(timesheetWeeks, eq(timesheetWeeks.id, timesheetVersions.weekId))
    .innerJoin(people, eq(people.id, timesheetWeeks.personId))
    .where(
      and(
        eq(timesheetVersions.orgId, s.actor.orgId),
        inArray(
          timesheetVersions.id,
          inbox.map((i) => i.entityId),
        ),
      ),
    );
  const byId = new Map(rows.map((r) => [r.version.id, r]));
  return inbox.flatMap((item) => {
    const row = byId.get(item.entityId);
    if (!row) return [];
    return [
      {
        requestId: item.requestId,
        weekId: row.week.id,
        personName: row.name,
        from: row.week.weekStart,
        to: row.week.weekEnd,
        totalMinutes: row.version.totalMinutes,
        version: row.version.version,
        correctionReason: row.version.correctionReason,
        submittedOn: row.version.submittedOn,
        onBehalf: item.onBehalfOfId !== null,
      },
    ];
  });
}

export interface TeamWeekRow {
  personId: string;
  personName: string;
  weekId: string | null;
  status: WeekStatus;
  loggedMinutes: number;
  availableMinutes: number;
}

/** Everyone in the reader's scope who is asked for the week of `weekOf`, with where theirs stands. */
export async function teamWeeks(
  s: ScopedSession,
  input: { weekOf?: string | undefined } = {},
  options: { now?: Date } = {},
): Promise<{ from: string; to: string; today: string; rows: TeamWeekRow[] }> {
  if (!hasPermission(s.actor, p['timesheets.week.read'])) throw new AccessDeniedError();
  const today = await orgToday(s, options.now ?? clockNow());
  const date = input.weekOf ?? today;
  if (!isDate(date)) throw new ValidationError('errors.timesheets.badDate');
  const range = weekRange(date, (await orgSettings(s)).weekStartDay);
  const visible = await s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(await personCondition(s, p['timesheets.week.read']))
    .orderBy(asc(people.fullName));
  const ids = visible.map((v) => v.id);
  const days = await loadDays(s, ids, range);
  const weeks = ids.length
    ? await s.tx
        .select()
        .from(timesheetWeeks)
        .where(
          and(
            eq(timesheetWeeks.orgId, s.actor.orgId),
            lte(timesheetWeeks.weekStart, range.to),
            gte(timesheetWeeks.weekEnd, range.from),
            inArray(timesheetWeeks.personId, ids),
          ),
        )
    : [];
  const versions = weeks.length
    ? await s.tx
        .select()
        .from(timesheetVersions)
        .where(
          and(
            eq(timesheetVersions.orgId, s.actor.orgId),
            inArray(
              timesheetVersions.weekId,
              weeks.map((w) => w.id),
            ),
          ),
        )
    : [];
  const weekOf = new Map(weeks.map((w) => [w.personId, w]));
  const dates = datesIn(range);
  const closedDays = await closedDatesOf(s, { personIds: ids, from: range.from, to: range.to });
  const rows: TeamWeekRow[] = [];
  for (const v of visible) {
    const own = days.get(v.id) ?? [];
    const found = weekOf.get(v.id) ?? null;
    if (!found && !own.some((d) => d.asked)) continue;
    const closed = isClosedWeek(dates, closedDays.get(v.id) ?? new Set());
    let number = found?.currentVersion;
    let status: WeekStatus = (found?.status as WeekStatus | undefined) ?? 'not_started';
    if (isNotSubmitted(status, found?.approvedVersion ?? null, closed)) status = 'not_submitted';
    else if (closed && found?.approvedVersion && EDITABLE.has(status)) {
      status = 'approved';
      number = found.approvedVersion;
    }
    rows.push({
      personId: v.id,
      personName: v.name,
      weekId: found?.id ?? null,
      status,
      loggedMinutes:
        versions.find((x) => x.weekId === found?.id && x.version === number)?.totalMinutes ?? 0,
      availableMinutes: own.reduce((sum, d) => sum + availableMinutes(d), 0),
    });
  }
  return { from: range.from, to: range.to, today, rows };
}

/*
 * The checks of a week before it is saved, and the comparison with attendance. Only impossible
 * input is refused; a difference from attendance is a flag, never a refusal.
 */

export interface EntryInput {
  date: string;
  projectCode: string;
  taskId: string | null;
  minutes: number;
  note: string | null;
  /** Its day closed before it was sent: kept, and counted nowhere. */
  leftOut?: boolean;
}

export interface BreakInput {
  date: string;
  minutes: number;
}

export type WeekProblemCode =
  'outsideWeek' | 'future' | 'notEmployed' | 'minutes' | 'duplicate' | 'dayTooLong' | 'noteTooLong';

export interface WeekProblem {
  code: WeekProblemCode;
  date: string;
}

export const NOTE_MAX = 300;

/**
 * The notes of two parts shown as one line: both are kept whole where they differ, never cut. A
 * joined note over `NOTE_MAX` is refused with words when its day is next saved or sent.
 */
export const joinNotes = (a: string | null, b: string | null): string | null =>
  !a ? b : !b || a === b ? a : `${a}; ${b}`;

/** The longest note two full ones make, which a screen may send back for a day it cannot change. */
export const JOINED_NOTE_MAX = 2 * NOTE_MAX + 2;

export function validateWeek(input: {
  entries: readonly EntryInput[];
  breaks: readonly BreakInput[];
  dates: readonly string[];
  today: string;
  /** Dates of the week on which the person is employed. */
  employed: ReadonlySet<string>;
  maxDayMinutes: number;
}): WeekProblem[] {
  const problems: WeekProblem[] = [];
  const inWeek = new Set(input.dates);
  const add = (code: WeekProblemCode, date: string) => {
    if (!problems.some((p) => p.code === code && p.date === date)) problems.push({ code, date });
  };
  const dated = (date: string) => {
    if (!inWeek.has(date)) add('outsideWeek', date);
    else if (date > input.today) add('future', date);
    else if (!input.employed.has(date)) add('notEmployed', date);
  };
  const seen = new Set<string>();
  const logged = new Map<string, number>();
  for (const e of input.entries) {
    dated(e.date);
    if (!Number.isInteger(e.minutes) || e.minutes <= 0 || e.minutes > 1440) add('minutes', e.date);
    if ((e.note?.length ?? 0) > NOTE_MAX) add('noteTooLong', e.date);
    const key = `${e.date}|${e.projectCode}|${e.taskId ?? ''}`;
    if (seen.has(key)) add('duplicate', e.date);
    seen.add(key);
    logged.set(e.date, (logged.get(e.date) ?? 0) + e.minutes);
  }
  const breakDates = new Set<string>();
  for (const b of input.breaks) {
    dated(b.date);
    if (!Number.isInteger(b.minutes) || b.minutes < 0 || b.minutes > 720) add('minutes', b.date);
    if (breakDates.has(b.date)) add('duplicate', b.date);
    breakDates.add(b.date);
  }
  for (const [date, minutes] of logged) {
    if (minutes > input.maxDayMinutes) add('dayTooLong', date);
  }
  return problems;
}

export type AttendanceCheck = 'within' | 'more' | 'less' | 'none';

/**
 * Logged against worked. `none`: nothing to compare (no attendance record, or a day still running).
 * A day with neither is `within`.
 */
export function compareWithAttendance(
  logged: number,
  worked: number | null,
  toleranceMinutes: number,
): AttendanceCheck {
  if (worked === null) return 'none';
  if (logged - worked > toleranceMinutes) return 'more';
  if (worked - logged > toleranceMinutes) return 'less';
  return 'within';
}

const lineOf = (e: EntryInput): string => `${e.date}|${e.projectCode}|${e.taskId ?? ''}`;

/**
 * Hours typed on `closed` days beyond what was sent: a new line whole, a line that grew by what it
 * grew. They are kept, shown as not submitted and never counted. `kept`: what earlier sends set aside.
 */
export function unsentHours(
  written: readonly EntryInput[],
  sent: readonly EntryInput[],
  closed: ReadonlySet<string>,
  kept: readonly EntryInput[],
): (EntryInput & { leftOut: boolean })[] {
  const was = new Map(sent.map((e) => [lineOf(e), e]));
  const out = new Map(kept.map((e) => [lineOf(e), { ...e, leftOut: true }]));
  for (const e of written) {
    if (!closed.has(e.date)) continue;
    const before = was.get(lineOf(e));
    const more = e.minutes - (before?.minutes ?? 0);
    if (more <= 0) continue;
    const note = before && (before.note ?? '') === (e.note ?? '') ? null : e.note;
    out.set(lineOf(e), { ...e, minutes: more, note, leftOut: true });
  }
  return [...out.values()];
}

/** One line for each day, project and task, as the grid holds them: a cell shows the whole. */
export function oneLineEach<T extends EntryInput>(entries: readonly T[]): T[] {
  const out = new Map<string, T>();
  for (const e of entries) {
    const had = out.get(lineOf(e));
    out.set(
      lineOf(e),
      had ? { ...had, minutes: had.minutes + e.minutes, note: joinNotes(had.note, e.note) } : e,
    );
  }
  return [...out.values()];
}

type DayLines = { entries: readonly EntryInput[]; breaks: readonly BreakInput[] };

function shapeOf(date: string, lines: DayLines, marks: boolean): string {
  return JSON.stringify([
    lines.entries
      .filter((e) => e.date === date)
      .map((e) => [
        e.projectCode,
        e.taskId ?? '',
        e.minutes,
        e.note ?? '',
        marks && e.leftOut === true,
      ])
      .sort((p, q) => String(p).localeCompare(String(q))),
    lines.breaks.filter((r) => r.date === date && r.minutes > 0).map((r) => r.minutes),
  ]);
}

/** True when a day holds the same entries and break, whatever was left out of the count. */
export const sameDay = (date: string, a: DayLines, b: DayLines): boolean =>
  shapeOf(date, a, false) === shapeOf(date, b, false);

/** True when a day also counts the same: hours left out and hours that count are not the same. */
export const sameCounted = (date: string, a: DayLines, b: DayLines): boolean =>
  shapeOf(date, a, true) === shapeOf(date, b, true);

export interface LineChange {
  date: string;
  /** Null for the break. */
  line: { projectCode: string; taskId: string | null } | null;
  before: number;
  after: number;
}

/** Every project, task, note and break that differs, day by day (hours moved between projects too). */
export function weekChanges(
  dates: readonly string[],
  before: { entries: readonly EntryInput[]; breaks: readonly BreakInput[] },
  after: { entries: readonly EntryInput[]; breaks: readonly BreakInput[] },
): LineChange[] {
  const changes: LineChange[] = [];
  for (const date of dates) {
    // Only what counts is compared: hours left out of a line are not part of it.
    const keyed = (entries: readonly EntryInput[]) =>
      new Map(
        oneLineEach(
          entries.filter((e) => e.date === date).map((e) => (e.leftOut ? { ...e, minutes: 0 } : e)),
        ).map((e) => [`${e.projectCode}|${e.taskId ?? ''}`, e]),
      );
    const old = keyed(before.entries);
    const now = keyed(after.entries);
    for (const key of [...new Set([...old.keys(), ...now.keys()])].sort()) {
      const was = old.get(key);
      const is = now.get(key);
      const counts = (e: EntryInput | undefined) => e?.minutes ?? 0;
      if (counts(was) === counts(is) && (was?.note ?? '') === (is?.note ?? '')) continue;
      const of = (is ?? was)!;
      changes.push({
        date,
        line: { projectCode: of.projectCode, taskId: of.taskId },
        before: counts(was),
        after: counts(is),
      });
    }
    const rest = (breaks: readonly BreakInput[]) =>
      breaks.find((b) => b.date === date)?.minutes ?? 0;
    if (rest(before.breaks) !== rest(after.breaks)) {
      changes.push({ date, line: null, before: rest(before.breaks), after: rest(after.breaks) });
    }
  }
  return changes;
}

/**
 * A week whose every day sits in a closed attendance period can no longer be changed. One that was
 * never approved and is not waiting for a decision then counts as not submitted.
 */
export const isClosedWeek = (dates: readonly string[], locked: ReadonlySet<string>): boolean =>
  dates.length > 0 && dates.every((date) => locked.has(date));

export const isNotSubmitted = (
  status: string,
  approvedVersion: number | null,
  closed: boolean,
): boolean =>
  closed && approvedVersion === null && ['not_started', 'draft', 'sent_back'].includes(status);

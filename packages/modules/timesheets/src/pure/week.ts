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

/** True when the two sets of a day's entries and break are the same. */
export function sameDay(
  date: string,
  a: { entries: readonly EntryInput[]; breaks: readonly BreakInput[] },
  b: { entries: readonly EntryInput[]; breaks: readonly BreakInput[] },
): boolean {
  const shape = (x: typeof a) =>
    JSON.stringify([
      x.entries
        .filter((e) => e.date === date)
        .map((e) => [e.projectCode, e.taskId ?? '', e.minutes, e.note ?? ''])
        .sort((p, q) => String(p).localeCompare(String(q))),
      x.breaks.filter((r) => r.date === date && r.minutes > 0).map((r) => r.minutes),
    ]);
  return shape(a) === shape(b);
}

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
    const keyed = (entries: readonly EntryInput[]) =>
      new Map(
        entries
          .filter((e) => e.date === date)
          .map((e) => [`${e.projectCode}|${e.taskId ?? ''}`, e]),
      );
    const old = keyed(before.entries);
    const now = keyed(after.entries);
    for (const key of [...new Set([...old.keys(), ...now.keys()])].sort()) {
      const was = old.get(key);
      const is = now.get(key);
      if (was?.minutes === is?.minutes && (was?.note ?? '') === (is?.note ?? '')) continue;
      const of = (is ?? was)!;
      changes.push({
        date,
        line: { projectCode: of.projectCode, taskId: of.taskId },
        before: was?.minutes ?? 0,
        after: is?.minutes ?? 0,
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

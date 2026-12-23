import { and, eq, like, sql } from '@solarhr/db/orm';
import { attendancePunches, legalEntities, periodCloseSettings } from '@solarhr/db';
import {
  addDays,
  addMonths,
  businessDateOf,
  monthOf,
  monthsBetween,
  periodOfMonth,
  weekday,
} from './clock';
import type { StoryContext } from './context';

/*
 * The story's months. On the first run the history is the three months before today's month (closed
 * attendance periods, payroll months) and today's month is open. A later run keeps the month the story
 * started in (found from the first story punch), so time adds months at the end and never rewrites
 * the beginning.
 */

export const PUNCH_KEY = 'story:';
export const HISTORY_MONTHS = 3;

export interface Timeline {
  /** First month of the story's history. */
  start: string;
  /** Today's month (open). */
  current: string;
  /** Every month from the start to today's, in order. */
  months: string[];
  /** Months whose attendance and payroll are behind today (all but the current). */
  closed: string[];
  /** First day of the attendance cycle (the demo cycle starts on the 26th). */
  startDay: number;
  /** Legal entities by code. */
  entities: { id: string; code: string }[];
  period(month: string): { from: string; to: string };
}

export async function timeline(ctx: StoryContext): Promise<Timeline> {
  const known = ctx.shared.get('timeline') as Timeline | undefined;
  if (known) return known;
  const [first] = await ctx.db
    .select({ at: sql<Date | null>`min(${attendancePunches.punchedAt})` })
    .from(attendancePunches)
    .where(
      and(
        eq(attendancePunches.orgId, ctx.orgId),
        like(attendancePunches.idempotencyKey, `${PUNCH_KEY}%`),
      ),
    );
  const [setting] = await ctx.db
    .select({ startDay: periodCloseSettings.startDay })
    .from(periodCloseSettings)
    .where(eq(periodCloseSettings.orgId, ctx.orgId))
    .limit(1);
  const startDay = setting?.startDay ?? 26;
  const current = ctx.clock.month;
  let start = addMonths(current, -HISTORY_MONTHS);
  if (first?.at) {
    const date = businessDateOf(new Date(first.at), ctx.clock.timeZone);
    const month =
      Number(date.slice(8, 10)) >= startDay ? addMonths(monthOf(date), 1) : monthOf(date);
    if (month < start) start = month;
  }
  const months = monthsBetween(start, current);
  const entities = await ctx.db
    .select({ id: legalEntities.id, code: legalEntities.code })
    .from(legalEntities)
    .where(eq(legalEntities.orgId, ctx.orgId))
    .orderBy(legalEntities.code);
  const line: Timeline = {
    start,
    current,
    months,
    closed: months.filter((m) => m < current),
    startDay,
    entities: entities.filter((e) => e.code === 'DHE' || e.code === 'DHP'),
    period: (month) => periodOfMonth(month, startDay),
  };
  ctx.shared.set('timeline', line);
  return line;
}

/** Index of a month in the story (0 = first month of the history). */
export function monthIndex(line: Timeline, month: string): number {
  return line.months.indexOf(month);
}

/**
 * What the story does with a month's attendance period on a release day (pure). Once the period has
 * ended, its overtime is worked out (two days after its end, or today if that is sooner); from the
 * third day after its end, and once a working day of the next period has passed, it is checked and
 * closed (what is still open about the last days, a correction asked yesterday, then belongs to the
 * next period). This holds for the month of today too: with a cycle from the 26th, the period of
 * December ends on the 25th, so a release from the 26th to the month's end works out its overtime,
 * and one from the 28th on closes it.
 */
export function periodPlan(
  month: string,
  startDay: number,
  today: string,
  isWorkingDay: (date: string) => boolean,
): { from: string; to: string; overtimeOn: string | null; closeOn: string | null } {
  const { from, to } = periodOfMonth(month, startDay);
  const ended = to < today;
  const twoAfter = addDays(to, 2);
  let closeOn = addDays(to, 3);
  let worked = addDays(to, 1);
  while (worked < today && !isWorkingDay(worked)) worked = addDays(worked, 1);
  if (addDays(worked, 1) > closeOn) closeOn = addDays(worked, 1);
  return {
    from,
    to,
    overtimeOn: ended ? (twoAfter < today ? twoAfter : today) : null,
    closeOn: closeOn <= today && worked < today ? closeOn : null,
  };
}

const isWeekday = (date: string) => weekday(date) !== 0 && weekday(date) !== 6;

/**
 * The joining day of the joiner of this month on a first release (pure): four days ago, or the Friday
 * before when that is a weekend, and never before the month's first weekday.
 */
export function newJoinerDay(today: string): string {
  let day = addDays(today, -4);
  while (!isWeekday(day)) day = addDays(day, -1);
  let first = `${monthOf(today)}-01`;
  while (!isWeekday(first)) first = addDays(first, 1);
  return day < first ? (first <= today ? first : today) : day;
}

/**
 * How late a new joiner's one open task may be, in days. The manager's first-week goals fall due the
 * day before the joining: one day late when the joiner starts today (the first of a month), seven
 * when four days ago was a Sunday and the joining moved back to the Friday (a release on a Thursday).
 */
export const OPEN_TASK_LATE = { from: 1, to: 7 } as const;

/** Whether a task due on a day may stay open on a release day: late, but by a week at the most (pure). */
export function taskMayStayOpen(dueDate: string, today: string): boolean {
  return (
    dueDate <= addDays(today, -OPEN_TASK_LATE.from) && dueDate >= addDays(today, -OPEN_TASK_LATE.to)
  );
}

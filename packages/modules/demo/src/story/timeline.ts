import { and, eq, like, sql } from '@solarhr/db/orm';
import { attendancePunches, legalEntities, periodCloseSettings } from '@solarhr/db';
import { addMonths, businessDateOf, monthOf, monthsBetween, periodOfMonth } from './clock';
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

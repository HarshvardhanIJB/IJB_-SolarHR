import { and, eq, gte, lte } from '@solarhr/db/orm';
import { attendanceDutyRequests, periodClosePeriods } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { overtimeClassesOn } from '@solarhr/module-people';
import { addDays } from './pure/dates';

/** How far before the last day an unclosed month is still looked for. */
const LOOK_BACK_DAYS = 92;

/**
 * The months, not yet closed, that hold approved extra work of an eligible person up to a day:
 * overtime reaches pay only through a closed month, so a settlement must wait for them. A day in no
 * period at all is returned as itself.
 */
export async function openExtraWorkMonths(
  t: ScopedSession,
  input: { personId: string; legalEntityId: string; upTo: string },
): Promise<{ from: string; to: string }[]> {
  const orgId = t.actor.orgId;
  const since = addDays(input.upTo, -LOOK_BACK_DAYS);
  const work = await t.tx
    .select({ date: attendanceDutyRequests.workDate })
    .from(attendanceDutyRequests)
    .where(
      and(
        eq(attendanceDutyRequests.orgId, orgId),
        eq(attendanceDutyRequests.personId, input.personId),
        eq(attendanceDutyRequests.status, 'approved'),
        gte(attendanceDutyRequests.workDate, since),
        lte(attendanceDutyRequests.workDate, input.upTo),
      ),
    );
  if (work.length === 0) return [];
  const periods = await t.tx
    .select({
      from: periodClosePeriods.fromDate,
      to: periodClosePeriods.toDate,
      status: periodClosePeriods.status,
    })
    .from(periodClosePeriods)
    .where(
      and(
        eq(periodClosePeriods.orgId, orgId),
        eq(periodClosePeriods.legalEntityId, input.legalEntityId),
        gte(periodClosePeriods.toDate, since),
      ),
    );
  const open = new Map<string, { from: string; to: string }>();
  for (const { date } of work) {
    const classes = await overtimeClassesOn(t.tx, orgId, [input.personId], date);
    if (classes.get(input.personId)?.overtimeClass !== 'eligible') continue;
    const period = periods.find((x) => x.from <= date && date <= x.to);
    if (period?.status === 'closed') continue;
    const month = period ? { from: period.from, to: period.to } : { from: date, to: date };
    open.set(month.from, month);
  }
  return [...open.values()].sort((a, b) => a.from.localeCompare(b.from));
}

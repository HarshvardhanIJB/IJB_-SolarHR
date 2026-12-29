import { and, eq, gte, inArray, lte } from '@solarhr/db/orm';
import { attendanceDutyRequests, periodClosePeriods, periodCloseSettings } from '@solarhr/db';
import { overtimeRulesOn, type ScopedSession } from '@solarhr/core';
import { overtimeClassesOn } from '@solarhr/module-people';
import { toCycle } from './periods';
import { policyBook, readStatutoryRules } from './policy';
import { periodContaining } from './pure';
import { addDays } from './pure/dates';
import { weekOf } from './pure/statutory';

/** How far before the last day an unclosed month is still looked for. */
const LOOK_BACK_DAYS = 92;

interface Upto {
  personId: string;
  legalEntityId: string;
  upTo: string;
}

/** The person's extra work in those states, on days they were eligible for overtime. */
async function extraWork(t: ScopedSession, input: Upto, states: string[]): Promise<string[]> {
  const orgId = t.actor.orgId;
  const work = await t.tx
    .select({ date: attendanceDutyRequests.workDate })
    .from(attendanceDutyRequests)
    .where(
      and(
        eq(attendanceDutyRequests.orgId, orgId),
        eq(attendanceDutyRequests.personId, input.personId),
        inArray(attendanceDutyRequests.status, states),
        gte(attendanceDutyRequests.workDate, addDays(input.upTo, -LOOK_BACK_DAYS)),
        lte(attendanceDutyRequests.workDate, input.upTo),
      ),
    )
    .orderBy(attendanceDutyRequests.workDate);
  const dates: string[] = [];
  for (const { date } of work) {
    const classes = await overtimeClassesOn(t.tx, orgId, [input.personId], date);
    if (classes.get(input.personId)?.overtimeClass === 'eligible') dates.push(date);
  }
  return dates;
}

/**
 * The months, not yet closed, that pay approved extra work of an eligible person up to a day:
 * overtime reaches pay only through a closed month, so a settlement must wait for them. That is the
 * month of the day worked and, where a statutory figure binds pay, the month its week's extra falls
 * in: where the week ends, or with the last working day. A day in no period at all is returned as
 * itself.
 */
export async function openExtraWorkMonths(
  t: ScopedSession,
  input: Upto,
): Promise<{ from: string; to: string }[]> {
  const orgId = t.actor.orgId;
  const dates = await extraWork(t, input, ['approved']);
  if (dates.length === 0) return [];
  const cycle = (
    await t.tx
      .select()
      .from(periodCloseSettings)
      .where(
        and(
          eq(periodCloseSettings.orgId, orgId),
          eq(periodCloseSettings.legalEntityId, input.legalEntityId),
        ),
      )
  ).map(toCycle);
  const closed = new Set(
    (
      await t.tx
        .select({ from: periodClosePeriods.fromDate })
        .from(periodClosePeriods)
        .where(
          and(
            eq(periodClosePeriods.orgId, orgId),
            eq(periodClosePeriods.legalEntityId, input.legalEntityId),
            eq(periodClosePeriods.status, 'closed'),
          ),
        )
    ).map((p) => p.from),
  );
  const rules = readStatutoryRules(await policyBook(t), input.upTo);
  // The month is named by the cycle, whether or not its row has been made yet.
  const monthOfDay = (date: string) => periodContaining(cycle, date) ?? { from: date, to: date };
  const open = new Map<string, { from: string; to: string }>();
  for (const date of dates) {
    const months = [monthOfDay(date)];
    if (rules) {
      const weekEnds = weekOf(date, rules.firstWeekday).to;
      const later = monthOfDay(weekEnds < input.upTo ? weekEnds : input.upTo);
      if (later.from !== months[0]!.from) {
        const choices = await overtimeRulesOn(t.tx, orgId, later.from);
        if (choices.statutoryFloor || choices.statutoryHours) months.push(later);
      }
    }
    for (const month of months)
      if (!closed.has(month.from)) open.set(month.from, { from: month.from, to: month.to });
  }
  return [...open.values()].sort((a, b) => a.from.localeCompare(b.from));
}

/** The days of extra work an eligible person asked for that nobody has decided yet. */
export async function pendingExtraWork(t: ScopedSession, input: Upto): Promise<string[]> {
  return [...new Set(await extraWork(t, input, ['pending', 'sent_back']))];
}

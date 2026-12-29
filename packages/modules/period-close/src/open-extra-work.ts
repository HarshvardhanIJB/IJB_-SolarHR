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
  /** The attendance month the settlement's figures read, if any. */
  includedPeriodId: string | null;
}

export interface ExtraWorkMonth {
  from: string;
  to: string;
  closed: boolean;
  /** After the month the figures read: no closing brings it into this settlement. */
  later: boolean;
  /** Approved extra work of the month: minutes and days. */
  minutes: number;
  days: number;
}

export interface ExtraWorkOutside {
  months: ExtraWorkMonth[];
  /** Days asked for, or proposed, that nobody has decided yet. */
  pending: string[];
}

/** The person's extra work in those states, on days they were eligible for overtime. */
async function extraWork(t: ScopedSession, input: Upto) {
  const orgId = t.actor.orgId;
  const work = await t.tx
    .select({
      date: attendanceDutyRequests.workDate,
      minutes: attendanceDutyRequests.plannedMinutes,
      status: attendanceDutyRequests.status,
    })
    .from(attendanceDutyRequests)
    .where(
      and(
        eq(attendanceDutyRequests.orgId, orgId),
        eq(attendanceDutyRequests.personId, input.personId),
        inArray(attendanceDutyRequests.status, ['approved', 'pending', 'sent_back', 'proposed']),
        gte(attendanceDutyRequests.workDate, addDays(input.upTo, -LOOK_BACK_DAYS)),
        lte(attendanceDutyRequests.workDate, input.upTo),
      ),
    )
    .orderBy(attendanceDutyRequests.workDate);
  const eligible: typeof work = [];
  for (const item of work) {
    const classes = await overtimeClassesOn(t.tx, orgId, [input.personId], item.date);
    if (classes.get(input.personId)?.overtimeClass === 'eligible') eligible.push(item);
  }
  return eligible;
}

/**
 * The extra work of an eligible person, up to a day, that the figures of a settlement do not hold:
 * overtime reaches pay only through a closed month, and a settlement reads one. That is a month not
 * yet closed, and any month after the one read (no pay run takes a leaver there). The month of the
 * day worked and, where a statutory figure binds pay, the month its week's extra falls in: where the
 * week ends, or with the last working day. An earlier month already closed was paid by its own run. A
 * day in no period at all is returned as itself.
 *
 * A day still undecided names its months too, with no minutes: approved afterwards it must still be
 * paid, and a month that closes with nothing to pay owes nothing.
 */
export async function extraWorkOutside(t: ScopedSession, input: Upto): Promise<ExtraWorkOutside> {
  const orgId = t.actor.orgId;
  const work = await extraWork(t, input);
  const pending = [...new Set(work.filter((w) => w.status !== 'approved').map((w) => w.date))];
  if (work.length === 0) return { months: [], pending };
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
  const periods = await t.tx
    .select({
      id: periodClosePeriods.id,
      from: periodClosePeriods.fromDate,
      status: periodClosePeriods.status,
    })
    .from(periodClosePeriods)
    .where(
      and(
        eq(periodClosePeriods.orgId, orgId),
        eq(periodClosePeriods.legalEntityId, input.legalEntityId),
      ),
    );
  const closed = new Set(periods.filter((p) => p.status === 'closed').map((p) => p.from));
  const read = periods.find((p) => p.id === input.includedPeriodId)?.from ?? null;
  const rules = readStatutoryRules(await policyBook(t), input.upTo);
  // The month is named by the cycle, whether or not its row has been made yet.
  const monthOfDay = (date: string) => periodContaining(cycle, date) ?? { from: date, to: date };
  const months = new Map<string, ExtraWorkMonth>();
  const monthFor = (month: { from: string; to: string }): ExtraWorkMonth | null => {
    const later = read !== null && month.from > read;
    // The month read, once closed, is in the figures; an earlier closed one was paid then.
    if (!later && closed.has(month.from)) return null;
    const found = months.get(month.from) ?? {
      from: month.from,
      to: month.to,
      closed: closed.has(month.from),
      later,
      minutes: 0,
      days: 0,
    };
    months.set(month.from, found);
    return found;
  };
  for (const item of work) {
    const own = monthOfDay(item.date);
    const found = monthFor(own);
    if (found && item.status === 'approved') {
      found.minutes += item.minutes;
      found.days += 1;
    }
    if (!rules) continue;
    const weekEnds = weekOf(item.date, rules.firstWeekday).to;
    const later = monthOfDay(weekEnds < input.upTo ? weekEnds : input.upTo);
    if (later.from === own.from) continue;
    const choices = await overtimeRulesOn(t.tx, orgId, later.from);
    if (choices.statutoryFloor || choices.statutoryHours) monthFor(later);
  }
  return { months: [...months.values()].sort((a, b) => a.from.localeCompare(b.from)), pending };
}

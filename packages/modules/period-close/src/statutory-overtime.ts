import { countingDutyRequests, dailyRecords, type DailyRecord } from '@solarhr/module-attendance';
import { overtimeClassesOn } from '@solarhr/module-people';
import { overtimeRulesOn, type OvertimeRules, type ScopedSession } from '@solarhr/core';
import type { StatutoryWorkFigures } from '@solarhr/db';
import type { RuleBook } from '@solarhr/rules';
import { readStatutoryRules, type StatutoryRules } from './policy';
import { periodStartOn } from './setting-months';
import { addDays } from './pure/dates';
import {
  roundOvertimeMinutes,
  statutoryMinutes,
  weekOf,
  type StatutoryMinutes,
  type StatutoryWorkDay,
} from './pure/statutory';

/*
 * The statutory overtime of the people classed eligible, for a period. It reads the weeks that touch
 * the period, so the days before it too: a week is worked out whole. It stands beside the company's
 * own count for HR to compare; whether it changes pay is the company's choice, kept with it.
 */

export interface StatutoryPerson {
  /** Kept with the row and the close, with no minutes too: it is the person's comparison. */
  figures: StatutoryWorkFigures;
  days: StatutoryWorkDay[];
  result: StatutoryMinutes;
  /** The days off before the period whose hours this period's figure includes. */
  carriedDates: string[];
  /** The days off behind each of `figures.offWeeks`, to count the claims made for them. */
  offWeekDates: { dates: string[]; carriedDates: string[] }[];
}

export interface StatutoryPeriod {
  rules: StatutoryRules;
  company: OvertimeRules;
  people: Map<string, StatutoryPerson>;
}

/**
 * Statutory overtime for the eligible among `classes`. Null when nobody is eligible, or no rule was in
 * force for the period's last day (a period before the Labour Codes).
 */
export async function statutoryPeriod(
  t: ScopedSession,
  book: RuleBook,
  period: { fromDate: string; toDate: string },
  eligibleIds: readonly string[],
  records: ReadonlyMap<string, readonly DailyRecord[]>,
  /** The last working day of those who are leaving. */
  lastDays: ReadonlyMap<string, string | null> = new Map(),
): Promise<StatutoryPeriod | null> {
  if (eligibleIds.length === 0) return null;
  const rules = readStatutoryRules(book, period.toDate);
  if (!rules) return null;
  const orgId = t.actor.orgId;
  const company = await overtimeRulesOn(t.tx, orgId, period.fromDate);
  const weekFrom = weekOf(period.fromDate, rules.firstWeekday).from;
  const earlier =
    weekFrom < period.fromDate
      ? await dailyRecords(t, {
          personIds: eligibleIds,
          from: weekFrom,
          to: addDays(period.fromDate, -1),
        })
      : [];
  // A day before the period counts its approved minutes only if the person was eligible then; its
  // hours count toward the week either way.
  const before = await overtimeClassesOn(t.tx, orgId, eligibleIds, weekFrom);
  const approvals = await countingDutyRequests(t, eligibleIds, weekFrom, period.toDate);
  // Whether the period before netted holiday pay off its own overtime of those days.
  const earlierRules =
    weekFrom < period.fromDate
      ? await overtimeRulesOn(t.tx, orgId, await periodStartOn(t, weekFrom))
      : null;
  const netted =
    earlierRules !== null &&
    earlierRules.weeklyOffMoney === 'larger' &&
    (earlierRules.statutoryFloor || earlierRules.statutoryHours);
  const people = new Map<string, StatutoryPerson>();
  for (const personId of eligibleIds) {
    const own = [
      ...earlier.filter((r) => r.personId === personId),
      ...(records.get(personId) ?? []),
    ];
    const days: StatutoryWorkDay[] = own.map((r) => {
      const kind = r.dayType === 'working' ? 'overtime' : 'off_day';
      const counts =
        r.workDate >= period.fromDate || before.get(personId)?.overtimeClass === 'eligible';
      const approved = counts ? approvals.get(`${personId}|${r.workDate}|${kind}`) : undefined;
      return {
        date: r.workDate,
        workedMinutes: r.workedMinutes,
        // Up to what was approved, as approved: rounding is of the time worked over, never of this.
        approvedMinutes: approved?.minutes ?? 0,
        dayOff: r.dayType !== 'working',
      };
    });
    const result = statutoryMinutes(
      days,
      { from: period.fromDate, to: period.toDate },
      rules,
      lastDays.get(personId) ?? null,
    );
    const weekly = result.weeks.some(
      (w) => w.topUpMinutes > 0 && w.paidOn >= period.fromDate && w.paidOn <= period.toDate,
    );
    const carriedDates =
      result.carriedMinutes > 0
        ? days.filter((d) => d.dayOff && d.date < period.fromDate).map((d) => d.date)
        : [];
    /** The daily overtime of those days, which the period before netted if its rules did. */
    const paidDaily = (dates: readonly string[]) =>
      netted
        ? days
            .filter((d) => dates.includes(d.date))
            .reduce(
              (sum, d) =>
                sum +
                Math.min(
                  roundOvertimeMinutes(Math.max(0, d.workedMinutes - rules.dailyMinutes), rules),
                  d.approvedMinutes,
                ),
              0,
            )
        : 0;
    people.set(personId, {
      days,
      result,
      carriedDates,
      offWeekDates: result.offWeeks.map(({ dates, carriedDates }) => ({ dates, carriedDates })),
      figures: {
        minutes: result.minutes,
        offDayMinutes: result.offDayMinutes,
        ...(result.offWeeks.length > 0
          ? {
              offWeeks: result.offWeeks.map((w) => ({
                minutes: w.minutes,
                claims: 0,
                earlierClaims: 0,
                paidDailyMinutes: paidDaily(w.carriedDates),
              })),
            }
          : {}),
        basis: weekly ? 'weekly' : 'daily',
        multipleHundredths: rules.multipleHundredths,
        rateMultipleHundredths: company.rateMultipleHundredths,
        dayDivisor: rules.dayDivisor,
        dailyMinutes: rules.dailyMinutes,
        weeklyOffMoney: company.weeklyOffMoney,
        statutoryFloor: company.statutoryFloor,
        statutoryHours: company.statutoryHours,
        versionIds: [...rules.versionIds],
      },
    });
  }
  return { rules, company, people };
}

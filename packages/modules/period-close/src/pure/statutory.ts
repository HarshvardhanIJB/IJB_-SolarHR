/*
 * Statutory overtime minutes for someone eligible for it. Pure: the days come in, minutes come out.
 * No statutory value is written here: the hours and the rounding steps are read from the
 * `worker_protection` pack by the caller.
 *
 * Each week (from midnight on Saturday) is worked out on a daily basis (each day's time over the daily
 * hours) and on a weekly basis (the week's time over the weekly hours), and the larger is taken.
 * Overtime counts only up to the minutes approved. Where a week crosses two pay periods, the daily
 * figures belong to the period of their day and any weekly top-up to the period where the week ends.
 */

export interface OvertimeRounding {
  /** A fraction of an hour from this many minutes counts as half an hour. */
  halfHourFromMinutes: number;
  /** A fraction above this many minutes counts as a whole hour. */
  hourAboveMinutes: number;
}

export interface StatutoryHours extends OvertimeRounding {
  dailyMinutes: number;
  weeklyMinutes: number;
  /** The weekday a week begins on, 0 for Sunday (midnight on Saturday, the Code's default). */
  firstWeekday?: number;
}

/** Overtime minutes rounded by the rule: only the fraction of an hour moves. */
export function roundOvertimeMinutes(minutes: number, rule: OvertimeRounding): number {
  if (!Number.isInteger(minutes) || minutes < 0)
    throw new RangeError('minutes must be a non-negative integer');
  const whole = minutes - (minutes % 60);
  const fraction = minutes % 60;
  if (fraction < rule.halfHourFromMinutes) return whole;
  return whole + (fraction > rule.hourAboveMinutes ? 60 : 30);
}

const DAY_MS = 86_400_000;
const at = (date: string) => Date.parse(`${date}T00:00:00Z`);
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The week a date falls in: seven days from the first weekday (Sunday unless said otherwise). */
export function weekOf(date: string, firstWeekday = 0): { from: string; to: string } {
  const back = (new Date(at(date)).getUTCDay() - firstWeekday + 7) % 7;
  const from = at(date) - back * DAY_MS;
  return { from: dayOf(from), to: dayOf(from + 6 * DAY_MS) };
}

export interface StatutoryWorkDay {
  date: string;
  /** Time worked, unpaid breaks already off. */
  workedMinutes: number;
  /** Minutes approved for the day; 0 where nothing was approved. */
  approvedMinutes: number;
  /** A day off the person worked: a weekly off or a public holiday. */
  dayOff: boolean;
}

export interface StatutoryWeek {
  from: string;
  to: string;
  workedMinutes: number;
  /** The approved daily excess of the week, all its days. */
  dailyMinutes: number;
  /** The approved weekly excess. */
  weeklyMinutes: number;
  /** What the weekly basis adds over the daily one, belonging where the week ends. */
  topUpMinutes: number;
  /** The day the top-up belongs to: the week's last, or a leaver's last working day before it. */
  paidOn: string;
  basis: 'daily' | 'weekly';
  /** Worked past the weekly hours, approved or not. */
  pastWeeklyHours: boolean;
}

export interface StatutoryMinutes {
  /** The days of the period with daily overtime. */
  days: { date: string; minutes: number }[];
  /** The weeks that touch the period. */
  weeks: StatutoryWeek[];
  /** The overtime of this period. */
  minutes: number;
  /** Of those, what working on days off added. */
  offDayMinutes: number;
  /** Of those, what days off from before the period added: a week that straddles its start. */
  carriedMinutes: number;
  /**
   * Week by week, what the week's days off added, and which days they were: holiday pay for a day
   * off is set only against what its own week added.
   */
  offWeeks: { from: string; minutes: number; dates: string[]; carriedDates: string[] }[];
}

function minutesOf(
  days: readonly StatutoryWorkDay[],
  period: { from: string; to: string },
  rule: StatutoryHours,
  lastDay: string | null,
): Omit<StatutoryMinutes, 'offDayMinutes' | 'carriedMinutes' | 'offWeeks'> {
  const weeks = new Map<string, StatutoryWorkDay[]>();
  for (const day of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    const key = weekOf(day.date, rule.firstWeekday).from;
    weeks.set(key, [...(weeks.get(key) ?? []), day]);
  }
  const inPeriod = (date: string) => date >= period.from && date <= period.to;
  const out: Omit<StatutoryMinutes, 'offDayMinutes' | 'carriedMinutes' | 'offWeeks'> = {
    days: [],
    weeks: [],
    minutes: 0,
  };
  for (const [from, list] of weeks) {
    const { to } = weekOf(from, rule.firstWeekday);
    if (to < period.from || from > period.to) continue;
    let daily = 0;
    let approved = 0;
    let worked = 0;
    for (const day of list) {
      const over = Math.max(0, day.workedMinutes - rule.dailyMinutes);
      const counted = Math.min(roundOvertimeMinutes(over, rule), day.approvedMinutes);
      daily += counted;
      approved += day.approvedMinutes;
      worked += day.workedMinutes;
      if (counted > 0 && inPeriod(day.date)) {
        out.days.push({ date: day.date, minutes: counted });
        out.minutes += counted;
      }
    }
    const weekly = Math.min(
      roundOvertimeMinutes(Math.max(0, worked - rule.weeklyMinutes), rule),
      approved,
    );
    const topUp = Math.max(0, weekly - daily);
    // Someone who leaves before the week ends is not there when it does: paid with their last month.
    const paidOn = lastDay !== null && lastDay >= from && lastDay < to ? lastDay : to;
    if (inPeriod(paidOn)) out.minutes += topUp;
    out.weeks.push({
      from,
      to,
      workedMinutes: worked,
      dailyMinutes: daily,
      weeklyMinutes: weekly,
      topUpMinutes: topUp,
      paidOn,
      basis: topUp > 0 ? 'weekly' : 'daily',
      pastWeeklyHours: worked > rule.weeklyMinutes,
    });
  }
  return out;
}

/**
 * The statutory overtime of a period. `days` holds every day worked in the weeks that touch the
 * period, so including days before it starts and after it ends. `lastDay` is a leaver's last working
 * day.
 */
export function statutoryMinutes(
  days: readonly StatutoryWorkDay[],
  period: { from: string; to: string },
  rule: StatutoryHours,
  lastDay: string | null = null,
): StatutoryMinutes {
  const all = minutesOf(days, period, rule, lastDay);
  const inPeriod = (date: string) => date >= period.from && date <= period.to;
  /** The period's minutes that came of one week. */
  const ofWeek = (result: typeof all, from: string) =>
    result.days
      .filter((d) => weekOf(d.date, rule.firstWeekday).from === from)
      .reduce((sum, d) => sum + d.minutes, 0) +
    result.weeks
      .filter((w) => w.from === from && inPeriod(w.paidOn))
      .reduce((sum, w) => sum + w.topUpMinutes, 0);
  /** What the days picked add to each week: its minutes less those without their work. */
  const addedBy = (pick: (d: StatutoryWorkDay) => boolean) => {
    const without = minutesOf(
      days.map((d) => (pick(d) ? { ...d, workedMinutes: 0, approvedMinutes: 0 } : d)),
      period,
      rule,
      lastDay,
    );
    return new Map(
      all.weeks.map((w) => [w.from, Math.max(0, ofWeek(all, w.from) - ofWeek(without, w.from))]),
    );
  };
  const total = (added: Map<string, number>) => [...added.values()].reduce((a, b) => a + b, 0);
  const offAdded = addedBy((d) => d.dayOff);
  const offWeeks = all.weeks.flatMap((w) => {
    const minutes = offAdded.get(w.from) ?? 0;
    if (minutes === 0) return [];
    const off = days
      .filter((d) => d.dayOff && weekOf(d.date, rule.firstWeekday).from === w.from)
      .map((d) => d.date);
    return [
      {
        from: w.from,
        minutes,
        dates: off.filter(inPeriod).sort(),
        carriedDates: off.filter((date) => date < period.from).sort(),
      },
    ];
  });
  return {
    ...all,
    offDayMinutes: total(offAdded),
    carriedMinutes: total(addedBy((d) => d.dayOff && d.date < period.from)),
    offWeeks,
  };
}

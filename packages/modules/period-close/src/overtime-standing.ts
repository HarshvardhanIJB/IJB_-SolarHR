import {
  countingDutyRequests,
  dailyRecords,
  loadDirectory,
  type OvertimeStanding,
} from '@solarhr/module-attendance';
import { overtimeClassesOn } from '@solarhr/module-people';
import { overtimeRulesOn, type ScopedSession } from '@solarhr/core';
import { policyBook, readOvertimeLimit, readStatutoryRules } from './policy';
import { statutoryPeriod } from './statutory-overtime';
import { limitWindow } from './pure';
import { weekOf } from './pure/statutory';

/*
 * Where an eligible person stands against the statutory hours, for whoever approves extra work: the
 * overtime worked in the quarter so far plus what is approved for days still to come, and the week's
 * hours. The ceiling is the lower of the central figure and the state's quarterly one. Nothing here
 * refuses: it says which figures the company has chosen to enforce.
 */

const clock = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
/** Minutes from one time of day to another, over midnight where it ends before it starts. */
const between = (from: string, to: string) => (clock(to) - clock(from) + 1440) % 1440;

export async function overtimeStanding(
  t: ScopedSession,
  query: { personId: string; date: string; today: string },
): Promise<OvertimeStanding | null> {
  const orgId = t.actor.orgId;
  const classes = await overtimeClassesOn(t.tx, orgId, [query.personId], query.date);
  if (classes.get(query.personId)?.overtimeClass !== 'eligible') return null;
  const book = await policyBook(t);
  const rules = readStatutoryRules(book, query.date);
  if (!rules) return null;
  const directory = await loadDirectory(t, [query.personId], query.date, query.date);
  const seat = directory.seatOf(query.personId, query.date);
  const state = readOvertimeLimit(book, query.date, seat?.stateCode ?? null);
  const limit = Math.min(
    rules.quarterLimitMinutes,
    (state?.window === 'quarter' ? state.limitMinutes : null) ?? Infinity,
  );
  const quarter = limitWindow(query.date, 'quarter', 4);
  const week = weekOf(query.date, rules.firstWeekday);
  const from = week.from < quarter.from ? week.from : quarter.from;
  const to = week.to > quarter.to ? week.to : quarter.to;
  const records = await dailyRecords(t, { personIds: [query.personId], from, to });
  const worked = await statutoryPeriod(
    t,
    book,
    { fromDate: quarter.from, toDate: quarter.to },
    [query.personId],
    new Map([[query.personId, records.filter((r) => r.workDate >= quarter.from)]]),
  );
  // Approved for days not yet worked: each could be overtime in full.
  const approvals = await countingDutyRequests(t, [query.personId], query.today, quarter.to);
  const done = new Set(records.filter((r) => r.workedMinutes > 0).map((r) => r.workDate));
  let ahead = 0;
  for (const [key, approval] of approvals) {
    const date = key.split('|')[1]!;
    if (date >= quarter.from && !done.has(date)) ahead += approval.minutes;
  }
  const inWeek = (date: string) => date >= week.from && date <= week.to;
  const own = records.find((r) => r.workDate === query.date);
  const shift = seat ? directory.rosterOf(query.personId, seat, query.date).shift : null;
  const rostered = own
    ? own.expectedMinutes
    : shift
      ? between(shift.start, shift.end) -
        shift.breaks.filter((b) => !b.paid).reduce((sum, b) => sum + between(b.start, b.end), 0)
      : 0;
  let weekOther = records
    .filter((r) => inWeek(r.workDate) && r.workDate !== query.date)
    .reduce((sum, r) => sum + r.workedMinutes, 0);
  for (const [key, approval] of approvals) {
    const date = key.split('|')[1]!;
    if (inWeek(date) && date !== query.date && !done.has(date)) weekOther += approval.minutes;
  }
  const company = await overtimeRulesOn(t.tx, orgId, query.date);
  return {
    quarterUsedMinutes: (worked?.people.get(query.personId)?.result.minutes ?? 0) + ahead,
    quarterLimitMinutes: limit,
    weekWorkedMinutes: records
      .filter((r) => inWeek(r.workDate))
      .reduce((sum, r) => sum + r.workedMinutes, 0),
    dailyMinutes: rules.dailyMinutes,
    weeklyMinutes: rules.weeklyMinutes,
    dayRosteredMinutes: rostered,
    weekOtherMinutes: weekOther,
    ceilingBinds: company.ceilingBinds,
    dailyBinds: company.dailyHoursBind,
    weeklyBinds: company.weeklyHoursBind,
  };
}

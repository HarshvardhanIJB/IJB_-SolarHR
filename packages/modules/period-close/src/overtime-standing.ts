import {
  countingDutyRequests,
  dailyRecords,
  isPeriodLocked,
  loadDirectory,
  type OvertimeStanding,
} from '@solarhr/module-attendance';
import { overtimeClassesOn } from '@solarhr/module-people';
import { overtimeRulesOn, type ScopedSession } from '@solarhr/core';
import { policyBook, readOvertimeLimit, readStatutoryRules } from './policy';
import { periodStartOn } from './setting-months';
import { statutoryPeriod } from './statutory-overtime';
import { limitWindow } from './pure';
import { weekOf } from './pure/statutory';

/*
 * Where an eligible person stands against the statutory hours, for whoever approves extra work: the
 * overtime worked in the quarter so far plus what is approved for days still to come, and the week's
 * hours. The ceiling is the lower of the central figure and the state's quarterly one. Nothing here
 * refuses: it says whether the company has chosen to enforce the ceiling.
 */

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
  // Approved for days with no work recorded yet: each could be overtime in full. A past day counts
  // too while its month is open, for its punches may still arrive.
  const approvals = await countingDutyRequests(t, [query.personId], quarter.from, quarter.to);
  const done = new Set(records.filter((r) => r.workedMinutes > 0).map((r) => r.workDate));
  let ahead = 0;
  for (const [key, approval] of approvals) {
    const date = key.split('|')[1]!;
    if (done.has(date)) continue;
    if (date < query.today && (await isPeriodLocked(t, { personId: query.personId, date })))
      continue;
    ahead += approval.minutes;
  }
  const company = await overtimeRulesOn(
    t.tx,
    orgId,
    await periodStartOn(t, query.date, seat?.legalEntityId ?? undefined),
  );
  return {
    quarterUsedMinutes: (worked?.people.get(query.personId)?.result.minutes ?? 0) + ahead,
    quarterLimitMinutes: limit,
    weekWorkedMinutes: records
      .filter((r) => r.workDate >= week.from && r.workDate <= week.to)
      .reduce((sum, r) => sum + r.workedMinutes, 0),
    dailyMinutes: rules.dailyMinutes,
    weeklyMinutes: rules.weeklyMinutes,
    ceilingBinds: company.ceilingBinds,
  };
}

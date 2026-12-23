import { describe, expect, it } from 'vitest';
import { addDays, addMonths, eachDay, monthOf, monthsBetween, weekday } from './clock';
import { HISTORY_MONTHS, newJoinerDay, periodPlan, taskMayStayOpen } from './timeline';

/*
 * Which attendance periods the story works out and closes, on every release day of two years, for the
 * demo's cycle (26th to 25th) and a calendar-month one. A release on any day leaves no period that
 * ended before it without its overtime, and none that ended three days before it open. And the joiner
 * of the month, whose manager still has the first-week goals to set on every one of those days.
 */

const DAYS = eachDay('2026-01-01', '2027-12-31');
/** The demo's weekly offs (Sundays, the 2nd and 4th Saturday) and its fixed holidays. */
const HOLIDAYS = ['01-26', '08-15', '10-02', '11-11', '12-25'];
const working = (date: string) => {
  const w = weekday(date);
  const week = Math.ceil(Number(date.slice(8, 10)) / 7);
  return w !== 0 && !(w === 6 && (week === 2 || week === 4)) && !HOLIDAYS.includes(date.slice(5));
};

describe.each([26, 1])('the periods of a cycle starting on day %i', (startDay) => {
  it('every ended period has its overtime worked out, on or before the release day', () => {
    for (const today of DAYS) {
      const months = monthsBetween(addMonths(monthOf(today), -HISTORY_MONTHS), monthOf(today));
      const plans = months.map((m) => ({ month: m, ...periodPlan(m, startDay, today, working) }));
      // The newest period that has ended is one of the story's months.
      const ended = plans.filter((p) => p.to < today);
      expect(ended.length, today).toBeGreaterThanOrEqual(HISTORY_MONTHS - 1);
      const newest = ended.at(-1)!;
      expect(addDays(newest.to, 1) <= today && addDays(newest.to, 32) > today, today).toBe(true);
      for (const p of plans) {
        if (p.to < today) {
          expect(p.overtimeOn, `${today} ${p.month}`).not.toBeNull();
          expect(p.overtimeOn! > p.to && p.overtimeOn! <= today, `${today} ${p.month}`).toBe(true);
        } else {
          expect(p.overtimeOn, `${today} ${p.month}`).toBeNull();
          expect(p.closeOn, `${today} ${p.month}`).toBeNull();
        }
      }
    }
  });

  it('a period is closed from the third day after its end once a working day has passed', () => {
    for (const today of DAYS) {
      const months = monthsBetween(addMonths(monthOf(today), -HISTORY_MONTHS), monthOf(today));
      for (const m of months) {
        const p = periodPlan(m, startDay, today, working);
        const after = eachDay(addDays(p.to, 1), addDays(today, -1)).filter(working);
        const due = addDays(p.to, 3) <= today && after.length > 0;
        expect(p.closeOn !== null, `${today} ${m}`).toBe(due);
        if (p.closeOn) {
          expect(p.closeOn > after[0]! && p.closeOn <= today, `${today} ${m}`).toBe(true);
          // Yesterday's last working day, where today's pending correction falls, is not in it.
          expect(after.at(-1)! > p.to, `${today} ${m}`).toBe(true);
          expect(p.overtimeOn! <= p.closeOn, `${today} ${m}`).toBe(true);
        }
      }
    }
  });
});

it('with the demo cycle, the 26th to the month end works out the period that just ended', () => {
  for (const today of ['2026-12-26', '2026-12-27', '2026-12-28', '2026-12-31', '2027-02-28']) {
    const p = periodPlan(monthOf(today), 26, today, working);
    expect(p.to < today, today).toBe(true);
    expect(p.overtimeOn, today).not.toBeNull();
  }
  expect(periodPlan('2026-12', 26, '2026-12-27', working).closeOn).toBeNull();
  // 26 December 2026 is a fourth Saturday and the 27th a Sunday: the 28th is the first working day.
  expect(periodPlan('2026-12', 26, '2026-12-28', working).closeOn).toBeNull();
  expect(periodPlan('2026-12', 26, '2026-12-29', working).closeOn).toBe('2026-12-29');
  expect(periodPlan('2026-12', 26, '2026-12-25', working).overtimeOn).toBeNull();
});

it('on every release day the joiner of the month leaves the manager one task a few days late', () => {
  for (const today of DAYS) {
    const joining = newJoinerDay(today);
    expect(joining <= today && monthOf(joining) === monthOf(today), `${today}: ${joining}`).toBe(
      true,
    );
    // The seeded first-week goals are due the day before the joining (joining's DEMO_TASKS).
    expect(taskMayStayOpen(addDays(joining, -1), today), `${today}: joins ${joining}`).toBe(true);
  }
  // 23 December 2026 is a Wednesday: four days before is a Saturday, so the joining is Friday the 18th.
  expect(newJoinerDay('2026-12-23')).toBe('2026-12-18');
  expect(taskMayStayOpen('2026-12-15', '2026-12-23')).toBe(false);
  expect(taskMayStayOpen('2026-12-23', '2026-12-23')).toBe(false);
});

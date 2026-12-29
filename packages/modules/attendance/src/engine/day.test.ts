import { describe, expect, it } from 'vitest';
import {
  computeDay,
  dayWindow,
  isWeeklyOff,
  iso,
  zonedMs,
  type DayInput,
  type DayPolicy,
  type PunchInput,
  type ShiftTimes,
} from './index';

/*
 * Day engine tests. Every number below is an INVENTED test fixture, not company policy: policy
 * values reach the engine as data (rule versions), never from code.
 */

const TZ = 'Asia/Kolkata';
const DATE = '2026-06-15'; // a Monday

const policy: DayPolicy = {
  graceMinutes: 10,
  earlyLeaveGraceMinutes: 10,
  halfDayMinMinutes: 240,
  fullDayMinMinutes: 420,
  lateHalfDayAfterMinutes: 90,
  earlyHalfDayBeforeMinutes: 120,
  autoCheckoutEnabled: true,
  autoCheckoutDelayMinutes: 60,
  versionIds: ['attendance_policy:test:1'],
};

const dayShift: ShiftTimes = {
  versionId: 'shift-day-v1',
  code: 'GEN',
  start: '09:00',
  end: '18:00',
  breaks: [{ start: '13:00', end: '14:00', paid: false }],
};

const at = (date: string, hhmm: string) => iso(zonedMs(date, hhmm, TZ));
let counter = 0;
const punch = (
  direction: 'in' | 'out',
  hhmm: string,
  extra: Partial<PunchInput> & { date?: string } = {},
): PunchInput => ({
  id: `p${String(++counter).padStart(4, '0')}`,
  at: at(extra.date ?? DATE, hhmm),
  direction,
  kind: 'office',
  source: 'web',
  ...extra,
});

function input(overrides: Partial<DayInput> = {}): DayInput {
  const date = overrides.date ?? DATE;
  const shift = overrides.shift === undefined ? dayShift : overrides.shift;
  return {
    date,
    timeZone: TZ,
    now: at('2026-06-16', '12:00'),
    shift,
    window: dayWindow({ date, timeZone: TZ, shift, previousShift: shift, nextShift: shift }),
    weeklyOff: false,
    holiday: null,
    leave: null,
    punches: [],
    markers: [],
    policy,
    limits: null,
    ...overrides,
  };
}

describe('worked time and thresholds', () => {
  it('counts a full day, excluding the unpaid break', () => {
    const r = computeDay(input({ punches: [punch('in', '09:00'), punch('out', '18:00')] }));
    expect(r.status).toBe('present');
    expect(r.workedMinutes).toBe(480);
    expect(r.expectedMinutes).toBe(480);
    expect(r.lateMinutes).toBe(0);
    expect(r.flags).toEqual([]);
  });

  it('keeps a paid break in worked time', () => {
    const paid = { ...dayShift, breaks: [{ start: '13:00', end: '14:00', paid: true }] };
    const r = computeDay(
      input({ shift: paid, punches: [punch('in', '09:00'), punch('out', '18:00')] }),
    );
    expect(r.workedMinutes).toBe(540);
  });

  it('is a half day between the half and full minimums', () => {
    const r = computeDay(input({ punches: [punch('in', '09:00'), punch('out', '14:30')] }));
    expect(r.workedMinutes).toBe(270); // 5.5h minus the 30 minutes of break inside
    expect(r.status).toBe('half_day');
    expect(r.flags).toContain('below_minimum_hours');
    expect(r.flags).toContain('early_leaving');
  });

  it('is absent below the half-day minimum but keeps the minutes', () => {
    const r = computeDay(input({ punches: [punch('in', '09:00'), punch('out', '11:00')] }));
    expect(r.status).toBe('absent');
    expect(r.workedMinutes).toBe(120);
    expect(r.flags).toContain('below_minimum_hours');
  });

  it('is absent with no punches on a finished working day', () => {
    const r = computeDay(input());
    expect(r.status).toBe('absent');
    expect(r.workedMinutes).toBe(0);
    expect(r.flags).not.toContain('not_in_yet');
    expect(r.dependsOnNow).toBe(false);
  });

  it('uses the thresholds exactly: the full-day minimum itself is a full day', () => {
    const exact = computeDay(input({ punches: [punch('in', '09:00'), punch('out', '16:00')] }));
    // 7h elapsed minus 1h unpaid break = 6h = 360 < 420
    expect(exact.workedMinutes).toBe(360);
    expect(exact.status).toBe('half_day');
    const atLimit = computeDay(input({ punches: [punch('in', '09:00'), punch('out', '17:00')] }));
    expect(atLimit.workedMinutes).toBe(420);
    expect(atLimit.status).toBe('present');
  });
});

describe('grace, late arrival and early leaving', () => {
  it('does not mark arrival within grace', () => {
    const r = computeDay(input({ punches: [punch('in', '09:10'), punch('out', '18:00')] }));
    expect(r.lateMinutes).toBe(0);
    expect(r.flags).not.toContain('late');
    expect(r.explanation.map((s) => s.code)).toContain('within_grace');
  });

  it('marks arrival beyond grace, counting from the shift start, and names the rule version', () => {
    const r = computeDay(input({ punches: [punch('in', '09:11'), punch('out', '18:00')] }));
    expect(r.lateMinutes).toBe(11);
    expect(r.flags).toContain('late');
    const step = r.explanation.find((s) => s.code === 'late')!;
    expect(step.params).toEqual({ lateMinutes: 11, graceMinutes: 10 });
    expect(step.versionIds).toEqual(['attendance_policy:test:1']);
    expect(r.versionIds).toContain('attendance_policy:test:1');
    expect(r.status).toBe('present');
  });

  it('turns very late arrival into a half day when policy says so', () => {
    const r = computeDay(
      input({
        policy: { ...policy, fullDayMinMinutes: 360 },
        punches: [punch('in', '10:45'), punch('out', '18:00')],
      }),
    );
    expect(r.lateMinutes).toBe(105);
    expect(r.workedMinutes).toBe(375);
    expect(r.status).toBe('half_day');
    expect(r.flags).toContain('half_day_late');
  });

  it('does not turn lateness into a half day when that rule is off', () => {
    const r = computeDay(
      input({
        policy: { ...policy, lateHalfDayAfterMinutes: 0 },
        punches: [punch('in', '09:45'), punch('out', '18:00')],
      }),
    );
    expect(r.flags).toContain('late');
    expect(r.flags).not.toContain('half_day_late');
    expect(r.status).toBe('present');
  });

  it('marks early leaving beyond the early-leave grace', () => {
    const r = computeDay(input({ punches: [punch('in', '09:00'), punch('out', '17:30')] }));
    expect(r.earlyMinutes).toBe(30);
    expect(r.flags).toContain('early_leaving');
    expect(r.status).toBe('present');
    const within = computeDay(input({ punches: [punch('in', '09:00'), punch('out', '17:50')] }));
    expect(within.earlyMinutes).toBe(0);
  });

  it('turns leaving long before the end into a half day when policy says so', () => {
    const r = computeDay(
      input({
        policy: { ...policy, fullDayMinMinutes: 300 },
        punches: [punch('in', '09:00'), punch('out', '15:30')],
      }),
    );
    expect(r.earlyMinutes).toBe(150);
    expect(r.status).toBe('half_day');
    expect(r.flags).toContain('half_day_early');
  });
});

describe('punch order, duplicates and open days', () => {
  it('sorts out-of-order input by time', () => {
    const r = computeDay(input({ punches: [punch('out', '18:00'), punch('in', '09:00')] }));
    expect(r.status).toBe('present');
    expect(r.workedMinutes).toBe(480);
  });

  it('ignores a repeated check-in (the first stays) and flags it', () => {
    const r = computeDay(
      input({ punches: [punch('in', '09:00'), punch('in', '09:05'), punch('out', '18:00')] }),
    );
    expect(r.firstIn).toBe(at(DATE, '09:00'));
    expect(r.workedMinutes).toBe(480);
    expect(r.flags).toContain('duplicate_in');
  });

  it('lets the last of repeated check-outs win', () => {
    const r = computeDay(
      input({ punches: [punch('in', '09:00'), punch('out', '17:00'), punch('out', '18:00')] }),
    );
    expect(r.lastOut).toBe(at(DATE, '18:00'));
    expect(r.workedMinutes).toBe(480);
    expect(r.flags).toContain('duplicate_out');
  });

  it('ignores a check-out with nothing open', () => {
    const r = computeDay(input({ punches: [punch('out', '08:30')] }));
    expect(r.flags).toContain('out_without_in');
    expect(r.workedMinutes).toBe(0);
  });

  it('pairs several in/out sessions in a day', () => {
    const r = computeDay(
      input({
        punches: [
          punch('in', '09:00'),
          punch('out', '12:00'),
          punch('in', '14:00'),
          punch('out', '18:00'),
        ],
      }),
    );
    expect(r.workedMinutes).toBe(420);
    expect(r.status).toBe('present');
  });

  it('is in progress today, with a provisional present status', () => {
    const r = computeDay(input({ now: at(DATE, '11:00'), punches: [punch('in', '09:05')] }));
    expect(r.status).toBe('present');
    expect(r.flags).toContain('in_progress');
    expect(r.workedMinutes).toBe(115);
    expect(r.dependsOnNow).toBe(true);
    expect(r.autoCheckoutAt).toBe(at(DATE, '19:00'));
  });

  it('says "not in yet" for a working day that has not started being worked', () => {
    const r = computeDay(input({ now: at(DATE, '08:00') }));
    expect(r.status).toBe('absent');
    expect(r.flags).toContain('not_in_yet');
    expect(r.dependsOnNow).toBe(true);
  });

  it('flags a missing check-out once the automatic check-out time has passed and counts nothing', () => {
    const r = computeDay(input({ now: at(DATE, '19:30'), punches: [punch('in', '09:00')] }));
    expect(r.flags).toContain('missing_out');
    expect(r.flags).toContain('auto_checkout_pending');
    expect(r.workedMinutes).toBe(0);
    expect(r.autoCheckoutAt).toBe(at(DATE, '19:00'));
  });

  it('does not set an automatic check-out when policy has it off', () => {
    const r = computeDay(
      input({
        policy: { ...policy, autoCheckoutEnabled: false },
        now: at('2026-06-16', '00:30'),
        punches: [punch('in', '09:00')],
      }),
    );
    expect(r.autoCheckoutAt).toBeNull();
    expect(r.flags).toContain('in_progress');
  });

  it('shows the system check-out the worker added and flags it', () => {
    const r = computeDay(
      input({ punches: [punch('in', '09:00'), punch('out', '18:00', { source: 'system' })] }),
    );
    expect(r.flags).toContain('auto_checkout');
    expect(r.status).toBe('present');
    expect(r.autoCheckoutAt).toBeNull();
  });
});

describe('shifts crossing midnight', () => {
  const night: ShiftTimes = {
    versionId: 'night-v1',
    code: 'NGT',
    start: '22:00',
    end: '06:00',
    breaks: [],
  };

  it('belongs to the day it starts, including punches after midnight', () => {
    const shift = night;
    const date = '2026-06-15';
    const punches = [punch('in', '21:55', { date }), punch('out', '06:05', { date: '2026-06-16' })];
    const r = computeDay(
      input({
        date,
        shift,
        now: at('2026-06-16', '12:00'),
        punches,
        window: dayWindow({ date, timeZone: TZ, shift, previousShift: shift, nextShift: shift }),
      }),
    );
    expect(r.status).toBe('present');
    expect(r.workedMinutes).toBe(490);
    expect(r.expectedMinutes).toBe(480);
    expect(r.lateMinutes).toBe(0);
  });

  it('puts the same punches in the next day’s window? no: they stay with the starting day', () => {
    const next = dayWindow({
      date: '2026-06-16',
      timeZone: TZ,
      shift: night,
      previousShift: night,
      nextShift: night,
    });
    const outAt = at('2026-06-16', '06:05');
    expect(outAt >= next.from && outAt < next.to).toBe(false);
    const own = dayWindow({
      date: '2026-06-15',
      timeZone: TZ,
      shift: night,
      previousShift: night,
      nextShift: night,
    });
    expect(outAt >= own.from && outAt < own.to).toBe(true);
  });

  it('marks late and early against the shift ends on both days', () => {
    const date = '2026-06-15';
    const r = computeDay(
      input({
        date,
        shift: night,
        punches: [punch('in', '22:30', { date }), punch('out', '05:00', { date: '2026-06-16' })],
        window: dayWindow({
          date,
          timeZone: TZ,
          shift: night,
          previousShift: night,
          nextShift: night,
        }),
      }),
    );
    expect(r.lateMinutes).toBe(30);
    expect(r.earlyMinutes).toBe(60);
  });

  it('adjacent windows never overlap for back-to-back shifts', () => {
    const a = dayWindow({
      date: '2026-06-15',
      timeZone: TZ,
      shift: dayShift,
      previousShift: dayShift,
      nextShift: dayShift,
    });
    const b = dayWindow({
      date: '2026-06-16',
      timeZone: TZ,
      shift: dayShift,
      previousShift: dayShift,
      nextShift: dayShift,
    });
    expect(a.to).toBe(b.from);
  });

  it('uses the calendar day when there is no shift', () => {
    const w = dayWindow({
      date: DATE,
      timeZone: TZ,
      shift: null,
      previousShift: null,
      nextShift: null,
    });
    expect(w.from).toBe(at(DATE, '00:00'));
    expect(w.to).toBe(at('2026-06-16', '00:00'));
  });
});

describe('weekly off, holiday, leave and presence kinds', () => {
  it('is a weekly off with no punches', () => {
    const r = computeDay(input({ weeklyOff: true }));
    expect(r.status).toBe('weekly_off');
    expect(r.offDayWork).toBeNull();
    expect(r.flags).toEqual([]);
  });

  it('records work on a weekly off and offers a claim', () => {
    const r = computeDay(
      input({ weeklyOff: true, punches: [punch('in', '09:00'), punch('out', '17:00')] }),
    );
    expect(r.status).toBe('weekly_off');
    expect(r.flags).toContain('worked_on_weekly_off');
    expect(r.offDayWork).toEqual({ kind: 'weekly_off', workedMinutes: 420 });
    expect(r.lateMinutes).toBe(0);
  });

  it('a holiday beats a weekly off', () => {
    const r = computeDay(input({ weeklyOff: true, holiday: { label: 'Founders day' } }));
    expect(r.status).toBe('holiday');
    expect(r.holidayLabel).toBe('Founders day');
  });

  it('records work on a holiday', () => {
    const r = computeDay(
      input({
        holiday: { label: 'Founders day' },
        punches: [punch('in', '10:00'), punch('out', '16:00')],
      }),
    );
    expect(r.flags).toContain('worked_on_holiday');
    expect(r.offDayWork?.kind).toBe('holiday');
  });

  it('a full-day leave is on leave; work on it is flagged', () => {
    const leave = { portion: 'full' as const, label: 'Casual leave' };
    expect(computeDay(input({ leave })).status).toBe('on_leave');
    const worked = computeDay(
      input({ leave, punches: [punch('in', '09:00'), punch('out', '18:00')] }),
    );
    expect(worked.status).toBe('on_leave');
    expect(worked.flags).toContain('worked_on_leave');
  });

  it('a half-day leave plus a worked half is a present day; without work it is a half day', () => {
    const leave = { portion: 'second_half' as const, label: 'Casual leave' };
    const halfWorked = computeDay(
      input({ leave, punches: [punch('in', '09:00'), punch('out', '14:00')] }),
    );
    expect(halfWorked.status).toBe('present');
    expect(halfWorked.flags).toContain('half_day_leave');
    const none = computeDay(input({ leave }));
    expect(none.status).toBe('half_day');
  });

  it('work-from-home punches give a work-from-home day', () => {
    const r = computeDay(
      input({
        punches: [punch('in', '09:00', { kind: 'wfh' }), punch('out', '18:00', { kind: 'wfh' })],
      }),
    );
    expect(r.status).toBe('work_from_home');
  });

  it('on-duty punches give an on-duty day', () => {
    const r = computeDay(
      input({
        punches: [
          punch('in', '09:00', { kind: 'on_duty' }),
          punch('out', '18:00', { kind: 'on_duty' }),
        ],
      }),
    );
    expect(r.status).toBe('on_duty');
  });

  it('a whole-day marker credits the expected time with the marker’s kind', () => {
    const wfh = computeDay(input({ markers: [{ id: 'm1', kind: 'wfh' }] }));
    expect(wfh.status).toBe('work_from_home');
    expect(wfh.workedMinutes).toBe(480);
    expect(wfh.flags).toContain('regularised');
    expect(computeDay(input({ markers: [{ id: 'm2', kind: 'on_duty' }] })).status).toBe('on_duty');
  });

  it('flags regularised punches', () => {
    const r = computeDay(
      input({
        punches: [punch('in', '09:00'), punch('out', '18:00', { source: 'regularisation' })],
      }),
    );
    expect(r.flags).toContain('regularised');
  });

  it('flags a punch outside the boundary without changing the status', () => {
    const r = computeDay(
      input({
        punches: [punch('in', '09:00', { locationStatus: 'outside' }), punch('out', '18:00')],
      }),
    );
    expect(r.flags).toContain('outside_boundary');
    expect(r.status).toBe('present');
  });
});

describe('statutory limits are flags only', () => {
  const limits = {
    dailyMinutes: 540,
    spreadOverMinutes: 600,
    versionIds: ['working_hours:test:1'],
  };
  it('flags hours above the daily limit and a long spread-over', () => {
    const r = computeDay(
      input({
        limits,
        punches: [punch('in', '08:00'), punch('out', '20:00')],
        now: at('2026-06-16', '12:00'),
      }),
    );
    expect(r.workedMinutes).toBe(660);
    expect(r.flags).toContain('over_daily_hours');
    expect(r.flags).toContain('over_spread_over');
    expect(r.versionIds).toContain('working_hours:test:1');
    expect(r.status).toBe('present');
  });
  it('does nothing within limits', () => {
    const r = computeDay(input({ limits, punches: [punch('in', '09:00'), punch('out', '18:00')] }));
    expect(r.flags).toEqual([]);
    expect(r.versionIds).not.toContain('working_hours:test:1');
  });
});

describe('a rule change in the middle of the month', () => {
  it('applies the policy in force on each day, with its version id', () => {
    const before = computeDay(
      input({
        date: '2026-06-12',
        punches: [
          punch('in', '09:20', { date: '2026-06-12' }),
          punch('out', '18:00', { date: '2026-06-12' }),
        ],
      }),
    );
    const later: DayPolicy = {
      ...policy,
      graceMinutes: 30,
      versionIds: ['attendance_policy:test:2'],
    };
    const after = computeDay(
      input({
        date: '2026-06-15',
        policy: later,
        punches: [punch('in', '09:20'), punch('out', '18:00')],
      }),
    );
    expect(before.flags).toContain('late');
    expect(before.versionIds).toEqual(['attendance_policy:test:1']);
    expect(after.flags).not.toContain('late');
    expect(after.explanation.find((s) => s.code === 'within_grace')?.versionIds).toEqual([
      'attendance_policy:test:2',
    ]);
  });
});

describe('purity', () => {
  it('returns identical records for identical input and does not change the input', () => {
    const base = input({ punches: [punch('in', '09:15'), punch('out', '17:00')] });
    const copy = JSON.stringify(base);
    const a = computeDay(base);
    const b = computeDay(base);
    expect(a).toEqual(b);
    expect(JSON.stringify(base)).toBe(copy);
  });

  it('ends with the final status in the explanation', () => {
    const r = computeDay(input({ punches: [punch('in', '09:00'), punch('out', '18:00')] }));
    expect(r.explanation.at(-1)).toEqual({
      code: 'status',
      params: { status: 'present' },
      versionIds: [],
    });
  });
});

describe('weekly-off patterns', () => {
  it('matches every week or only chosen weeks of the month', () => {
    const sundays = [{ weekday: 0, weeks: null }];
    expect(isWeeklyOff('2026-06-14', sundays)).toBe(true);
    expect(isWeeklyOff('2026-06-15', sundays)).toBe(false);
    const saturdays = [{ weekday: 6, weeks: [2, 4] }];
    expect(isWeeklyOff('2026-06-13', saturdays)).toBe(true); // second Saturday
    expect(isWeeklyOff('2026-06-06', saturdays)).toBe(false); // first
    expect(isWeeklyOff('2026-06-27', saturdays)).toBe(true); // fourth
    expect(isWeeklyOff('2026-06-20', saturdays)).toBe(false); // third
  });
});

describe('the automatic check-out and a check-out the person made', () => {
  // A device read is stored with source `device`; the engine treats it as any other punch.
  const device = 'device' as PunchInput['source'];
  const automatic = () => punch('out', '18:00', { source: 'system' });
  const day = (...punches: PunchInput[]) => computeDay(input({ punches }));

  it('keeps a device check-out that is earlier than the automatic one', () => {
    const r = day(
      punch('in', '09:00', { source: device }),
      punch('out', '17:00', { source: device }),
      automatic(),
    );
    expect(r.lastOut).toBe(at(DATE, '17:00'));
    expect(r.workedMinutes).toBe(420);
    expect(r.flags).not.toContain('auto_checkout');
    expect(r.flags).not.toContain('duplicate_out');
  });

  it('keeps a corrected check-out that is earlier than the automatic one', () => {
    const r = day(
      punch('in', '09:00'),
      punch('out', '16:30', { source: 'regularisation' }),
      automatic(),
    );
    expect(r.lastOut).toBe(at(DATE, '16:30'));
    expect(r.flags).toContain('regularised');
    expect(r.flags).not.toContain('auto_checkout');
  });

  it('takes a later check-out of the person’s over the automatic one', () => {
    const r = day(punch('in', '09:00'), automatic(), punch('out', '20:00'));
    expect(r.lastOut).toBe(at(DATE, '20:00'));
    expect(r.flags).not.toContain('auto_checkout');
    // As before the change: the later check-out also counts as a second one.
    expect(r.flags).toContain('duplicate_out');
  });

  it('leaves a day with only the automatic check-out as it was', () => {
    const r = day(punch('in', '09:00'), automatic());
    expect(r.lastOut).toBe(at(DATE, '18:00'));
    expect(r.flags).toContain('auto_checkout');
    expect(r.flags).not.toContain('duplicate_out');
  });
});

import { describe, expect, it } from 'vitest';
import {
  absenceSpells,
  accrueForPeriod,
  applySandwich,
  checkNotice,
  checkToldManager,
  compOffExpiry,
  compOffMilli,
  countLeaveDays,
  encashableMilli,
  isJoined,
  leaveYearOf,
  moneyRulesChanged,
  typeRulesSchema,
  occasionProblems,
  pausedDates,
  periodOf,
  previousLeaveYear,
  readTypeRules,
  rotationCycles,
  sandwichBridges,
  stretchOf,
  weekdayOf,
  workedCredit,
  workedMilli,
  applyRounding,
  yearEndAmounts,
  type DayMark,
  type Span,
} from './index';

/* The edges of the company-set leave rules. Every figure here is invented. 2030-03-04 is a Monday. */

const isOff = (date: string) => weekdayOf(date) === 0 || weekdayOf(date) === 6;
const span = (id: string, fromDate: string, toDate: string, over: Partial<Span> = {}): Span => ({
  id,
  typeCode: 'EL',
  fromDate,
  toDate,
  startPortion: 'full',
  endPortion: 'full',
  milliDays: 1000,
  ...over,
});
const count = (from: string, to: string) =>
  countLeaveDays({
    from,
    to,
    startPortion: 'full',
    endPortion: 'full',
    isWeeklyOff: isOff,
    holidayOn: () => null,
  }).days;
const total = (days: readonly { milliDays: number }[]) => days.reduce((s, d) => s + d.milliDays, 0);

describe('the leave year', () => {
  it('follows the chosen first month', () => {
    expect(leaveYearOf('2030-03-31', 4)).toEqual({ from: '2029-04-01', to: '2030-03-31' });
    expect(leaveYearOf('2030-04-01', 4)).toEqual({ from: '2030-04-01', to: '2031-03-31' });
    expect(leaveYearOf('2030-12-31', 1)).toEqual({ from: '2030-01-01', to: '2030-12-31' });
    expect(previousLeaveYear('2030-04-01', 4)).toEqual({ from: '2029-04-01', to: '2030-03-31' });
  });
  it('sets the quarters and the yearly period', () => {
    expect(periodOf('quarterly', '2030-05-10', 4)).toMatchObject({
      from: '2030-04-01',
      to: '2030-06-30',
    });
    expect(periodOf('quarterly', '2030-02-10', 4)).toMatchObject({
      from: '2030-01-01',
      to: '2030-03-31',
    });
    expect(periodOf('yearly', '2030-02-10', 4)).toMatchObject({
      from: '2029-04-01',
      to: '2030-03-31',
    });
  });
});

describe('the sandwich rule', () => {
  it('counts the enclosed weekend and not the one it only touches', () => {
    // Friday to Tuesday encloses one weekend; the weekend after Tuesday's week is untouched.
    const days = applySandwich(count('2030-03-08', '2030-03-12'), []);
    expect(total(days)).toBe(5000);
    expect(days.filter((d) => d.sandwiched).map((d) => d.date)).toEqual([
      '2030-03-09',
      '2030-03-10',
    ]);
    // Saturday to Monday: the weekend comes before the first working day, so it is not counted.
    expect(total(applySandwich(count('2030-03-09', '2030-03-11'), []))).toBe(1000);
    // Thursday to Sunday: the weekend comes after the last working day.
    expect(total(applySandwich(count('2030-03-07', '2030-03-10'), []))).toBe(2000);
  });

  it('counts the days off between two requests of the type', () => {
    const friday = { ...span('a', '2030-03-08', '2030-03-08'), countedDates: ['2030-03-08'] };
    const monday = span('b', '2030-03-11', '2030-03-11');
    const bridges = sandwichBridges(monday, [friday], isOff);
    expect(bridges.map((b) => b.date)).toEqual(['2030-03-09', '2030-03-10']);
    const days = applySandwich(
      count('2030-03-11', '2030-03-11'),
      bridges.map((b) => ({ ...b, label: null })),
    );
    expect(total(days)).toBe(3000);
    expect(days.map((d) => d.date)).toEqual(['2030-03-09', '2030-03-10', '2030-03-11']);
  });
});

describe('joined requests', () => {
  it('are joined by days off, not by a working day or a half day at work', () => {
    const friday = span('a', '2030-03-08', '2030-03-08');
    expect(isJoined(span('b', '2030-03-11', '2030-03-11'), friday, isOff)).toBe(true);
    expect(isJoined(span('b', '2030-03-12', '2030-03-12'), friday, isOff)).toBe(false);
    expect(
      isJoined(
        span('b', '2030-03-11', '2030-03-11'),
        { ...friday, startPortion: 'first_half', endPortion: 'first_half' },
        isOff,
      ),
    ).toBe(false);
  });
  it('make one stretch', () => {
    const stretch = stretchOf(
      span('c', '2030-03-12', '2030-03-12'),
      [span('a', '2030-03-08', '2030-03-08'), span('b', '2030-03-11', '2030-03-11')],
      isOff,
      () => true,
    );
    expect(stretch).toMatchObject({ from: '2030-03-08', to: '2030-03-12', milliDays: 3000 });
  });
});

describe('asking ahead', () => {
  const base = {
    tiers: [
      { moreThanDays: 0, amount: 7, unit: 'days' as const },
      { moreThanDays: 5, amount: 15, unit: 'days' as const },
    ],
    today: '2030-03-04',
    now: new Date('2030-03-04T06:00:00Z'),
    shiftStart: (d: string) => new Date(`${d}T03:30:00Z`),
    isOff,
  };
  it('uses the longer notice only above the length it names', () => {
    expect(checkNotice({ ...base, fromDate: '2030-03-11', milliDays: 5000 })).toBeNull();
    expect(checkNotice({ ...base, fromDate: '2030-03-11', milliDays: 5500 })).toEqual({
      amount: 15,
      unit: 'days',
      earliest: '2030-03-19',
    });
    expect(checkNotice({ ...base, fromDate: '2030-03-10', milliDays: 1000 })?.earliest).toBe(
      '2030-03-11',
    );
  });
  it('counts working days or hours', () => {
    const working = [{ moreThanDays: 0, amount: 5, unit: 'working_days' as const }];
    expect(
      checkNotice({ ...base, tiers: working, fromDate: '2030-03-08', milliDays: 1000 })?.earliest,
    ).toBe('2030-03-11');
    expect(
      checkNotice({ ...base, tiers: working, fromDate: '2030-03-11', milliDays: 1000 }),
    ).toBeNull();
    const day = [{ moreThanDays: 0, amount: 24, unit: 'hours' as const }];
    // 06:00 UTC on the 4th is under 24 hours before the shift of the 5th.
    expect(
      checkNotice({ ...base, tiers: day, fromDate: '2030-03-05', milliDays: 1000 }),
    ).not.toBeNull();
    expect(
      checkNotice({ ...base, tiers: day, fromDate: '2030-03-06', milliDays: 1000 }),
    ).toBeNull();
  });
  it('needs the manager told in time for emergency leave', () => {
    const shiftStart = new Date('2030-03-04T03:30:00Z');
    const late = { withinHours: 2, shiftStart, now: new Date('2030-03-05T06:00:00Z') };
    expect(
      checkToldManager({ ...late, now: new Date('2030-03-04T05:00:00Z'), toldAt: null }),
    ).toBeNull();
    expect(checkToldManager({ ...late, toldAt: null })).toBe('tellMissing');
    expect(checkToldManager({ ...late, toldAt: new Date('2030-03-04T05:30:00Z') })).toBeNull();
    expect(checkToldManager({ ...late, toldAt: new Date('2030-03-04T05:31:00Z') })).toBe(
      'toldLate',
    );
  });
});

describe('the year end', () => {
  it('carries up to the cap and pays out or lapses the excess', () => {
    const at = { policyCapMilli: 45000, balanceAtEndMilli: 38500 };
    expect(
      yearEndAmounts({ ...at, rule: { mode: 'carry', capDays: 30, excess: 'encash' } }),
    ).toEqual({ closingMilli: 38500, carryMilli: 30000, lapseMilli: 0, encashMilli: 8500 });
    expect(
      yearEndAmounts({ ...at, rule: { mode: 'carry', capDays: 30, excess: 'lapse' } }),
    ).toMatchObject({ lapseMilli: 8500, encashMilli: 0 });
    expect(
      yearEndAmounts({ ...at, rule: { mode: 'carry', capDays: null, excess: 'lapse' } }),
    ).toMatchObject({ carryMilli: 38500, lapseMilli: 0 });
  });
  it('moves nothing where the old year holds nothing', () => {
    expect(
      yearEndAmounts({ rule: { mode: 'lapse' }, policyCapMilli: 0, balanceAtEndMilli: -500 }),
    ).toEqual({ closingMilli: 0, carryMilli: 0, lapseMilli: 0, encashMilli: 0 });
  });
  it('keeps what must stay and the yearly limit when paying out on request', () => {
    const input = {
      availableMilli: 20000,
      pendingMilli: 2000,
      keepMilli: 10000,
      maxPerYearMilli: 15000,
      usedThisYearMilli: 0,
    };
    expect(encashableMilli(input)).toBe(8000);
    expect(encashableMilli({ ...input, usedThisYearMilli: 12000 })).toBe(3000);
    expect(encashableMilli({ ...input, keepMilli: 30000 })).toBe(0);
  });
});

describe('accrual by days worked and the pause', () => {
  const lwp = (from: string, days: number) => {
    const out = new Map<string, number>();
    let d = new Date(`${from}T00:00:00Z`);
    while (out.size < days) {
      const date = d.toISOString().slice(0, 10);
      if (!isOff(date)) out.set(date, 1000);
      d = new Date(d.getTime() + 86_400_000);
    }
    return out;
  };
  const year = { yearFrom: '2030-01-01', yearTo: '2030-12-31', upTo: '2030-12-31', isOff };

  it('pauses after the N-th day of one stretch, days off included', () => {
    const paused = pausedDates({
      ...year,
      rule: { lwpDays: 5, counting: 'stretch' },
      lwp: lwp('2030-03-04', 7),
    });
    // Five days (4th to 8th) are within the limit; the weekend and the two days after are paused.
    expect([...paused].sort()).toEqual(['2030-03-09', '2030-03-10', '2030-03-11', '2030-03-12']);
    const broken = new Map([...lwp('2030-03-04', 4), ...lwp('2030-03-11', 3)]);
    expect(
      pausedDates({ ...year, rule: { lwpDays: 5, counting: 'stretch' }, lwp: broken }).size,
    ).toBe(0);
    // The same days in one leave year pass the limit, and accrual stays stopped to the year's end.
    const counted = pausedDates({
      ...year,
      rule: { lwpDays: 5, counting: 'leave_year' },
      lwp: broken,
    });
    expect(counted.has('2030-03-11')).toBe(false);
    expect(counted.has('2030-03-12')).toBe(true);
    expect(counted.has('2030-12-31')).toBe(true);
  });

  it('leaves the paused days out of a monthly credit', () => {
    const result = accrueForPeriod({
      period: periodOf('monthly', '2030-04-01'),
      joinDate: '2020-01-01',
      exitDate: null,
      balanceMilli: 0,
      paused: new Set(
        Array.from({ length: 15 }, (_, i) => `2030-04-${String(i + 1).padStart(2, '0')}`),
      ),
      segments: [
        {
          from: '2030-04-01',
          to: '2030-04-30',
          eligible: true,
          annualMilli: 24000,
          minServiceDays: 0,
          proration: 'daily',
          rounding: 'none',
          capMilli: 0,
          versionIds: ['v'],
        },
      ],
    });
    expect(result.milli).toBe(1000);
    expect(result.explanation.map((x) => x.code)).toContain('accrual.paused');
  });

  it('accrues by days worked across a month of leave without pay', () => {
    // April 2030: 22 working days, the first 16 of them leave without pay, the rest worked.
    const working = Array.from(
      { length: 30 },
      (_, i) => `2030-04-${String(i + 1).padStart(2, '0')}`,
    ).filter((date) => !isOff(date));
    const unpaid = new Map(working.slice(0, 16).map((date) => [date, 1000]));
    const paused = pausedDates({
      rule: { lwpDays: 15, counting: 'stretch' },
      lwp: unpaid,
      isOff,
      yearFrom: '2030-01-01',
      yearTo: '2030-12-31',
      upTo: '2030-04-30',
    });
    const records = working.map((workDate) => ({
      workDate,
      status: unpaid.has(workDate) ? 'on_leave' : 'present',
    }));
    expect(paused.has(working[15]!)).toBe(true);
    expect(workedMilli(records, paused)).toBe((working.length - 16) * 1000);
    expect(
      workedCredit({
        workedMilliInYear: workedMilli(records, paused) + 14_000,
        perDays: 20,
        creditedMilliInYear: 0,
        round: (n, d) => applyRounding(n, d, 'down_half'),
        roomMilli: null,
      }).creditMilli,
    ).toBe(1000);
  });

  it('credits one day for every N days worked and carries the remainder', () => {
    const round = (n: bigint, d: bigint) => applyRounding(n, d, 'down_half');
    const first = workedCredit({
      workedMilliInYear: 22000,
      perDays: 20,
      creditedMilliInYear: 0,
      round,
      roomMilli: null,
    });
    expect(first).toEqual({ earnedMilli: 1000, creditMilli: 1000 });
    expect(
      workedCredit({
        workedMilliInYear: 40000,
        perDays: 20,
        creditedMilliInYear: 1000,
        round,
        roomMilli: 500,
      }),
    ).toEqual({ earnedMilli: 2000, creditMilli: 500 });
  });
});

describe('compensatory days', () => {
  const bands = [
    { fromHours: 8, toHours: null, day: 1 as const },
    { fromHours: 4, toHours: 6, day: 0.5 as const },
  ];
  it('follows the bands at their edges', () => {
    expect(compOffMilli(480, bands)).toBe(1000);
    expect(compOffMilli(479, bands)).toBe(0);
    expect(compOffMilli(360, bands)).toBe(500);
    expect(compOffMilli(361, bands)).toBe(0);
    expect(compOffMilli(240, bands)).toBe(500);
    expect(compOffMilli(239, bands)).toBe(0);
  });
  it('expires from the day worked or the approval', () => {
    const at = { workDate: '2030-01-01', approvedOn: '2030-01-11', validityDays: 60 };
    expect(compOffExpiry({ ...at, validFrom: 'work_date' })).toBe('2030-03-02');
    expect(compOffExpiry({ ...at, validFrom: 'approval' })).toBe('2030-03-12');
    expect(compOffExpiry({ ...at, validityDays: 0, validFrom: 'approval' })).toBeNull();
  });
});

describe('site rotation', () => {
  it('never counts a day that has earned a block, whatever has changed since', () => {
    const dayAt = () => 'counts' as const;
    const spent = [{ from: '2026-01-11', to: '2026-01-20' }];
    // Ten days before and nine after: not enough until the tenth unspent day.
    expect(
      rotationCycles({ from: '2026-01-01', upTo: '2026-01-20', cycleDays: 15, dayAt, spent }),
    ).toEqual([]);
    expect(
      rotationCycles({ from: '2026-01-01', upTo: '2026-01-25', cycleDays: 15, dayAt, spent }),
    ).toEqual([{ number: 1, from: '2026-01-01', to: '2026-01-25' }]);
  });

  it('earns a block for each unbroken cycle; one day away starts again', () => {
    const run = (away: string[]) =>
      rotationCycles({
        from: '2030-01-01',
        upTo: '2030-03-31',
        cycleDays: 30,
        dayAt: (d) => (away.includes(d) ? 'breaks' : 'counts'),
      });
    expect(run([]).map((c) => c.to)).toEqual(['2030-01-30', '2030-03-01', '2030-03-31']);
    expect(run(['2030-01-30'])).toEqual([
      { number: 1, from: '2030-01-31', to: '2030-03-01' },
      { number: 2, from: '2030-03-02', to: '2030-03-31' },
    ]);
  });
});

describe('a change of leave year', () => {
  const starts = [{ from: '2031-04-01', month: 4 }];
  it('ends the year before early and starts the new one on the date', () => {
    expect(leaveYearOf('2031-02-10', starts)).toEqual({ from: '2031-01-01', to: '2031-03-31' });
    expect(leaveYearOf('2031-04-01', starts)).toEqual({ from: '2031-04-01', to: '2032-03-31' });
    expect(previousLeaveYear('2031-05-01', starts)).toEqual({
      from: '2031-01-01',
      to: '2031-03-31',
    });
    expect(periodOf('yearly', '2031-02-10', starts)).toMatchObject({ months: 3 });
    expect(periodOf('quarterly', '2031-02-10', starts)).toMatchObject({
      from: '2031-01-01',
      to: '2031-03-31',
      months: 3,
    });
  });
});

describe('unapproved absence', () => {
  it('counts working days in a row, over days off', () => {
    const days = (marks: string) =>
      [...marks].map((m, i) => ({
        date: `2030-03-${String(i + 4).padStart(2, '0')}`,
        mark: (m === 'a' ? 'absent' : m === '-' ? 'off' : 'other') as DayMark,
      }));
    expect(absenceSpells(days('aaaaa--aa'), 7)).toEqual([
      { from: '2030-03-04', to: '2030-03-12', workingDays: 7 },
    ]);
    expect(absenceSpells(days('aaaaa--a.a'), 7)).toEqual([]);
  });
});

describe('conditions of an occasion', () => {
  const input = {
    confirmed: true,
    fromDate: '2030-03-10',
    eventDate: '2030-03-01',
    relation: null,
    milliDays: 3000,
    prior: [],
  };
  const paternity = { maxOccasions: 2, eventWithinDays: 30, daysPerOccasion: 5 };
  it('limits the times, the window and the days of each', () => {
    expect(occasionProblems({ ...input, rules: paternity })).toEqual([]);
    expect(
      occasionProblems({ ...input, rules: paternity, fromDate: '2030-04-01' }).map((p) => p.code),
    ).toEqual(['tooLongAfterEvent']);
    expect(
      occasionProblems({
        ...input,
        rules: paternity,
        prior: [{ eventDate: '2030-03-01', milliDays: 3000 }],
      }).map((p) => p.code),
    ).toEqual(['overOccasion']);
    expect(
      occasionProblems({
        ...input,
        rules: paternity,
        prior: [
          { eventDate: '2027-01-01', milliDays: 5000 },
          { eventDate: '2028-01-01', milliDays: 5000 },
        ],
      }).map((p) => p.code),
    ).toEqual(['occasionsUsed']);
  });
  it('checks confirmation and the listed relations', () => {
    expect(
      occasionProblems({
        ...input,
        confirmed: false,
        rules: { confirmedOnly: true, relations: ['Parent'] },
        relation: 'Cousin',
      }).map((p) => p.code),
    ).toEqual(['notConfirmed', 'relationMissing']);
  });
});

describe('stored rules', () => {
  it('refuses keys it does not know, at any depth, and knows which rules move money', () => {
    expect(typeRulesSchema.safeParse({ sandwhich: true }).success).toBe(false);
    expect(typeRulesSchema.safeParse({ yearEnd: { mode: 'lapse', capDays: 3 } }).success).toBe(
      false,
    );
    expect(moneyRulesChanged({ notWith: ['EL'] }, {})).toBe(false);
    // Each of these changes the days taken or who approves.
    for (const rules of [
      { sandwich: true },
      { dayUnit: 'calendar' },
      { daysPerOccasion: 5 },
      { statutory: 'maternity' },
      { twoApprovals: true },
    ] as const) {
      expect(moneyRulesChanged({}, rules)).toBe(true);
      expect(moneyRulesChanged(rules, {})).toBe(true);
    }
    expect(moneyRulesChanged({}, { yearEnd: { mode: 'lapse' } })).toBe(true);
  });
  it('reads nothing from an empty or unreadable object', () => {
    expect(readTypeRules({})).toEqual({});
    expect(readTypeRules(null)).toEqual({});
    expect(readTypeRules({ sandwich: 'yes' })).toEqual({});
    expect(readTypeRules({ sandwich: true })).toEqual({ sandwich: true });
  });
});

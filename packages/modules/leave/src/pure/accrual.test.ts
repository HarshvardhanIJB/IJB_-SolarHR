import { describe, expect, it } from 'vitest';
import { accrueForPeriod, periodOf, periodsStartingBetween, type PolicySegment } from './index';

/** Invented test policy: the numbers are fixtures, not company policy. */
const segment = (over: Partial<PolicySegment> = {}): PolicySegment => ({
  from: '2026-01-01',
  to: '2026-12-31',
  eligible: true,
  annualMilli: 12_000,
  minServiceDays: 0,
  proration: 'daily',
  rounding: 'none',
  capMilli: 0,
  versionIds: ['pack:v1'],
  ...over,
});
const month = (date: string) => periodOf('monthly', date);

describe('accrual periods', () => {
  it('finds the month, quarter and year of a date', () => {
    expect(periodOf('monthly', '2026-02-10')).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
      months: 1,
    });
    expect(periodOf('quarterly', '2026-05-10')).toEqual({
      from: '2026-04-01',
      to: '2026-06-30',
      months: 3,
    });
    expect(periodOf('yearly', '2026-05-10')).toEqual({
      from: '2026-01-01',
      to: '2026-12-31',
      months: 12,
    });
  });
  it('lists the periods that start inside a range', () => {
    expect(
      periodsStartingBetween('monthly', '2026-01-15', '2026-04-01').map((p) => p.from),
    ).toEqual(['2026-02-01', '2026-03-01', '2026-04-01']);
    expect(periodsStartingBetween('quarterly', '2026-01-01', '2026-12-31')).toHaveLength(4);
  });
});

describe('accrual of a full period', () => {
  it('is one twelfth of the year for a month, whatever its length', () => {
    for (const date of ['2026-01-10', '2026-02-10', '2026-04-10']) {
      const r = accrueForPeriod({
        period: month(date),
        joinDate: '2020-01-01',
        exitDate: null,
        segments: [segment()],
        balanceMilli: 0,
      });
      expect(r.milli).toBe(1000);
      expect(r.explanation[0]!.code).toBe('accrual.base');
      expect(r.versionIds).toEqual(['pack:v1']);
    }
  });
  it('is a quarter of the year for a quarter and all of it for a year', () => {
    expect(
      accrueForPeriod({
        period: periodOf('quarterly', '2026-04-10'),
        joinDate: '2020-01-01',
        exitDate: null,
        segments: [segment()],
        balanceMilli: 0,
      }).milli,
    ).toBe(3000);
    expect(
      accrueForPeriod({
        period: periodOf('yearly', '2026-04-10'),
        joinDate: '2020-01-01',
        exitDate: null,
        segments: [segment()],
        balanceMilli: 0,
      }).milli,
    ).toBe(12_000);
  });
});

describe('mid-period joiner', () => {
  const input = {
    period: month('2026-03-01'),
    exitDate: null,
    segments: [segment()],
    balanceMilli: 0,
  };
  it('is prorated by the days employed', () => {
    const r = accrueForPeriod({ ...input, joinDate: '2026-03-16' });
    expect(r.milli).toBe(Math.round((12_000 * 16) / (12 * 31)));
    expect(r.explanation.map((e) => e.code)).toContain('accrual.joined_mid_period');
  });
  it('is nothing before the joining date', () => {
    const r = accrueForPeriod({ ...input, joinDate: '2026-04-01' });
    expect(r.milli).toBe(0);
    expect(r.explanation[0]!.code).toBe('accrual.not_joined');
  });
  it('is the whole month when joining on its first day', () => {
    expect(accrueForPeriod({ ...input, joinDate: '2026-03-01' }).milli).toBe(1000);
  });
  it('can wait for a full period when the policy says so', () => {
    const only = [segment({ proration: 'full_period_only' })];
    expect(accrueForPeriod({ ...input, segments: only, joinDate: '2026-03-02' }).milli).toBe(0);
    expect(
      accrueForPeriod({ ...input, segments: only, joinDate: '2026-03-02' }).explanation.map(
        (e) => e.code,
      ),
    ).toContain('accrual.full_period_required');
    expect(accrueForPeriod({ ...input, segments: only, joinDate: '2026-03-01' }).milli).toBe(1000);
  });
  it('stops at the last day of employment', () => {
    const r = accrueForPeriod({ ...input, joinDate: '2020-01-01', exitDate: '2026-03-10' });
    expect(r.milli).toBe(Math.round((12_000 * 10) / (12 * 31)));
    expect(
      accrueForPeriod({ ...input, joinDate: '2020-01-01', exitDate: '2026-02-20' }).explanation[0]!
        .code,
    ).toBe('accrual.left');
  });
});

describe('eligibility after a qualifying time', () => {
  const base = { exitDate: null, balanceMilli: 0 };
  const rule = [segment({ minServiceDays: 90 })];
  it('accrues nothing until the qualifying time has passed, and says when it will', () => {
    const r = accrueForPeriod({
      ...base,
      period: month('2026-03-01'),
      joinDate: '2026-02-01',
      segments: rule,
    });
    expect(r.milli).toBe(0);
    expect(r.explanation[0]).toMatchObject({
      code: 'accrual.waiting',
      params: { eligibleFrom: '2026-05-02' },
    });
  });
  it('counts only the days after the qualifying time in the month it is reached', () => {
    // 2026-02-01 + 90 days = 2026-05-02: 30 eligible days in May
    const r = accrueForPeriod({
      ...base,
      period: month('2026-05-01'),
      joinDate: '2026-02-01',
      segments: rule,
    });
    expect(r.milli).toBe(Math.round((12_000 * 30) / (12 * 31)));
    expect(r.explanation.map((e) => e.code)).toEqual(
      expect.arrayContaining(['accrual.waiting', 'accrual.base']),
    );
  });
  it('is the whole month afterwards', () => {
    expect(
      accrueForPeriod({
        ...base,
        period: month('2026-06-01'),
        joinDate: '2026-02-01',
        segments: rule,
      }).milli,
    ).toBe(1000);
  });
  it('accrues nothing for a grade that is not eligible', () => {
    const r = accrueForPeriod({
      ...base,
      period: month('2026-06-01'),
      joinDate: '2020-01-01',
      segments: [segment({ eligible: false })],
    });
    expect(r.milli).toBe(0);
    expect(r.explanation[0]!.code).toBe('accrual.not_eligible');
  });
  it('says so when no policy applies', () => {
    const r = accrueForPeriod({
      ...base,
      period: month('2026-06-01'),
      joinDate: '2020-01-01',
      segments: [],
    });
    expect(r).toMatchObject({ milli: 0, explanation: [{ code: 'accrual.no_policy' }] });
  });
});

describe('caps', () => {
  const run = (balanceMilli: number, capMilli: number) =>
    accrueForPeriod({
      period: month('2026-06-01'),
      joinDate: '2020-01-01',
      exitDate: null,
      segments: [segment({ capMilli })],
      balanceMilli,
    });
  it('leaves a credit under the cap alone', () => expect(run(5000, 10_000).milli).toBe(1000));
  it('trims a credit that would pass the cap', () => {
    const r = run(9500, 10_000);
    expect(r.milli).toBe(500);
    expect(r.explanation.at(-1)).toMatchObject({
      code: 'accrual.capped',
      params: { creditedMilli: 500 },
    });
  });
  it('credits nothing at or above the cap', () => {
    expect(run(10_000, 10_000).milli).toBe(0);
    expect(run(12_000, 10_000).milli).toBe(0);
  });
  it('treats 0 as no cap', () => expect(run(999_000, 0).milli).toBe(1000));
});

describe('rounding comes from the policy', () => {
  const at = (rounding: PolicySegment['rounding']) =>
    accrueForPeriod({
      period: month('2026-03-01'),
      joinDate: '2026-03-16',
      exitDate: null,
      segments: [segment({ rounding })],
      balanceMilli: 0,
    });
  // exact value: 12000 * 16 / 372 = 516.129...
  it('rounds to the nearest thousandth, half day or whole day', () => {
    expect(at('none').milli).toBe(516);
    expect(at('nearest_half').milli).toBe(500);
    expect(at('down_half').milli).toBe(500);
    expect(at('nearest_whole').milli).toBe(1000);
    expect(at('down_whole').milli).toBe(0);
  });
  it('explains a rounding that changed the amount', () => {
    expect(at('nearest_half').explanation.map((e) => e.code)).toContain('accrual.rounded');
    expect(at('none').explanation.map((e) => e.code)).not.toContain('accrual.rounded');
  });
});

describe('a rule change in the middle of the year', () => {
  const before = segment({ to: '2026-06-30', annualMilli: 12_000, versionIds: ['pack:v1'] });
  const after = segment({ from: '2026-07-01', annualMilli: 18_000, versionIds: ['pack:v2'] });
  const segments = [before, after];
  const common = { joinDate: '2020-01-01', exitDate: null, balanceMilli: 0 };
  it('uses the rule in force for each month', () => {
    expect(accrueForPeriod({ ...common, segments, period: month('2026-06-01') })).toMatchObject({
      milli: 1000,
      versionIds: ['pack:v1'],
    });
    expect(accrueForPeriod({ ...common, segments, period: month('2026-07-01') })).toMatchObject({
      milli: 1500,
      versionIds: ['pack:v2'],
    });
  });
  it('mixes both rules for a quarter that spans the change, naming both versions', () => {
    // Q2 is all old, Q3 all new; a period spanning the change: a quarterly period starting 2026-04 with the change on 05-16
    const mid = [
      segment({ to: '2026-05-15', annualMilli: 12_000, versionIds: ['pack:v1'] }),
      segment({ from: '2026-05-16', annualMilli: 24_000, versionIds: ['pack:v2'] }),
    ];
    const r = accrueForPeriod({
      ...common,
      segments: mid,
      period: periodOf('quarterly', '2026-04-01'),
    });
    // old: 12000*3*45/(12*91) ; new: 24000*3*46/(12*91)
    expect(r.milli).toBe(Math.round((12_000 * 3 * 45 + 24_000 * 3 * 46) / (12 * 91)));
    expect(r.versionIds.sort()).toEqual(['pack:v1', 'pack:v2']);
  });
});

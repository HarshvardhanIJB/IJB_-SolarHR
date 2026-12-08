/**
 * GOLDEN CASES for gratuity and statutory bonus (WP-37) on the frozen, INVENTED rules of
 * fixtures/frozen-settlement.ts. Every expected figure is worked out by hand in the comment above
 * it: gratuity = last wage × 15 / 26 × years counted, rounded to the rupee, at most ₹20,00,000;
 * a part year counts when it is MORE than 6 whole months; 5 years needed (1 for fixed-term), none
 * on death or disablement. Bonus: each month's bonus wage nil above ₹21,000, else at most
 * max(₹7,000, minimum wage); the year's sum × the rate (clamped 8.33–20 %), rounded to the rupee,
 * at least ₹100, only with 30 days worked.
 */
import { describe, expect, it } from 'vitest';
import {
  computeBonus,
  computeGratuity,
  gratuityAccrual,
  serviceLength,
  type BonusMonth,
} from '../index';
import { settlementBook } from './fixtures/frozen-settlement';

const book = settlementBook();
const noProRata = settlementBook({ proRata: false });
const IN = { country: 'IN' };
const rs = (r: number) => BigInt(r) * 100n;

describe('service length', () => {
  it('counts whole months, clamping the day to the month end', () => {
    expect(serviceLength('2021-12-10', '2026-12-08')).toMatchObject({
      completedYears: 4,
      extraMonths: 11,
      extraDays: 29,
    });
    expect(serviceLength('2021-12-10', '2026-12-09')).toMatchObject({
      completedYears: 5,
      extraMonths: 0,
      extraDays: 0,
    });
    // 31 Jan + one month is 28 Feb (clamped): service to 26 Feb is no month, to 27 Feb one month,
    // to 28 Feb one month and a day.
    expect(serviceLength('2026-01-31', '2026-02-26')).toMatchObject({ months: 0, extraDays: 27 });
    expect(serviceLength('2026-01-31', '2026-02-27')).toMatchObject({ months: 1, extraDays: 0 });
    expect(serviceLength('2026-01-31', '2026-02-28')).toMatchObject({ months: 1, extraDays: 1 });
  });
});

describe('gratuity golden cases', () => {
  const base = {
    scope: IN,
    isFixedTerm: false,
    deathOrDisablement: false,
  };

  it('just under five years: not eligible, nil', () => {
    // Joined 10 Dec 2021, last day 8 Dec 2026: 4 years 11 months (and 29 days) = 4.9167 < 5.
    const g = computeGratuity(book, {
      ...base,
      joiningDate: '2021-12-10',
      lastWorkingDay: '2026-12-08',
      lastWage: rs(40000),
    });
    expect(g.eligible).toBe(false);
    expect(g.serviceYears).toBe('4.9167');
    expect(g.amount).toBe(0n);
  });

  it('just over five years: 40,000 × 15 / 26 × 5', () => {
    // Joined 10 Dec 2021, last day 9 Dec 2026: exactly 5 years.
    // 40,000 × 15 / 26 × 5 = 30,00,000 / 26 = 1,15,384.615… → ₹1,15,385.
    const g = computeGratuity(book, {
      ...base,
      joiningDate: '2021-12-10',
      lastWorkingDay: '2026-12-09',
      lastWage: rs(40000),
    });
    expect(g.eligible).toBe(true);
    expect(g.countableYears).toBe('5');
    expect(g.amount).toBe(11538500n);
  });

  it('part year: six months do not count, seven do', () => {
    // Joined 1 Jan 2019. Last day 30 Jun 2026: 7 years 6 months → 7 years counted;
    // 30,000 × 15 / 26 × 7 = 31,50,000 / 26 = 1,21,153.846… → ₹1,21,154.
    const six = computeGratuity(book, {
      ...base,
      joiningDate: '2019-01-01',
      lastWorkingDay: '2026-06-30',
      lastWage: rs(30000),
    });
    expect(six.service).toMatchObject({ completedYears: 7, extraMonths: 6 });
    expect(six.countableYears).toBe('7');
    expect(six.amount).toBe(12115400n);
    // Last day 31 Jul 2026: 7 years 7 months → 8 years; 30,000 × 15 / 26 × 8 = 36,00,000 / 26 =
    // 1,38,461.538… → ₹1,38,462.
    const seven = computeGratuity(book, {
      ...base,
      joiningDate: '2019-01-01',
      lastWorkingDay: '2026-07-31',
      lastWage: rs(30000),
    });
    expect(seven.countableYears).toBe('8');
    expect(seven.amount).toBe(13846200n);
  });

  it('ceiling reached', () => {
    // 25 years at ₹4,00,000: 4,00,000 × 15 / 26 × 25 = 57,69,230.77 → capped at ₹20,00,000.
    const g = computeGratuity(book, {
      ...base,
      joiningDate: '2001-04-01',
      lastWorkingDay: '2026-03-31',
      lastWage: rs(400000),
    });
    expect(g.countableYears).toBe('25');
    expect(g.amount).toBe(200000000n);
    expect(g.ceilingReached).toBe(true);
  });

  it('death in service waives the five years', () => {
    // Joined 1 Mar 2024, died 20 Nov 2026: 2 years 8 months (20 days) → 3 years counted.
    // 36,000 × 15 / 26 × 3 = 16,20,000 / 26 = 62,307.69… → ₹62,308. Without the waiver: nil.
    const input = {
      ...base,
      joiningDate: '2024-03-01',
      lastWorkingDay: '2026-11-20',
      lastWage: rs(36000),
    };
    const death = computeGratuity(book, { ...input, deathOrDisablement: true });
    expect(death.eligible).toBe(true);
    expect(death.countableYears).toBe('3');
    expect(death.amount).toBe(6230800n);
    expect(computeGratuity(book, input).amount).toBe(0n);
  });

  it('fixed-term employee: pro rata on and off', () => {
    // Joined 1 Jan 2025, contract ended 30 Jun 2026: 1 year 6 months; fixed-term needs 1 year.
    // Pro rata on: 1.5 years → 26,000 × 15 / 26 × 1.5 = ₹22,500.
    const input = {
      ...base,
      isFixedTerm: true,
      joiningDate: '2025-01-01',
      lastWorkingDay: '2026-06-30',
      lastWage: rs(26000),
    };
    const on = computeGratuity(book, input);
    expect(on.eligible).toBe(true);
    expect(on.countableYears).toBe('1.5');
    expect(on.amount).toBe(2250000n);
    // Pro rata off: six months do not round up → 1 year → 26,000 × 15 / 26 = ₹15,000.
    const off = computeGratuity(noProRata, input);
    expect(off.countableYears).toBe('1');
    expect(off.amount).toBe(1500000n);
  });

  it('monthly accrual is the change in the liability (a part year crossing six months)', () => {
    // Joined 1 Jan 2020 at ₹52,000. 30 Jun 2026: 6 years 6 months → 6 years: 52,000 × 15 / 26 × 6
    // = ₹1,80,000. 31 Jul 2026: 6 years 7 months → 7 years: ₹2,10,000. Accrual July = ₹30,000.
    const a = gratuityAccrual(book, {
      scope: IN,
      joiningDate: '2020-01-01',
      isFixedTerm: false,
      monthEnd: '2026-07-31',
      previousMonthEnd: '2026-06-30',
      wage: rs(52000),
      previousWage: rs(52000),
      accrueBeforeEligibility: true,
    });
    expect(a.opening).toBe(18000000n);
    expect(a.closing).toBe(21000000n);
    expect(a.accrual).toBe(3000000n);
  });

  it('monthly accrual with a pro-rata provision policy moves every month', () => {
    // Policy: wage × 15 / 26 × completed months / 12, capped. Joined 1 Jan 2020 at ₹52,000:
    // 30 Jun 2026 = 78 months → 52,000 × 15 / 26 × 78 / 12 = ₹1,95,000;
    // 31 Jul 2026 = 79 months → 30,000 × 79 / 12 = ₹1,97,500. Accrual July = ₹2,500.
    const a = gratuityAccrual(book, {
      scope: IN,
      joiningDate: '2020-01-01',
      isFixedTerm: false,
      monthEnd: '2026-07-31',
      previousMonthEnd: '2026-06-30',
      wage: rs(52000),
      previousWage: rs(52000),
      accrueBeforeEligibility: true,
      provisionFormula:
        'min(round_rupee(wage * gratuity.days_wages_per_year / gratuity.days_divisor * service_years), gratuity.ceiling)',
    });
    expect(a.opening).toBe(19500000n);
    expect(a.closing).toBe(19750000n);
    expect(a.accrual).toBe(250000n);
  });

  it('accrual before eligibility follows the policy switch', () => {
    // Joined 1 Jan 2024: 2 years 6 months on 30 Jun 2026 (2 years), 2 years 7 months on 31 Jul
    // (3 years) at ₹26,000: liability 30,000 → 45,000; not eligible, so nil when the switch is off.
    const input = {
      scope: IN,
      joiningDate: '2024-01-01',
      isFixedTerm: false,
      monthEnd: '2026-07-31',
      previousMonthEnd: '2026-06-30',
      wage: rs(26000),
      previousWage: rs(26000),
    };
    expect(gratuityAccrual(book, { ...input, accrueBeforeEligibility: true }).accrual).toBe(
      1500000n,
    );
    expect(gratuityAccrual(book, { ...input, accrueBeforeEligibility: false }).accrual).toBe(0n);
  });
});

const year = (
  from: string,
  count: number,
  wage: number,
  days = '30',
  minimumWage = 0,
): BonusMonth[] => {
  const [y, m] = from.split('-').map(Number) as [number, number];
  return Array.from({ length: count }, (_, i) => {
    const idx = y * 12 + (m - 1) + i;
    const yy = (idx - (idx % 12)) / 12;
    const mm = (idx % 12) + 1;
    return {
      periodFrom: `${yy}-${String(mm).padStart(2, '0')}-01`,
      bonusWage: rs(wage),
      daysWorked: days,
      minimumWageMonthly: rs(minimumWage),
    };
  });
};

describe('statutory bonus golden cases', () => {
  const run = (months: BonusMonth[], ratePercent = '12') =>
    computeBonus(book, {
      scope: IN,
      date: '2026-03-31',
      months,
      ratePercent,
      exGratia: { formula: 'round_rupee(year_wages * 10 / 100)', monthlyCap: rs(7000) },
    });

  it('full year', () => {
    // Apr 2025 – Mar 2026 at ₹15,000 (≤ 21,000): each month counts ₹7,000 → 84,000 × 12 % = ₹10,080.
    const b = run(year('2025-04', 12, 15000));
    expect(b.yearBonusWages).toBe(8400000n);
    expect(b.daysWorked).toBe('360');
    expect(b.rateApplied).toBe('12');
    expect(b.bonus).toBe(1008000n);
    expect(b.exGratia).toBe(0n);
    expect(b.exclusion).toBeNull();
  });

  it('part year (joined in November)', () => {
    // Nov 2025 – Mar 2026: 5 × 7,000 = 35,000 × 12 % = ₹4,200.
    const b = run(year('2025-11', 5, 15000));
    expect(b.bonus).toBe(420000n);
  });

  it('under the days-worked minimum', () => {
    // One month, 25 days worked: wages 7,000, but 25 < 30 days → no bonus.
    const b = run(year('2026-03', 1, 15000, '25'));
    expect(b.yearBonusWages).toBe(700000n);
    expect(b.bonus).toBe(0n);
    expect(b.exclusion).toBe('below_days');
  });

  it('above the eligibility wage: ex-gratia only, on its own line', () => {
    // ₹30,000 every month (> 21,000): no statutory bonus. Ex-gratia (policy): each month capped at
    // ₹7,000 → 84,000 × 10 % = ₹8,400.
    const b = run(year('2025-04', 12, 30000));
    expect(b.bonus).toBe(0n);
    expect(b.exclusion).toBe('above_wage');
    expect(b.exGratiaWages).toBe(8400000n);
    expect(b.exGratia).toBe(840000n);
  });

  it('clamps the chosen rate and uses the minimum wage when it is higher', () => {
    // Rate 25 % is clamped to 20 %: 84,000 × 20 % = ₹16,800.
    expect(run(year('2025-04', 12, 15000), '25').bonus).toBe(1680000n);
    // Minimum wage ₹9,000 > ₹7,000: 12 × 9,000 = 1,08,000 × 12 % = ₹12,960.
    expect(run(year('2025-04', 12, 15000, '30', 9000)).bonus).toBe(1296000n);
  });
});

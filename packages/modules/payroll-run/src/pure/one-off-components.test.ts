import { describe, expect, it } from 'vitest';
import {
  computeEmployee,
  salaryTaxCalculator,
  type EmployeeResult,
  type PayrollPolicy,
  type PeriodInput,
  type SalaryVersion,
  type StatutorySettings,
} from '@solarhr/payroll';
import { statutoryBook } from '@solarhr/rules/packs';
import { SALARY_DAYS_WORKED } from '../constants';
import { assembleInput, type AssembleArgs, type EarlierRow } from './assemble';

/*
 * A one-off row (an off-cycle award, a supplementary one-off row) pays only what was put on it:
 * never a salary component, prorated or not. Through the assembly into the engine, with the seeded
 * (unverified) statutory packs: an invented person with basic and two allowances paid in full
 * whatever the days (conveyance and mobile, as the seeded grade structure marks them). Earnings are
 * asserted, not the statutory deductions, which follow the seeded values.
 */

const book = statutoryBook();
const policy: PayrollPolicy = {
  proration: { method: 'calendar_days' },
  formulas: {
    prorate: 'round_rupee(full_amount * payable_days / basis_days)',
    apportion: 'round_rupee(amount * part_days / total_days)',
    averageDailyWage: 'round_up_rupee(wage / days)',
    tdsInstalment: 'round_rupee(remaining_tax / remaining_periods)',
  },
  recoveryPriority: [],
};
const statutory: StatutorySettings = {
  pf: { restrictToCeiling: true, epsMember: true, ageYears: 30 },
  esi: { coveredEarlierInPeriod: false, isDisabled: false, withinDisabilityWaiver: false },
  professionalTax: { isWoman: false, exempt: false },
  lwf: { applicable: true },
  minimumWage: null,
};
const pay = (category: string, prorate: boolean) => ({ category, prorate, taxable: true });
const salary: SalaryVersion = {
  effectiveFrom: '2024-01-01',
  components: [
    { name: 'basic', formula: '₹30000', pay: pay('basic', true) },
    { name: 'conveyance', formula: '₹1600', pay: pay('conveyance', false) },
    { name: 'mobile', formula: '₹500', pay: pay('other_allowances', false) },
  ],
  variables: {},
};

function run(over: Partial<AssembleArgs>): EmployeeResult {
  return compute(over).result;
}

function compute(over: Partial<AssembleArgs>) {
  const { input } = assembleInput({
    mode: 'full',
    period: { from: '2026-08-01', to: '2026-08-31', payDate: '2026-08-31' },
    employeeId: 'e1',
    joiningDate: '2024-01-01',
    exitDate: null,
    scope: { country: 'IN', state: 'MH', entity: 'ACME' },
    salary: [salary],
    salaryRange: [salary],
    statutory,
    time: { lopMilli: 0, workingDays: null, lateLop: [], reversals: [] },
    policy,
    tax: {
      regime: 'new',
      ageBand: 'below_60',
      resident: true,
      taxYear: '2026-27',
      claims: {},
      previousEmployers: [],
    },
    taxYear: { start: '2026-04-01', end: '2027-03-31' },
    esiPeriodNumber: '1',
    earlier: [],
    oneOffEarnings: [],
    deductions: [],
    skipMonthlyLevies: true,
    ...over,
  });
  return { input, result: computeEmployee(book, input, { taxCalculator: salaryTaxCalculator }) };
}

/** A computed row as an earlier locked row of a run. */
function locked(over: Partial<AssembleArgs>, runId: string): EarlierRow {
  const { input, result } = compute(over);
  const { history: _h, ...stored } = input;
  void _h;
  return {
    rowId: `${runId}-row`,
    runId,
    kind: 'regular',
    mode: 'full',
    lockedAt: '2026-08-31T12:00:00.000Z',
    input: stored as PeriodInput,
    result,
    reversalsApplied: [],
  };
}

/** The same person with basic only (no flat allowances): what the award alone comes to. */
const basicOnly: SalaryVersion = { ...salary, components: [salary.components[0]!] };

const earnings = (r: EmployeeResult) =>
  Object.fromEntries(
    r.lines.filter((l) => l.effect === 'earning' && l.amount !== 0n).map((l) => [l.code, l.amount]),
  );
const award = [
  {
    code: 'adj.spot_award.1',
    labelKey: 'Spot award',
    amount: 10_000_00n,
    category: 'other_allowances',
    taxable: true,
  },
];

describe('a one-off row pays only what was put on it', () => {
  it('the regular August row pays basic and both flat allowances', () => {
    expect(earnings(run({}))).toEqual({
      'earning.basic': 30_000_00n,
      'earning.conveyance': 1_600_00n,
      'earning.mobile': 500_00n,
    });
  });

  it('an off-cycle award on 20 Aug pays the award only, not the flat allowances again', () => {
    const r = run({
      mode: 'one_off',
      period: { from: '2026-08-20', to: '2026-08-20', payDate: '2026-08-20' },
      time: null,
      oneOffEarnings: award,
    });
    expect(earnings(r)).toEqual({ 'oneoff.adj.spot_award.1': 10_000_00n });
    expect(r.totals.gross).toBe(10_000_00n);
  });

  it('a supplementary one-off row for August pays the award only', () => {
    const r = run({ mode: 'one_off', time: null, oneOffEarnings: award });
    expect(earnings(r)).toEqual({ 'oneoff.adj.spot_award.1': 10_000_00n });
    expect(r.totals.gross).toBe(10_000_00n);
  });

  it('the structure still reaches the tax projection: the year is taxed on the full months', () => {
    const r = run({ mode: 'one_off', time: null, oneOffEarnings: award });
    // August's full month (₹32,100) projected over the remaining seven months.
    expect(
      r.taxSheet?.regimes[0]?.lines.find((l) => l.key === 'salary.current.projected')?.amount,
    ).toBe(32_100_00n * 7n);
  });

  it('the flat allowances are gone from the PF, ESI and bonus wages and the professional-tax slab too', () => {
    // Monthly levies kept, so the professional tax of the one-off row is worked out on its pay.
    const oneOff = {
      mode: 'one_off' as const,
      time: null,
      oneOffEarnings: award,
      skipMonthlyLevies: false,
    };
    const withFlat = run(oneOff);
    const awardAlone = run({ ...oneOff, salary: [basicOnly], salaryRange: [basicOnly] });
    for (const base of ['pf_wage', 'esi_wage', 'bonus_wage'])
      expect([base, withFlat.facts.wageBases?.[base]]).toEqual([
        base,
        awardAlone.facts.wageBases?.[base],
      ]);
    const pt = (r: EmployeeResult) => r.lines.find((l) => l.code === 'pt.employee')?.amount ?? 0n;
    expect(pt(withFlat)).toBe(pt(awardAlone));
    expect(withFlat.totals.gross).toBe(awardAlone.totals.gross);
  });

  it('a supplementary one-off row after a full regular row: the award only; the year counts August once', () => {
    const august = locked({}, 'run-aug');
    const { input, result } = compute({
      mode: 'one_off',
      time: null,
      oneOffEarnings: award,
      earlier: [august],
    });
    expect(earnings(result)).toEqual({ 'oneoff.adj.spot_award.1': 10_000_00n });
    expect(input.tax.ytdTaxableSalary).toBe(32_100_00n);
  });

  it('left out of the regular run: a one-off row pays the award only; a full supplementary row pays the month', () => {
    // The group's August run locked without them. A one-off row is not the month's pay: it pays the
    // award; the August salary comes from a supplementary full row (₹32,100, flat allowances once).
    const left = { groupLockedPeriods: ['2026-08-01'] };
    const oneOff = compute({ ...left, mode: 'one_off', time: null, oneOffEarnings: award });
    expect(earnings(oneOff.result)).toEqual({ 'oneoff.adj.spot_award.1': 10_000_00n });
    // August is this row's own period, not an earlier month of nil pay.
    expect(oneOff.input.tax.details?.months ?? []).toEqual([]);
    const full = run({ ...left });
    expect(full.totals.gross).toBe(32_100_00n);
  });
});

describe('salary for days worked, paid later as a one-off', () => {
  // ₹30,000 a month, last working day 10 November 2026: ₹10,000 the locked month did not pay.
  const month = {
    period: { from: '2026-11-01', to: '2026-11-30', payDate: '2026-11-30' },
    exitDate: '2026-11-10',
    salary: [basicOnly],
    salaryRange: [basicOnly],
    esiPeriodNumber: '2',
  };
  const inMonth = run(month);
  const later = run({
    ...month,
    mode: 'one_off',
    time: null,
    oneOffEarnings: [
      {
        code: `adj.${SALARY_DAYS_WORKED.key}.1`,
        labelKey: SALARY_DAYS_WORKED.label,
        amount: 10_000_00n,
        category: SALARY_DAYS_WORKED.category,
        taxable: SALARY_DAYS_WORKED.taxable,
      },
    ],
  });
  const line = (r: EmployeeResult, code: string) =>
    r.lines.find((l) => l.code === code)?.amount ?? 0n;

  it('counts as salary: the wages of the month itself for PF, ESI and bonus, and taxed', () => {
    expect(inMonth.totals.gross).toBe(10_000_00n);
    expect(earnings(later)).toEqual({ 'oneoff.adj.salary_days_worked.1': 10_000_00n });
    for (const base of ['pf_wage', 'esi_wage', 'bonus_wage']) {
      expect([base, later.facts.wageBases?.[base]]).toEqual([base, 10_000_00n]);
      expect([base, inMonth.facts.wageBases?.[base]]).toEqual([base, 10_000_00n]);
    }
    expect(later.taxSheet?.monthRecord.taxableSalary).toBe(10_000_00n);
  });

  it('takes provident fund on the ₹10,000 as the month would have: ₹1,200', () => {
    // 12 % of ₹10,000, below the ceiling.
    expect(line(later, 'pf.employee')).toBe(1_200_00n);
    expect(line(later, 'pf.employee')).toBe(line(inMonth, 'pf.employee'));
    // A year's pay of ₹10,000 is below any tax.
    expect(line(later, 'tds')).toBe(0n);
  });

  it('charges the employer’s ESI share as the month would have: ₹325', () => {
    // 3.25 % of ₹10,000. The person's own ₹75 is not taken from any one-off row: it has no paid
    // day, so the average daily wage reads as nil and the exemption for the lowest paid applies
    // (docs/handoffs/late-exit.md). Only the shares that are right are asserted.
    expect(line(later, 'esi.employer')).toBe(325_00n);
    expect(line(later, 'esi.employer')).toBe(line(inMonth, 'esi.employer'));
  });

  it('applies the PF ceiling to each row by itself: ₹2,400 where one row would take ₹1,800', () => {
    // A question for the CA, not a rule (docs/handoffs/late-exit.md). Basic ₹60,000, June 2026
    // (ceiling ₹15,000), last working day the 10th: ₹2,000 a day. The locked row paid five of the
    // ten days, the one-off the other five.
    const sixty: SalaryVersion = {
      ...basicOnly,
      components: [{ name: 'basic', formula: '₹60000', pay: pay('basic', true) }],
    };
    const june = {
      period: { from: '2026-06-01', to: '2026-06-30', payDate: '2026-06-30' },
      salary: [sixty],
      salaryRange: [sixty],
      exitDate: '2026-06-10',
    };
    const time = (lopMilli: number) => ({
      lopMilli,
      workingDays: null,
      lateLop: [],
      reversals: [],
    });
    const whole = run({ ...june, time: time(0) });
    const lockedRow = run({ ...june, time: time(5_000) });
    const oneOff = run({
      ...june,
      mode: 'one_off',
      time: null,
      oneOffEarnings: [
        {
          code: `adj.${SALARY_DAYS_WORKED.key}.1`,
          labelKey: SALARY_DAYS_WORKED.label,
          amount: 10_000_00n,
          category: SALARY_DAYS_WORKED.category,
          taxable: SALARY_DAYS_WORKED.taxable,
        },
      ],
    });
    expect([lockedRow, oneOff, whole].map((r) => r.totals.gross)).toEqual([
      10_000_00n,
      10_000_00n,
      20_000_00n,
    ]);
    expect([lockedRow, oneOff, whole].map((r) => line(r, 'pf.employee'))).toEqual([
      1_200_00n,
      1_200_00n,
      1_800_00n,
    ]);
  });
});

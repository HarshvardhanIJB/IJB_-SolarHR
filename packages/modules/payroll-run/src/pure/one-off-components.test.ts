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

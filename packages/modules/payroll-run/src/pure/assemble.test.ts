import { describe, expect, it } from 'vitest';
import {
  employeeInputSchema,
  type EmployeeResult,
  type PayPeriod,
  type PayrollPolicy,
  type PeriodInput,
  type SalaryVersion,
  type StatutorySettings,
} from '@solarhr/payroll';
import {
  assembleInput,
  employedDaysIn,
  rebuildHistory,
  salarySlice,
  selectHistory,
  withoutHistory,
  type AssembleArgs,
  type EarlierRow,
} from './assemble';

/*
 * Input assembly from facts already loaded: joiner, leaver, two salary versions in a month, late loss
 * of pay and reversals, carry-forwards, year to date across the tax-year boundary, the ESI flag and
 * the half-year professional-tax basis. Invented people, fixed dates, no clock, no database.
 */

const policy: PayrollPolicy = {
  proration: { method: 'calendar_days' },
  formulas: {
    prorate: 'round_rupee(full_amount * payable_days / basis_days)',
    apportion: 'round_rupee(amount * part_days / total_days)',
    averageDailyWage: 'round_up_rupee(wage / days)',
    tdsInstalment: 'round_up_rupee(remaining_tax / remaining_periods)',
  },
  recoveryPriority: ['loan'],
};

const statutory: StatutorySettings = {
  pf: { restrictToCeiling: true, epsMember: true, ageYears: 30 },
  esi: { coveredEarlierInPeriod: false, isDisabled: false, withinDisabilityWaiver: false },
  professionalTax: { isWoman: false, exempt: false },
  lwf: { applicable: true },
  minimumWage: null,
};

const version = (effectiveFrom: string, name = 'basic'): SalaryVersion => ({
  effectiveFrom,
  components: [
    { name, formula: 'annual_pay / 12', pay: { category: 'basic', prorate: true, taxable: true } },
  ],
  variables: { annual_pay: { type: 'money', value: 1_200_000_00n } },
});

const period = (from: string, to: string, payDate = to): PayPeriod => ({ from, to, payDate });

const result = (p: PayPeriod, over: Partial<EmployeeResult> = {}): EmployeeResult =>
  ({
    format: 'solarhr.payroll/1',
    employeeId: 'e1',
    period: p,
    status: 'ok',
    lines: [],
    totals: {
      gross: 100_000_00n,
      deductions: 10_000_00n,
      net: 90_000_00n,
      employerContributions: 0n,
      employerCost: 100_000_00n,
    },
    carryForwards: [],
    facts: {},
    issues: [],
    pins: { current: { versionIds: ['v1'] }, arrears: {} },
    pin: { versionIds: ['v1'] },
    taxCalculator: 'salary-tax/1',
    ...over,
  }) as EmployeeResult;

const stored = (p: PayPeriod, over: Partial<PeriodInput> = {}): PeriodInput => ({
  employeeId: 'e1',
  period: p,
  scope: { country: 'IN' },
  employment: { joiningDate: '2025-01-01' },
  salary: [version('2025-01-01')],
  statutory,
  time: { lopDays: '0' },
  oneOffEarnings: [],
  deductions: [],
  carryForwards: [],
  tax: { regime: 'new', ageBand: 'below_60', resident: true, ytdTaxableSalary: 0n, ytdTds: 0n },
  ytd: { professionalTax: 0n, ptBasisGrossBefore: 0n },
  policy,
  ...over,
});

let n = 0;
const earlierRow = (
  p: PayPeriod,
  over: Partial<EarlierRow> = {},
  inputOver: Partial<PeriodInput> = {},
  resultOver: Partial<EmployeeResult> = {},
): EarlierRow => ({
  rowId: `row-${(n += 1)}`,
  runId: `run-${n}`,
  kind: 'regular',
  mode: 'full',
  lockedAt: `${p.to}T12:00:00.000Z`,
  input: stored(p, inputOver),
  result: result(p, resultOver),
  reversalsApplied: [],
  ...over,
});

const args = (over: Partial<AssembleArgs> = {}): AssembleArgs => ({
  mode: 'full',
  period: period('2027-03-01', '2027-03-31'),
  employeeId: 'e1',
  joiningDate: '2025-01-01',
  exitDate: null,
  scope: { country: 'IN', state: 'MH', entity: 'ACME' },
  salary: [version('2025-01-01')],
  salaryRange: [version('2025-01-01')],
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
  esiPeriodNumber: '2',
  earlier: [],
  oneOffEarnings: [],
  deductions: [],
  skipMonthlyLevies: true,
  ...over,
});

describe('input assembly', () => {
  it('builds an input the engine accepts, with no history for a first run', () => {
    const { input } = assembleInput(args());
    expect(employeeInputSchema.safeParse(input).success).toBe(true);
    expect(input.history).toEqual([]);
    expect(input.time.lopDays).toBe('0');
    expect(input.tax).toMatchObject({ regime: 'new', ytdTaxableSalary: 0n, ytdTds: 0n });
  });

  it('carries the employment dates of a joiner and a leaver, which the engine prorates', () => {
    const joiner = assembleInput(args({ joiningDate: '2027-03-10' })).input;
    expect(joiner.employment).toEqual({ joiningDate: '2027-03-10' });
    const leaver = assembleInput(args({ exitDate: '2027-03-20' })).input;
    expect(leaver.employment).toEqual({ joiningDate: '2025-01-01', exitDate: '2027-03-20' });
    expect(employedDaysIn({ from: '2027-03-01', to: '2027-03-31' }, '2027-03-10', null)).toBe(22);
    expect(
      employedDaysIn({ from: '2027-03-01', to: '2027-03-31' }, '2025-01-01', '2027-03-20'),
    ).toBe(20);
    expect(employedDaysIn({ from: '2027-03-01', to: '2027-03-31' }, '2027-04-02', null)).toBe(0);
  });

  it('gives the engine the salary versions in force, so a revision inside the month is split by the engine', () => {
    const versions = [version('2025-01-01'), version('2027-03-16'), version('2027-05-01')];
    const slice = salarySlice(versions, { from: '2027-03-01', to: '2027-03-31' });
    expect(slice.map((v) => v.effectiveFrom)).toEqual(['2025-01-01', '2027-03-16']);
    expect(
      salarySlice(versions, { from: '2027-03-16', to: '2027-03-31' }).map((v) => v.effectiveFrom),
    ).toEqual(['2027-03-16']);
    expect(
      salarySlice(versions, { from: '2027-04-01', to: '2027-04-30' }).map((v) => v.effectiveFrom),
    ).toEqual(['2027-03-16']);
  });

  it('takes loss of pay from the period close snapshot in exact decimals', () => {
    const { input } = assembleInput(
      args({
        time: {
          lopMilli: 1500,
          workingDays: { inPeriodMilli: 22_000, employedMilli: 22_000 },
          lateLop: [],
          reversals: [],
        },
      }),
    );
    expect(input.time).toEqual({ lopDays: '1.5', workingDays: { inPeriod: '22', employed: '22' } });
  });

  it('pays every day of an off-cycle or one-off-only run as no pay, and skips the monthly levies by policy', () => {
    const { input } = assembleInput(
      args({
        mode: 'one_off',
        period: period('2027-03-18', '2027-03-18'),
        oneOffEarnings: [
          {
            code: 'adj.spot_award.1',
            labelKey: 'Spot award',
            amount: 5_000_00n,
            category: 'other_allowances',
            taxable: true,
          },
        ],
      }),
    );
    expect(input.time.lopDays).toBe('1');
    expect(input.statutory.professionalTax.exempt).toBe(true);
    expect(input.statutory.lwf.applicable).toBe(false);
    expect(input.oneOffEarnings).toHaveLength(1);
    const kept = assembleInput(
      args({
        mode: 'one_off',
        period: period('2027-03-18', '2027-03-18'),
        skipMonthlyLevies: false,
      }),
    ).input;
    expect(kept.statutory.professionalTax.exempt).toBe(false);
    expect(kept.statutory.lwf.applicable).toBe(true);
  });
});

describe('history, late loss of pay and reversals', () => {
  const feb = period('2027-02-01', '2027-02-28');
  const jan = period('2027-01-01', '2027-01-31');
  const dec = period('2026-12-01', '2026-12-31');

  it('passes the earlier period that late loss of pay names, and every later one', () => {
    const rows = [earlierRow(dec), earlierRow(jan), earlierRow(feb)];
    const { input, notes } = assembleInput(
      args({
        earlier: rows,
        time: {
          lopMilli: 0,
          workingDays: null,
          lateLop: [{ payPeriodFrom: '2027-01-01', milli: 1000 }],
          reversals: [],
        },
      }),
    );
    expect(input.time.lateLop).toEqual([{ periodFrom: '2027-01-01', days: '1' }]);
    expect(input.history.map((h) => h.input.period.from)).toEqual(['2027-01-01', '2027-02-01']);
    expect(notes.historyPeriods).toEqual(['2027-01-01', '2027-02-01']);
    expect(notes.unplaced).toEqual([]);
  });

  it('passes nothing when nothing in the past can change', () => {
    const { input } = assembleInput(args({ earlier: [earlierRow(jan), earlierRow(feb)] }));
    expect(input.history).toEqual([]);
  });

  it('passes the periods whose salary was revised since', () => {
    const revised = [version('2025-01-01'), version('2027-01-01', 'basic')];
    const rows = [earlierRow(dec), earlierRow(jan), earlierRow(feb)];
    const picked = selectHistory(rows, {
      salaryRange: revised,
      named: [],
      currentFrom: '2027-03-01',
    });
    expect(picked.map((r) => r.input.period.from)).toEqual(['2027-01-01', '2027-02-01']);
  });

  it('reports late loss of pay for a month this system never paid, so a check can show it', () => {
    const { notes } = assembleInput(
      args({
        earlier: [earlierRow(feb)],
        time: {
          lopMilli: 0,
          workingDays: null,
          lateLop: [{ payPeriodFrom: '2026-06-01', milli: 500 }],
          reversals: [],
        },
      }),
    );
    expect(notes.unplaced).toEqual([{ payPeriodFrom: '2026-06-01', kind: 'late_lop' }]);
  });

  it('takes a reversal back out of the loss of pay of the period it belongs to, every time', () => {
    const janRow = earlierRow(jan, {}, { time: { lopDays: '2' } });
    const febRow = earlierRow(feb);
    const first = assembleInput(
      args({
        earlier: [janRow, febRow],
        time: {
          lopMilli: 0,
          workingDays: null,
          lateLop: [],
          reversals: [{ payPeriodFrom: '2027-01-01', milli: 1000 }],
        },
      }),
    );
    expect(
      first.input.history.find((h) => h.input.period.from === '2027-01-01')!.input.time.lopDays,
    ).toBe('1');
    expect(first.notes.reversalsApplied).toEqual([{ payPeriodFrom: '2027-01-01', milli: 1000 }]);
    // The next month: the earlier run applied it, so it still counts without a new reversal.
    const later = assembleInput(
      args({
        period: period('2027-04-01', '2027-04-30'),
        taxYear: { start: '2026-04-01', end: '2027-03-31' },
        earlier: [
          janRow,
          febRow,
          earlierRow(period('2027-03-01', '2027-03-31'), {
            reversalsApplied: first.notes.reversalsApplied,
          }),
        ],
        time: {
          lopMilli: 0,
          workingDays: null,
          lateLop: [],
          reversals: [{ payPeriodFrom: '2027-01-01', milli: 500 }],
        },
      }),
    );
    expect(
      later.input.history.find((h) => h.input.period.from === '2027-01-01')!.input.time.lopDays,
    ).toBe('0.5');
  });

  it('never lets a reversal take loss of pay below zero', () => {
    const janRow = earlierRow(jan, {}, { time: { lopDays: '1' } });
    const { input } = assembleInput(
      args({
        earlier: [janRow],
        time: {
          lopMilli: 0,
          workingDays: null,
          lateLop: [],
          reversals: [{ payPeriodFrom: '2027-01-01', milli: 5000 }],
        },
      }),
    );
    expect(input.history[0]!.input.time.lopDays).toBe('0');
  });

  it('folds late loss of pay that belongs to this very period into its own loss of pay', () => {
    const { input } = assembleInput(
      args({
        time: {
          lopMilli: 1000,
          workingDays: null,
          lateLop: [{ payPeriodFrom: '2027-03-01', milli: 500 }],
          reversals: [],
        },
      }),
    );
    expect(input.time.lopDays).toBe('1.5');
    expect(input.time.lateLop).toBeUndefined();
  });

  it('rebuilds the exact history of a stored input from the earlier rows and their references', () => {
    const rows = [earlierRow(jan, {}, { time: { lopDays: '2' } }), earlierRow(feb)];
    const { input, notes } = assembleInput(
      args({
        earlier: rows,
        time: {
          lopMilli: 0,
          workingDays: null,
          lateLop: [{ payPeriodFrom: '2027-01-01', milli: 1000 }],
          reversals: [{ payPeriodFrom: '2027-01-01', milli: 1000 }],
        },
      }),
    );
    const kept = withoutHistory(input);
    expect('history' in kept).toBe(false);
    const rebuilt = rebuildHistory(new Map(rows.map((r) => [r.rowId, r])), notes.historyRefs);
    expect(rebuilt).toEqual(input.history);
    expect(() => rebuildHistory(new Map(), notes.historyRefs)).toThrow();
  });
});

describe('year to date, carry-forwards and flags', () => {
  const rowWithTax = (
    p: PayPeriod,
    taxable: bigint,
    tds: bigint,
    over: Partial<EmployeeResult> = {},
  ) =>
    earlierRow(
      p,
      {},
      {},
      {
        lines: [
          {
            code: 'tds',
            section: 'deductions',
            effect: 'deduction',
            labelKey: 'payroll.line.tds',
            amount: tds,
            wageBases: [],
            explain: [],
            versionIds: [],
          },
          {
            code: 'pt.employee',
            section: 'statutory',
            effect: 'deduction',
            labelKey: 'payroll.line.pt.employee',
            amount: 200_00n,
            wageBases: [],
            explain: [],
            versionIds: [],
          },
        ],
        taxSheet: {
          monthRecord: {
            periodFrom: p.from,
            taxableSalary: taxable,
            hraReceived: 0n,
            basicSalary: 50_000_00n,
            professionalTax: 200_00n,
            tds,
            regime: 'new',
          },
        } as never,
        ...over,
      },
    );

  it('sums the tax year so far and passes each earlier month back as a tax record', () => {
    const rows = [
      rowWithTax(period('2026-04-01', '2026-04-30'), 100_000_00n, 5_000_00n),
      rowWithTax(period('2026-05-01', '2026-05-31'), 100_000_00n, 5_000_00n),
    ];
    const { input } = assembleInput(
      args({ period: period('2026-06-01', '2026-06-30'), earlier: rows }),
    );
    expect(input.tax.ytdTaxableSalary).toBe(200_000_00n);
    expect(input.tax.ytdTds).toBe(10_000_00n);
    expect(input.ytd.professionalTax).toBe(400_00n);
    expect(input.tax.details?.months?.map((m) => m.periodFrom)).toEqual([
      '2026-04-01',
      '2026-05-01',
    ]);
    expect(input.tax.details?.regimeSoFar).toBe('new');
    expect(input.tax.details?.taxYear).toBe('2026-27');
    // Half-year professional-tax basis: April and May fall in the same half as June.
    expect(input.ytd.ptBasisGrossBefore).toBe(200_000_00n);
  });

  it('records a month the pay group locked without the person as nil pay; a month with no locked run stays unknown', () => {
    // Paid April and May; left out of June's locked run; July now. June is known (nil pay), so the
    // engine gets a record for it and need not block on rent declared for June.
    const rows = [
      rowWithTax(period('2026-04-01', '2026-04-30'), 100_000_00n, 5_000_00n),
      rowWithTax(period('2026-05-01', '2026-05-31'), 100_000_00n, 5_000_00n),
    ];
    const july = (locked: string[]) =>
      assembleInput(
        args({
          period: period('2026-07-01', '2026-07-31'),
          earlier: rows,
          groupLockedPeriods: locked,
        }),
      ).input.tax;
    const known = july(['2026-04-01', '2026-05-01', '2026-06-01']);
    expect(known.details?.months).toContainEqual({
      periodFrom: '2026-06-01',
      taxableSalary: 0n,
      hraReceived: 0n,
      basicSalary: 0n,
      professionalTax: 0n,
      tds: 0n,
      regime: 'new',
      nilPay: true,
    });
    expect(known.ytdTaxableSalary).toBe(200_000_00n);
    expect(known.ytdTds).toBe(10_000_00n);
    // No locked run of the group for June: nothing is known, no record is made up.
    const unknown = july(['2026-04-01', '2026-05-01']);
    expect(unknown.details?.months?.map((m) => m.periodFrom)).toEqual(['2026-04-01', '2026-05-01']);
  });

  it('maps a cycle that is not the calendar month the way real records are mapped (its first day)', () => {
    // A 26th-to-25th cycle: April's run is 26 Apr – 25 May, and so on.
    const rows = [
      rowWithTax(period('2026-04-26', '2026-05-25'), 100_000_00n, 5_000_00n),
      rowWithTax(period('2026-05-26', '2026-06-25'), 100_000_00n, 5_000_00n),
    ];
    const { input, notes } = assembleInput(
      args({
        period: period('2026-07-26', '2026-08-25'),
        earlier: rows,
        groupLockedPeriods: ['2026-04-26', '2026-05-26', '2026-06-26'],
      }),
    );
    expect(input.tax.details?.months?.map((m) => [m.periodFrom, m.nilPay ?? false])).toEqual([
      ['2026-04-26', false],
      ['2026-05-26', false],
      ['2026-06-26', true],
    ]);
    expect(notes.nilTaxPeriods).toEqual(['2026-06-26']);
  });

  it('a supplementary run for the month after it was locked without them: the real record wins, once', () => {
    const rows = [
      rowWithTax(period('2026-04-01', '2026-04-30'), 100_000_00n, 5_000_00n),
      rowWithTax(period('2026-05-01', '2026-05-31'), 100_000_00n, 5_000_00n),
      {
        ...rowWithTax(period('2026-06-01', '2026-06-30'), 100_000_00n, 5_000_00n),
        kind: 'supplementary' as const,
      },
    ];
    const { input, notes } = assembleInput(
      args({
        period: period('2026-07-01', '2026-07-31'),
        earlier: rows,
        groupLockedPeriods: ['2026-04-01', '2026-05-01', '2026-06-01'],
      }),
    );
    const june = input.tax.details?.months?.filter((m) => m.periodFrom === '2026-06-01');
    expect(june).toHaveLength(1);
    expect(june?.[0]?.nilPay).toBeUndefined();
    expect(june?.[0]?.taxableSalary).toBe(100_000_00n);
    expect(input.tax.ytdTaxableSalary).toBe(300_000_00n);
    expect(input.tax.ytdTds).toBe(15_000_00n);
    expect(notes.nilTaxPeriods).toEqual([]);
  });

  it('a held month released in a later run: the held month keeps its own record (unchanged)', () => {
    // June held: its own row is locked in June's run with its full result. July's run pays July and
    // releases June's held pay (a release row, which carries no tax). Nothing is nil, nothing twice.
    const june = rowWithTax(period('2026-06-01', '2026-06-30'), 100_000_00n, 5_000_00n);
    const july = rowWithTax(period('2026-07-01', '2026-07-31'), 100_000_00n, 5_000_00n);
    const release = {
      ...rowWithTax(period('2026-07-01', '2026-07-31'), 0n, 0n),
      mode: 'release' as const,
    };
    const { input, notes } = assembleInput(
      args({
        period: period('2026-08-01', '2026-08-31'),
        earlier: [june, release, july],
        groupLockedPeriods: ['2026-06-01', '2026-07-01'],
      }),
    );
    expect(input.tax.details?.months?.map((m) => [m.periodFrom, m.nilPay ?? false])).toEqual([
      ['2026-06-01', false],
      ['2026-07-01', false],
    ]);
    expect(input.tax.ytdTaxableSalary).toBe(200_000_00n);
    expect(input.tax.ytdTds).toBe(10_000_00n);
    expect(notes.nilTaxPeriods).toEqual([]);
  });

  it('a month in no pay group is passed to the engine, never made up as a record', () => {
    const { input } = assembleInput(
      args({
        period: period('2026-07-01', '2026-07-31'),
        earlier: [rowWithTax(period('2026-04-01', '2026-04-30'), 100_000_00n, 5_000_00n)],
        groupLockedPeriods: ['2026-04-01'],
        monthsWithoutPayGroup: ['2026-06', '2026-05'],
      }),
    );
    expect(input.tax.details?.monthsWithoutPayGroup).toEqual(['2026-05', '2026-06']);
    expect(input.tax.details?.months?.map((m) => m.periodFrom)).toEqual(['2026-04-01']);
  });

  it('starts again at the tax-year boundary: March counts in the old year, April does not carry it', () => {
    const rows = [
      rowWithTax(period('2027-02-01', '2027-02-28'), 100_000_00n, 4_000_00n),
      rowWithTax(period('2027-03-01', '2027-03-31'), 100_000_00n, 4_000_00n),
    ];
    const march = assembleInput(
      args({ period: period('2027-03-01', '2027-03-31'), earlier: [rows[0]!] }),
    ).input;
    expect(march.tax.ytdTaxableSalary).toBe(100_000_00n);
    const april = assembleInput(
      args({
        period: period('2027-04-01', '2027-04-30'),
        taxYear: { start: '2027-04-01', end: '2028-03-31' },
        earlier: rows,
      }),
    ).input;
    expect(april.tax.ytdTaxableSalary).toBe(0n);
    expect(april.tax.ytdTds).toBe(0n);
    expect(april.ytd.professionalTax).toBe(0n);
    expect(april.tax.details?.months).toBeUndefined();
    // The professional-tax half year restarts too.
    expect(april.ytd.ptBasisGrossBefore).toBe(0n);
  });

  it('counts a supplementary run of the same period after its regular run, once per period in the tax record', () => {
    const regular = rowWithTax(period('2027-02-01', '2027-02-28'), 100_000_00n, 4_000_00n);
    const supplementary = {
      ...rowWithTax(period('2027-02-01', '2027-02-28'), 5_000_00n, 500_00n),
      kind: 'supplementary' as const,
      mode: 'one_off' as const,
      lockedAt: '2027-03-05T12:00:00.000Z',
    };
    const { input } = assembleInput(args({ earlier: [regular, supplementary] }));
    expect(input.tax.ytdTaxableSalary).toBe(105_000_00n);
    expect(input.tax.details?.months).toHaveLength(1);
    expect(input.tax.details?.months?.[0]).toMatchObject({
      taxableSalary: 105_000_00n,
      tds: 4_500_00n,
    });
  });

  it('carries what the latest result left unrecovered, and nothing from a release', () => {
    const feb = period('2027-02-01', '2027-02-28');
    const row = earlierRow(
      feb,
      {},
      {},
      {
        carryForwards: [
          { code: 'advance', type: 'advance', amount: 3_000_00n, reason: 'NET_PAY_INSUFFICIENT' },
        ],
      },
    );
    const release = earlierRow(period('2027-03-01', '2027-03-31'), { mode: 'release' });
    const { input } = assembleInput(args({ earlier: [row, release] }));
    expect(input.carryForwards).toEqual([
      {
        code: 'advance',
        type: 'advance',
        amount: 3_000_00n,
        reason: 'NET_PAY_INSUFFICIENT',
        fromPeriod: '2027-02-01',
      },
    ]);
  });

  it('flags ESI as covered earlier only within the same contribution period', () => {
    const covered = (p: PayPeriod, no: string) =>
      earlierRow(
        p,
        {},
        {},
        { facts: { esi: { covered: true, contributionPeriod: no, segments: 1, strategy: 'x' } } },
      );
    const yes = assembleInput(
      args({
        period: period('2026-12-01', '2026-12-31'),
        esiPeriodNumber: '2',
        earlier: [covered(period('2026-10-01', '2026-10-31'), '2')],
      }),
    ).input;
    expect(yes.statutory.esi.coveredEarlierInPeriod).toBe(true);
    const otherHalf = assembleInput(
      args({
        period: period('2027-04-01', '2027-04-30'),
        esiPeriodNumber: '1',
        earlier: [covered(period('2027-02-01', '2027-02-28'), '2')],
      }),
    ).input;
    expect(otherHalf.statutory.esi.coveredEarlierInPeriod).toBe(false);
    const unknown = assembleInput(
      args({ esiPeriodNumber: null, earlier: [covered(period('2027-02-01', '2027-02-28'), '2')] }),
    ).input;
    expect(unknown.statutory.esi.coveredEarlierInPeriod).toBe(false);
  });

  it('puts the joining declaration into the tax details', () => {
    const { input } = assembleInput(
      args({
        tax: {
          regime: 'old',
          ageBand: '60_to_79',
          resident: true,
          taxYear: '2026-27',
          claims: { section_80c: 150_000_00n },
          previousEmployers: [
            { grossSalary: 300_000_00n, exemptions: 0n, professionalTax: 0n, tds: 12_000_00n },
          ],
        },
      }),
    );
    expect(input.tax).toMatchObject({ regime: 'old', ageBand: '60_to_79' });
    expect(input.tax.details?.claims).toEqual({ section_80c: { declared: 150_000_00n } });
    expect(input.tax.details?.previousEmployers).toHaveLength(1);
    expect(employeeInputSchema.safeParse(input).success).toBe(true);
  });
});

describe('input assembly for a payment after exit (WP-39)', () => {
  const record = (p: PayPeriod, regime: 'new' | 'old') =>
    ({
      monthRecord: {
        periodFrom: p.from,
        taxableSalary: 100_000_00n,
        hraReceived: 0n,
        basicSalary: 50_000_00n,
        professionalTax: 0n,
        tds: 5_000_00n,
        regime,
      },
    }) as never;
  const left = (p: PayPeriod, regime: 'new' | 'old', over: Partial<EmployeeResult> = {}) =>
    earlierRow(
      p,
      {},
      {},
      {
        taxSheet: record(p, regime),
        lines: [
          {
            code: 'tds',
            section: 'statutory',
            effect: 'deduction',
            labelKey: 'payroll.line.tds',
            amount: 5_000_00n,
            wageBases: [],
            explain: [],
            versionIds: [],
          },
        ],
        ...over,
      },
    );
  const exitArgs = (over: Partial<AssembleArgs> = {}) =>
    args({
      mode: 'one_off',
      period: period('2026-11-01', '2026-11-30'),
      exitDate: '2026-07-31',
      oneOffEarnings: [
        { code: 'src.bonus.bonus', amount: 30_000_00n, category: 'statutory_bonus', taxable: true },
      ],
      afterExit: { panOnRecord: false },
      ...over,
    });

  it('a leaver who missed their last run: that month is a month of no pay in the payment’s year', () => {
    // Left 31 Jul; paid April–June; the group's July run locked without them; paid a bonus in
    // November. July is known (nil pay), not missing.
    const rows = ['04', '05', '06'].map((m) =>
      left(period(`2026-${m}-01`, `2026-${m}-${m === '04' || m === '06' ? '30' : '31'}`), 'new'),
    );
    const { input, notes } = assembleInput(
      exitArgs({
        earlier: rows,
        groupLockedPeriods: ['2026-04-01', '2026-05-01', '2026-06-01', '2026-07-01'],
      }),
    );
    expect(input.tax.details?.months?.map((m) => [m.periodFrom, m.nilPay ?? false])).toEqual([
      ['2026-04-01', false],
      ['2026-05-01', false],
      ['2026-06-01', false],
      ['2026-07-01', true],
    ]);
    expect(input.tax.ytdTds).toBe(15_000_00n);
    expect(notes.nilTaxPeriods).toEqual(['2026-07-01']);
    expect(employeeInputSchema.safeParse(input).success).toBe(true);
  });

  it('carries one-off items only: no salary, days, history or carry-forwards; the mode is explicit', () => {
    const july = left(period('2026-07-01', '2026-07-31'), 'new', {
      carryForwards: [{ code: 'loan', type: 'loan', amount: 1_000_00n, reason: 'DEDUCTION_CAP' }],
    });
    const { input, notes } = assembleInput(exitArgs({ earlier: [july] }));
    expect(employeeInputSchema.safeParse(input).success).toBe(true);
    expect(input.afterExit).toEqual({ panOnRecord: false });
    expect(input.salary).toEqual([]);
    expect(input.time).toEqual({ lopDays: '0' });
    expect(input.history).toEqual([]);
    // A recovery still owed is not netted from a payment after exit.
    expect(input.carryForwards).toEqual([]);
    expect(input.employment).toEqual({ joiningDate: '2025-01-01', exitDate: '2026-07-31' });
    expect(notes.historyRefs).toEqual([]);
    // This employer's pay and tax of the year count.
    expect(input.tax.ytdTaxableSalary).toBe(100_000_00n);
    expect(input.tax.ytdTds).toBe(5_000_00n);
  });

  it('keeps the levies to the after-exit pack: the one-off policy skip does not apply', () => {
    const { input } = assembleInput(exitArgs({ skipMonthlyLevies: true }));
    expect(input.statutory.professionalTax.exempt).toBe(false);
    expect(input.statutory.lwf.applicable).toBe(true);
    const member = assembleInput(exitArgs({ afterExit: null, skipMonthlyLevies: true })).input;
    expect(member.statutory.professionalTax.exempt).toBe(true);
    expect(member.afterExit).toBeUndefined();
  });

  it('counts every row paid in the tax year of payment, a later month’s run locked first included', () => {
    // Paid in November for a former employee; a December supplementary row was locked earlier.
    const july = left(period('2026-07-01', '2026-07-31'), 'new');
    const december = left(period('2026-12-01', '2026-12-31'), 'new');
    const { input } = assembleInput(exitArgs({ earlier: [july, december] }));
    expect(input.tax.ytdTaxableSalary).toBe(200_000_00n);
    expect(input.tax.ytdTds).toBe(10_000_00n);
    expect(input.tax.details?.months?.map((m) => m.periodFrom)).toEqual([
      '2026-07-01',
      '2026-12-01',
    ]);
    // A member's run keeps today's rule (rows of this period or before).
    const member = assembleInput(
      exitArgs({ afterExit: null, mode: 'one_off', earlier: [july, december] }),
    ).input;
    expect(member.tax.ytdTaxableSalary).toBe(100_000_00n);
  });

  it('follows the pay date when it falls in the next tax year from the period month', () => {
    // March 2027's supplementary run paid on 5 April 2027 (tax year 2027-28): only rows paid in
    // 2027-28 count; March itself, paid in 2026-27, does not.
    const march = left(period('2027-03-01', '2027-03-31'), 'new');
    const paidInApril = left(period('2027-03-01', '2027-03-31', '2027-04-02'), 'new');
    const { input } = assembleInput(
      exitArgs({
        period: period('2027-03-01', '2027-03-31', '2027-04-05'),
        taxYear: { start: '2027-04-01', end: '2028-03-31' },
        earlier: [march, paidInApril],
      }),
    );
    expect(input.tax.ytdTaxableSalary).toBe(100_000_00n);
    expect(input.tax.ytdTds).toBe(5_000_00n);
  });

  it('keeps the regime the year’s last run used; in a later tax year, the one given (no carry-over)', () => {
    // Left in July 2026 under the old regime, paid in November 2026: the same tax year, so the
    // regime July's run used (a leaver is never switched between two payments of one year).
    const july = left(period('2026-07-01', '2026-07-31'), 'old');
    expect(assembleInput(exitArgs({ earlier: [july] })).input.tax.regime).toBe('old');
    // Left in February 2026 (2025-26) under the old regime, paid in November 2026 (2026-27): a
    // regime is chosen for one year, so the one given applies (the default, as taxFactsOf gives a
    // year without a declaration), with nothing of 2025-26 counted.
    const feb = left(period('2026-02-01', '2026-02-28'), 'old');
    const { input } = assembleInput(exitArgs({ exitDate: '2026-02-28', earlier: [feb] }));
    expect(input.tax.regime).toBe('new');
    expect(input.tax.ytdTaxableSalary).toBe(0n);
    expect(input.tax.details?.months).toBeUndefined();
    expect(assembleInput(exitArgs({ earlier: [] })).input.tax.regime).toBe('new');
  });
});

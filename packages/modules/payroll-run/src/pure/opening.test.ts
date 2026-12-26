import { describe, expect, it } from 'vitest';
import { assembleInput, type AssembleArgs, type EarlierRow } from './assemble';
import {
  countedOpeningMonths,
  employedMonths,
  openingStanding,
  uncoveredMonths,
  type OpeningCover,
  type OpeningMonth,
} from './opening';

/*
 * Which months of a tax year must be accounted for before tax is worked out, and which opening
 * months a run counts. Invented legal entities `north` and `south`, the tax year 2026-27.
 */

const YEAR = { start: '2026-04-01', end: '2027-03-31' };
const all = (from: string, to: string | null = null, legalEntityId = 'north') => ({
  legalEntityId,
  from,
  to,
});
const figures = (months: string[], legalEntityId = 'north'): OpeningCover => ({
  legalEntityId,
  kind: 'figures',
  months,
});
const standing = (over: Partial<Parameters<typeof openingStanding>[0]> = {}) =>
  openingStanding({
    spans: [all('2024-01-01')],
    taxYearStart: YEAR.start,
    runMonth: '2026-07',
    covers: [],
    firstPaid: new Map(),
    ...over,
  });

describe('earlier months of a tax year', () => {
  it('asks for every earlier month someone was employed', () => {
    expect(standing()).toEqual({
      state: 'missing',
      missing: ['2026-04', '2026-05', '2026-06'],
    });
  });

  it('asks for nothing in April, or of a joiner of the run’s month', () => {
    expect(standing({ runMonth: '2026-04' }).state).toBe('complete');
    expect(standing({ spans: [all('2026-07-15')] }).state).toBe('complete');
    expect(standing({ spans: [all('2026-06-30')] })).toEqual({
      state: 'missing',
      missing: ['2026-06'],
    });
  });

  it('asks a mover for nothing where the new company’s run paid the month they moved in', () => {
    const spans = [all('2024-01-01', '2026-06-14'), all('2026-06-15', null, 'south')];
    const firstPaid = new Map([
      ['north', '2026-04'],
      ['south', '2026-06'],
    ]);
    expect(standing({ spans, firstPaid })).toEqual({ state: 'complete', missing: [] });
  });

  it('blocks a mover where it did not, until that month is stated for the new company', () => {
    const spans = [all('2024-01-01', '2026-06-14'), all('2026-06-15', null, 'south')];
    const firstPaid = new Map([['north', '2026-04']]);
    expect(standing({ spans, firstPaid })).toEqual({ state: 'missing', missing: ['2026-06'] });
    const nothing: OpeningCover = {
      legalEntityId: 'south',
      kind: 'no_earlier_pay',
      months: ['2026-06'],
    };
    expect(standing({ spans, firstPaid, covers: [nothing] }).state).toBe('complete');
  });

  it('is met by figures for each month, or by a statement, and not by part of them', () => {
    expect(standing({ covers: [figures(['2026-04', '2026-05', '2026-06'])] }).state).toBe(
      'complete',
    );
    expect(standing({ covers: [figures(['2026-04', '2026-05'])] })).toEqual({
      state: 'missing',
      missing: ['2026-06'],
    });
    // A statement accounts for the months it names, not for later ones.
    const nothing: OpeningCover = {
      legalEntityId: 'north',
      kind: 'no_earlier_pay',
      months: ['2026-04', '2026-05', '2026-06'],
    };
    expect(standing({ covers: [nothing] }).state).toBe('complete');
    expect(standing({ covers: [nothing], runMonth: '2026-08' })).toEqual({
      state: 'missing',
      missing: ['2026-07'],
    });
  });

  it('asks a person who moved between legal entities for each entity’s months', () => {
    const spans = [all('2024-01-01', '2026-05-15'), all('2026-05-16', null, 'south')];
    // May is a month of both.
    expect(employedMonths(spans, YEAR.start, '2026-07')).toEqual([
      { month: '2026-04', legalEntityId: 'north' },
      { month: '2026-05', legalEntityId: 'north' },
      { month: '2026-05', legalEntityId: 'south' },
      { month: '2026-06', legalEntityId: 'south' },
    ]);
    const north = figures(['2026-04', '2026-05']);
    expect(standing({ spans, covers: [north] })).toEqual({
      state: 'missing',
      missing: ['2026-05', '2026-06'],
    });
    expect(
      standing({ spans, covers: [north, figures(['2026-05', '2026-06'], 'south')] }).state,
    ).toBe('complete');
    expect(
      uncoveredMonths(employedMonths(spans, YEAR.start, '2026-07'), [
        figures(['2026-04', '2026-05', '2026-06'], 'south'),
      ]),
    ).toEqual(['2026-04', '2026-05']);
  });

  it('takes a month the pay group locked without them as accounted for', () => {
    const covers = [figures(['2026-04', '2026-05'])];
    expect(standing({ covers })).toEqual({ state: 'missing', missing: ['2026-06'] });
    expect(standing({ covers, knownNil: new Set(['2026-06']) }).state).toBe('complete');
    // It accounts for that month only: the ones before it are still asked for.
    expect(standing({ knownNil: new Set(['2026-06']) })).toEqual({
      state: 'missing',
      missing: ['2026-04', '2026-05'],
      confirm: ['2026-06'],
    });
  });

  it('lists a month a first run left them out of, to confirm it was paid elsewhere or not', () => {
    const covers = [figures(['2026-04', '2026-05'])];
    const knownNil = new Set(['2026-06']);
    const firstPaid = new Map([['north', '2026-07']]);
    expect(standing({ covers, knownNil, firstPaid, runMonth: '2026-08' })).toEqual({
      state: 'complete',
      missing: [],
      confirm: ['2026-06'],
    });
    // Figures or a statement for the month answer it.
    const answered = [figures(['2026-04', '2026-05', '2026-06'])];
    expect(standing({ covers: answered, knownNil, firstPaid, runMonth: '2026-08' })).toEqual({
      state: 'complete',
      missing: [],
    });
    // A month left out after this product began paying them is its own: nothing to confirm.
    expect(standing({ covers, knownNil, firstPaid: new Map([['north', '2026-05']]) })).toEqual({
      state: 'complete',
      missing: [],
    });
  });

  it('asks each legal entity’s months up to that entity’s own first run', () => {
    // Paid here by the first entity in April, then by the old system at the second.
    const spans = [all('2024-01-01', '2026-04-30'), all('2026-05-01', null, 'south')];
    expect(standing({ spans, firstPaid: new Map([['north', '2026-04']]) })).toEqual({
      state: 'missing',
      missing: ['2026-05', '2026-06'],
    });
    // With the second entity paying here since June, May is what it still lacks.
    expect(
      standing({
        spans,
        firstPaid: new Map([
          ['north', '2026-04'],
          ['south', '2026-06'],
        ]),
      }),
    ).toEqual({ state: 'gap', missing: ['2026-05'] });
  });

  it('names, without stopping, someone the product has already taxed without them', () => {
    const firstPaid = new Map([['north', '2026-06']]);
    expect(standing({ firstPaid })).toEqual({ state: 'gap', missing: ['2026-04', '2026-05'] });
    expect(standing({ firstPaid, covers: [figures(['2026-04', '2026-05'])] }).state).toBe(
      'complete',
    );
  });

  it('counts an opening month only before the run and before that entity’s first locked run', () => {
    const months = ['2026-03', '2026-04', '2026-05', '2026-06', '2026-07'].flatMap((month) => [
      { month, legalEntityId: 'north' },
      { month, legalEntityId: 'south' },
    ]);
    const counted = countedOpeningMonths(months, {
      taxYear: YEAR,
      runMonth: '2026-07',
      firstLocked: new Map([['north', '2026-05']]),
    });
    expect(counted.map((m) => `${m.legalEntityId} ${m.month}`)).toEqual([
      'north 2026-04',
      'south 2026-04',
      'south 2026-05',
      'south 2026-06',
    ]);
  });
});

const month = (at: string, over: Partial<OpeningMonth & { esiPeriod: string }> = {}) => ({
  legalEntityId: 'north',
  esiPeriod: '1',
  month: at,
  taxableSalary: 100_000n,
  tds: 1_000n,
  professionalTax: 200n,
  basicSalary: 50_000n,
  hraReceived: 20_000n,
  gross: 110_000n,
  bonusWage: 50_000n,
  paidDays: '30',
  regime: 'old' as const,
  esiCovered: false,
  ...over,
});

const locked = (from: string, to: string): EarlierRow => ({
  rowId: from,
  runId: from,
  legalEntityId: 'north',
  kind: 'regular',
  mode: 'full',
  lockedAt: `${to}T12:00:00.000Z`,
  reversalsApplied: [],
  input: { period: { from, to, payDate: to }, salary: [] } as unknown as EarlierRow['input'],
  result: {
    status: 'ok',
    lines: [{ code: 'tds', effect: 'deduction', amount: 700n }],
    totals: { gross: 90_000n },
    facts: {},
    carryForwards: [],
    taxSheet: {
      monthRecord: {
        periodFrom: from,
        taxableSalary: 90_000n,
        hraReceived: 18_000n,
        basicSalary: 45_000n,
        professionalTax: 200n,
        tds: 700n,
        regime: 'old',
      },
    },
  } as unknown as EarlierRow['result'],
});

const assemble = (over: Partial<AssembleArgs>) =>
  assembleInput({
    mode: 'full',
    period: { from: '2026-07-01', to: '2026-07-31', payDate: '2026-07-31' },
    employeeId: 'e1',
    joiningDate: '2024-01-01',
    exitDate: null,
    scope: { country: 'IN', state: 'MH' },
    salary: [],
    salaryRange: [],
    statutory: {
      pf: null,
      esi: { coveredEarlierInPeriod: false, isDisabled: false, withinDisabilityWaiver: false },
      professionalTax: { isWoman: false, exempt: false },
      lwf: { applicable: false },
      minimumWage: null,
    },
    time: null,
    policy: {} as AssembleArgs['policy'],
    tax: {
      regime: 'old',
      ageBand: 'below_60',
      resident: true,
      taxYear: '2026-27',
      claims: {},
      previousEmployers: [],
    },
    taxYear: YEAR,
    esiPeriodNumber: '1',
    earlier: [],
    oneOffEarnings: [],
    deductions: [],
    skipMonthlyLevies: false,
    ...over,
  }).input;

describe('opening months in a pay calculation', () => {
  it('are the year to date and the earlier months of a first run', () => {
    const input = assemble({ opening: [month('2026-04'), month('2026-05'), month('2026-06')] });
    expect(input.tax.ytdTaxableSalary).toBe(300_000n);
    expect(input.tax.ytdTds).toBe(3_000n);
    expect(input.ytd).toEqual({ professionalTax: 600n, ptBasisGrossBefore: 330_000n });
    expect(input.tax.details?.regimeSoFar).toBe('old');
    expect(input.tax.details?.months?.map((m) => [m.periodFrom, m.hraReceived])).toEqual([
      ['2026-04-01', 20_000n],
      ['2026-05-01', 20_000n],
      ['2026-06-01', 20_000n],
    ]);
  });

  it('pay no component of a run month that was brought in, then or as arrears later', () => {
    // A flat allowance: paid in full whatever the days, unless the month is paid elsewhere.
    const salary: AssembleArgs['salary'] = [
      {
        effectiveFrom: '2026-04-01',
        components: [
          {
            name: 'conveyance',
            formula: '2800',
            pay: { category: 'conveyance', prorate: false, taxable: true },
          },
        ],
        variables: {},
      },
    ];
    const june = { from: '2026-06-01', to: '2026-06-30', payDate: '2026-06-30' };
    const own = { salary, salaryRange: salary, legalEntityId: 'north' };
    const outside = assemble({ ...own, period: june, opening: [month('2026-06')] });
    expect(outside.salary[0]!.components[0]!.pay!.prorate).toBe(true);
    expect(outside.time.lopDays).toBe('30');
    expect(outside.tax.ytdTaxableSalary).toBe(100_000n);
    expect(assemble({ ...own, period: june }).salary).toEqual(salary);

    // July: the June row paid nothing and is not revised, or the allowance would come as arrears.
    const nil = locked('2026-06-01', '2026-06-30');
    const row: EarlierRow = {
      ...nil,
      input: {
        ...nil.input,
        salary: outside.salary,
        time: { lopDays: '30' },
      },
      result: { ...nil.result, facts: { time: { payableDays: '0' } } } as EarlierRow['result'],
    };
    const later = assemble({ ...own, earlier: [row], opening: [month('2026-06')] });
    expect(later.history).toEqual([]);
    // A month of no pay that the product itself worked out stays open to revision.
    expect(assemble({ ...own, earlier: [row] }).history).toHaveLength(1);
  });

  it('take no instalment or premium in a month brought in, and what payroll added', () => {
    const item = (code: string) =>
      ({ code, labelKey: code, amount: 500n, type: 'loan', section: 'recovery' }) as const;
    const deductions = [item('src.loans.i1'), item('src.benefits.medical'), item('adj.advance.1')];
    const june = { from: '2026-06-01', to: '2026-06-30', payDate: '2026-06-30' };
    const codes = (over: Partial<AssembleArgs>) =>
      assemble({ period: june, legalEntityId: 'north', deductions, ...over }).deductions.map(
        (d) => d.code,
      );
    expect(codes({ opening: [month('2026-06')] })).toEqual(['adj.advance.1']);
    expect(codes({})).toEqual(['src.loans.i1', 'src.benefits.medical', 'adj.advance.1']);
  });

  it('never count a month the product’s own rows hold', () => {
    const input = assemble({
      opening: [month('2026-04'), month('2026-05'), month('2026-06')],
      earlier: [locked('2026-06-01', '2026-06-30')],
    });
    expect(input.tax.ytdTaxableSalary).toBe(2n * 100_000n + 90_000n);
    expect(input.tax.ytdTds).toBe(2n * 1_000n + 700n);
    expect(input.tax.details?.months?.map((m) => m.taxableSalary)).toEqual([
      100_000n,
      100_000n,
      90_000n,
    ]);
  });

  it('are dropped only for a month the product paid in full this tax year', () => {
    const opening = [month('2026-04'), month('2026-05')];
    const row = locked('2026-05-01', '2026-05-31');
    // A one-off beside the salary, or a row of last year, stands for no month's pay.
    const oneOff = assemble({ opening, earlier: [{ ...row, mode: 'one_off' }] });
    expect(oneOff.tax.ytdTaxableSalary).toBe(2n * 100_000n + 90_000n);
    const lastYear = assemble({ opening, earlier: [locked('2026-01-01', '2026-01-31')] });
    expect(lastYear.tax.ytdTaxableSalary).toBe(2n * 100_000n);
  });

  it('win over the nil month of a locked run, which counts only where there is nothing else', () => {
    const input = assemble({
      opening: [month('2026-04'), month('2026-05')],
      groupLockedPeriods: ['2026-05-01', '2026-06-01'],
    });
    expect(
      input.tax.details?.months?.map((m) => [m.periodFrom, m.taxableSalary, m.nilPay ?? false]),
    ).toEqual([
      ['2026-04-01', 100_000n, false],
      ['2026-05-01', 100_000n, false],
      ['2026-06-01', 0n, true],
    ]);
    expect(input.tax.ytdTaxableSalary).toBe(200_000n);
  });

  it('take the requested regime for a month with nothing paid', () => {
    const input = assemble({
      opening: [month('2026-04', { regime: null, taxableSalary: 0n, tds: 0n })],
    });
    expect(input.tax.details?.months?.map((m) => [m.taxableSalary, m.regime])).toEqual([
      [0n, 'old'],
    ]);
  });

  it('keep a person covered by ESI for the rest of the contribution period', () => {
    const covered = (esiPeriod: string) =>
      assemble({ opening: [month('2026-06', { esiCovered: true, esiPeriod })] }).statutory.esi
        .coveredEarlierInPeriod;
    expect(covered('1')).toBe(true);
    expect(covered('2')).toBe(false);
    expect(assemble({}).statutory.esi.coveredEarlierInPeriod).toBe(false);
  });
});

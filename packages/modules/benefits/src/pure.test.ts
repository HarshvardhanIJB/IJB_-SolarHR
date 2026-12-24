import { describe, expect, it } from 'vitest';
import {
  addDays,
  allocate,
  classOfRelation,
  coverProblems,
  dueMonths,
  endorsementChanges,
  esiFromRun,
  joiningWindow,
  monthCharge,
  monthlyShare,
  parsePremiumLine,
  quote,
  renewalWindow,
  usualShare,
  type CoverRule,
  type DeductionTerms,
  type Rate,
} from './pure';

const YEAR = { from: '2026-04-01', to: '2027-03-31' };

const terms = (changes: Partial<DeductionTerms> = {}): DeductionTerms => ({
  annualEmployeePaise: 600_000n,
  period: YEAR,
  fromDate: '2026-04-01',
  toDate: null,
  partMonth: 'full_month',
  unpaidLeave: 'deduct',
  exitCover: 'exit_date',
  ...changes,
});

describe('the monthly share', () => {
  it('adds up to the yearly share exactly, whatever it does not divide into', () => {
    for (const total of [600_000n, 100_001n, 7n]) {
      let sum = 0n;
      for (let i = 0; i < 12; i += 1)
        sum += monthlyShare(total, YEAR, addDays('2026-04-15', i * 30), 'full_month');
      expect(sum).toBe(total);
    }
    expect(monthlyShare(600_000n, YEAR, '2026-08-01', 'full_month')).toBe(50_000n);
    expect(monthlyShare(600_000n, YEAR, '2026-03-01', 'full_month')).toBe(0n);
    expect(monthlyShare(600_000n, YEAR, '2027-04-01', 'full_month')).toBe(0n);
  });

  it('takes the yearly share, to the paisa, over a whole policy under every part-month rule', () => {
    const rules = ['full_month', 'daily', 'first_day'] as const;
    const lengths = [1, 14, 28, 30, 31, 45, 181, 364, 365, 366, 500, 730];
    const totals = [1n, 1_300_000n, 99_999_997n];
    const wrong: string[] = [];
    // Every start day of a year and more (a leap February included).
    for (let start = 0; start < 430; start += 1) {
      const from = addDays('2027-01-01', start);
      for (const length of lengths) {
        const period = { from, to: addDays(from, length - 1) };
        const total = totals[(start + length) % totals.length]!;
        for (const partMonth of rules) {
          const row = terms({ annualEmployeePaise: total, period, fromDate: from, partMonth });
          let sum = 0n;
          for (const month of dueMonths([row], period.to, new Set()))
            sum += monthCharge([row], month, null, null);
          if (sum !== total) wrong.push(`${from}+${length} ${partMonth}: ${sum} of ${total}`);
        }
      }
    }
    expect(wrong.slice(0, 5)).toEqual([]);
  }, 60_000);

  it('splits a policy from the middle of April by the rule, and shows a whole month', () => {
    const period = { from: '2027-04-15', to: '2028-04-14' };
    const months = (partMonth: 'full_month' | 'daily' | 'first_day') =>
      ['2027-04-01', '2027-05-01', '2028-04-01'].map((m) =>
        monthlyShare(1_300_000n, period, m, partMonth),
      );
    // 13 calendar months, each in full.
    expect(months('full_month')).toEqual([100_000n, 100_000n, 100_000n]);
    // Twelve months have their 1st in the period; the first April does not.
    expect(months('first_day')).toEqual([0n, 108_333n, 108_334n]);
    // 16 of 30 days, a whole month, 14 of 30 days: twelve months in all.
    expect(months('daily')).toEqual([57_777n, 108_334n, 50_556n]);
    expect(usualShare(1_300_000n, period, '2027-04-15', 'daily')).toBe(108_334n);
    expect(usualShare(1_300_000n, period, '2027-04-15', 'first_day')).toBe(108_333n);
  });
});

describe('what a locked run says about ESI', () => {
  const line = (code: string, amount: string) => ({ code, amount });

  it('reads nothing from a month without wages, when no amount is written either way', () => {
    expect(esiFromRun([line('esi.employee', '15800')], '2100000')).toBe(true);
    expect(esiFromRun([line('earning.basic', '3000000')], '3000000')).toBe(false);
    // A whole month of leave without pay: not a sign that ESI no longer covers them.
    expect(esiFromRun([], '0')).toBeNull();
  });
});

describe('a part month, unpaid leave and an exit', () => {
  it('charges a full month, only a month covered from the 1st, or by the days', () => {
    const joined = { fromDate: '2026-09-21' };
    expect(monthCharge([terms(joined)], '2026-09-01', null, null)).toBe(50_000n);
    expect(
      monthCharge([terms({ ...joined, partMonth: 'first_day' })], '2026-09-01', null, null),
    ).toBe(0n);
    // Ten of the thirty days of September.
    expect(monthCharge([terms({ ...joined, partMonth: 'daily' })], '2026-09-01', null, null)).toBe(
      16_667n,
    );
    expect(monthCharge([terms(joined)], '2026-08-01', null, null)).toBe(0n);
  });

  it('charges a change in the middle of a month once, at the later share', () => {
    const rows = [
      terms({ annualEmployeePaise: 240_000n, toDate: '2026-09-14' }),
      terms({ fromDate: '2026-09-15' }),
    ];
    expect(monthCharge(rows, '2026-09-01', null, null)).toBe(50_000n);
    expect(monthCharge(rows, '2026-08-01', null, null)).toBe(20_000n);
    const daily = rows.map((r) => ({ ...r, partMonth: 'daily' as const }));
    // 14 days at 20,000 and 16 days at 50,000 of 30.
    expect(monthCharge(daily, '2026-09-01', null, null)).toBe(9_333n + 26_667n);
  });

  it('ends cover on the date the policy says when the person leaves', () => {
    expect(monthCharge([terms()], '2026-10-01', '2026-09-10', null)).toBe(0n);
    expect(monthCharge([terms()], '2026-09-01', '2026-09-10', null)).toBe(50_000n);
    expect(monthCharge([terms({ partMonth: 'daily' })], '2026-09-01', '2026-09-10', null)).toBe(
      16_667n,
    );
    expect(
      monthCharge(
        [terms({ partMonth: 'daily', exitCover: 'month_end' })],
        '2026-09-01',
        '2026-09-10',
        null,
      ),
    ).toBe(50_000n);
  });

  it('keeps, pro-rates or waives the share of a month without pay', () => {
    const half = { daysEmployedMilli: 30_000, lopMilli: 15_000 };
    const none = { daysEmployedMilli: 30_000, lopMilli: 30_000 };
    expect(monthCharge([terms()], '2026-09-01', null, none)).toBe(50_000n);
    expect(monthCharge([terms({ unpaidLeave: 'pro_rata' })], '2026-09-01', null, half)).toBe(
      25_000n,
    );
    expect(monthCharge([terms({ unpaidLeave: 'waive_if_unpaid' })], '2026-09-01', null, half)).toBe(
      50_000n,
    );
    expect(monthCharge([terms({ unpaidLeave: 'waive_if_unpaid' })], '2026-09-01', null, none)).toBe(
      0n,
    );
  });

  it('asks for every month of cover that no run has taken, within the policy period', () => {
    const rows = [terms({ fromDate: '2026-08-10' })];
    expect(dueMonths(rows, '2026-09-30', new Set())).toEqual(['2026-08-01', '2026-09-01']);
    expect(dueMonths(rows, '2026-09-30', new Set(['2026-08-01']))).toEqual(['2026-09-01']);
    expect(dueMonths(rows, '2027-06-30', new Set()).at(-1)).toBe('2027-03-01');
    expect(dueMonths(rows, '2026-07-31', new Set())).toEqual([]);
  });
});

describe('who may be covered and what it costs', () => {
  const rules: CoverRule[] = [
    { memberClass: 'self', minAge: null, maxAge: 70, maxCount: null },
    { memberClass: 'spouse', minAge: 18, maxAge: 65, maxCount: 1 },
    { memberClass: 'child', minAge: null, maxAge: 25, maxCount: 2 },
  ];

  it('checks the class, the age on the day cover starts and the head count', () => {
    const problems = coverProblems(
      [
        { key: 'a', memberClass: 'self', dateOfBirth: null },
        { key: 'b', memberClass: 'spouse', dateOfBirth: '2009-09-01' },
        { key: 'c', memberClass: 'child', dateOfBirth: '2000-08-31' },
        { key: 'd', memberClass: 'child', dateOfBirth: '2020-01-01' },
        { key: 'e', memberClass: 'child', dateOfBirth: '2021-01-01' },
        { key: 'f', memberClass: 'child', dateOfBirth: '2022-01-01' },
        { key: 'g', memberClass: 'parent', dateOfBirth: '1960-01-01' },
      ],
      rules,
      '2026-08-31',
    );
    expect(problems).toEqual([
      { key: 'b', problem: 'too_young' },
      { key: 'c', problem: 'too_old' },
      { key: 'f', problem: 'count' },
      { key: 'g', problem: 'class' },
    ]);
  });

  it('takes the grade’s own rate, else the rate for every grade', () => {
    const rate = (gradeId: string | null, employeePaise: bigint): Rate => ({
      gradeId,
      memberClass: 'self',
      sumInsuredPaise: 1n,
      premiumPaise: 1_000_000n,
      employeePaise,
    });
    const rates = [rate(null, 100n), rate('g1', 200n)];
    const self = [{ key: 'self', memberClass: 'self' as const }];
    expect(quote(self, rates, 'g1').employeePaise).toBe(200n);
    expect(quote(self, rates, 'g2').employeePaise).toBe(100n);
    expect(quote([{ key: 'x', memberClass: 'child' }], rates, 'g1').unrated).toEqual(['x']);
  });

  it('reads the family list’s relations', () => {
    expect(['Wife', 'husband', 'Son', 'Mother', 'Cousin'].map(classOfRelation)).toEqual([
      'spouse',
      'spouse',
      'child',
      'parent',
      null,
    ]);
  });
});

describe('windows', () => {
  it('opens for the days set, on joining within the policy period and at a renewal', () => {
    expect(joiningWindow('2026-08-10', YEAR, 30)).toEqual({ from: '2026-08-10', to: '2026-09-08' });
    expect(joiningWindow('2020-01-01', YEAR, 30)).toBeNull();
    expect(renewalWindow(YEAR, 30)).toEqual({ from: '2026-04-01', to: '2026-04-30' });
  });
});

describe('what payroll takes', () => {
  it('reads the one line per kind a locked run took', () => {
    expect(parsePremiumLine('deduction.src.benefits.health')).toBe('health');
    expect(parsePremiumLine('deduction.src.benefits.term')).toBe('term');
    expect(parsePremiumLine('carried.src.benefits.health')).toBeNull();
    expect(parsePremiumLine('deduction.src.loans.iabc')).toBeNull();
  });

  it('spreads what was taken over the months asked for, the earliest first', () => {
    const months = [{ owed: 100n }, { owed: 100n }, { owed: 0n }, { owed: 100n }];
    expect(allocate(months, 150n).map((x) => x.taken)).toEqual([100n, 50n, 0n, 0n]);
    expect(allocate(months, 300n).map((x) => x.taken)).toEqual([100n, 100n, 0n, 100n]);
    expect(allocate(months, 0n).map((x) => x.taken)).toEqual([0n, 0n, 0n, 0n]);
  });
});

describe('the insurer’s list', () => {
  const member = { memberId: 'm', coverFrom: '2026-08-10', coverTo: null as string | null };

  it('adds once, deletes once, adds again after a reinstatement and corrects a moved end', () => {
    expect(endorsementChanges([member], new Map())).toEqual([
      { memberId: 'm', action: 'add', effectiveDate: '2026-08-10' },
    ]);
    const added = new Map([['m', { action: 'add' as const, effectiveDate: '2026-08-10' }]]);
    expect(endorsementChanges([member], added)).toEqual([]);
    const ended = { ...member, coverTo: '2026-09-30' };
    expect(endorsementChanges([ended], added)).toEqual([
      { memberId: 'm', action: 'delete', effectiveDate: '2026-09-30' },
    ]);
    const deleted = new Map([['m', { action: 'delete' as const, effectiveDate: '2026-09-30' }]]);
    expect(endorsementChanges([ended], deleted)).toEqual([]);
    expect(endorsementChanges([member], deleted)).toEqual([
      { memberId: 'm', action: 'add', effectiveDate: '2026-10-01' },
    ]);
    expect(endorsementChanges([{ ...member, coverTo: '2026-10-15' }], deleted)).toEqual([
      { memberId: 'm', action: 'delete', effectiveDate: '2026-10-15' },
    ]);
  });

  it('never reports a cover that ended before it began', () => {
    expect(endorsementChanges([{ ...member, coverTo: '2026-08-09' }], new Map())).toEqual([]);
  });
});

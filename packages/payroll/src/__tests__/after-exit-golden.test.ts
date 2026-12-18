/**
 * GOLDEN CASES for a payment after exit (WP-39) on the frozen, INVENTED rule book
 * (fixtures/frozen-book.ts + fixtures/frozen-after-exit.ts). Every figure is worked by hand from
 * these invented values — none is statutory:
 *   Tax year 2026-27 (it_act_2025): new slabs nil to ₹4 L, 10 % to ₹8 L, 25 % above; standard
 *   deduction ₹70,000; rebate to ₹6 L taxable, max ₹30,000, marginal relief; cess 5 %; income and
 *   tax rounded to the nearest ₹10; TDS per period rounded to ₹1.
 *   2025-26 (it_act_1961) is not used: the payment date decides the tax year.
 *   PF (from 17 Sep 2026): 10 % / 10 %, EPS 7.5 %, EDLI 0.4 %, admin 0.6 %, ceiling ₹22,000.
 *   Wages: exclusions above 40 % of all remuneration are added back.
 *   after_exit_payments: no levy applies unless the case switches it on; with no PAN the tax is
 *   the higher of the worked-out tax and 15 % of the taxable payment, nil when the year's tax is nil.
 * State XB has no professional tax or LWF. People, salaries and payments are invented.
 *
 * The payment is made in November 2026 (paid 30 Nov), months after the person left.
 */
import { describe, expect, it } from 'vitest';
import {
  computeEmployee,
  replayEmployee,
  salaryTaxCalculator,
  type EmployeeInput,
  type EmployeeResult,
  type TaxMonthRecord,
} from '../index';
import { amounts, employee, rs, show, totals } from './fixtures/employees';
import { frozenBook } from './fixtures/frozen-book';
import { frozenAfterExit, type AfterExitSwitches } from './fixtures/frozen-after-exit';

const XB = { country: 'IN', state: 'XB', entity: 'INVCO' };
const calc = { taxCalculator: salaryTaxCalculator };
const book = (on: AfterExitSwitches = {}) => frozenBook([frozenAfterExit(on)]);

const record = (ym: string, salary: number, tds: number): TaxMonthRecord => ({
  periodFrom: `${ym}-01`,
  taxableSalary: rs(salary),
  hraReceived: 0n,
  basicSalary: rs(salary),
  professionalTax: 0n,
  tds: rs(tds),
  regime: 'new',
});

interface Case {
  exitDate: string;
  joiningDate?: string;
  /** Earlier pay of the tax year with this employer, as stored month records. */
  months?: TaxMonthRecord[];
  bonus?: number;
  exGratia?: number;
  recovery?: number;
  pan?: boolean;
  afterExit?: boolean;
}

function input(c: Case): EmployeeInput {
  const base = employee('2026-11', { scope: XB });
  const months = c.months ?? [];
  const oneOffs: EmployeeInput['oneOffEarnings'] = [];
  if (c.bonus)
    oneOffs.push({
      code: 'bonus',
      amount: rs(c.bonus),
      category: 'statutory_bonus',
      taxable: true,
    });
  if (c.exGratia)
    oneOffs.push({
      code: 'ex_gratia',
      amount: rs(c.exGratia),
      category: 'other_excluded',
      taxable: true,
    });
  return {
    ...base,
    employment: { joiningDate: c.joiningDate ?? '2024-01-01', exitDate: c.exitDate },
    salary: [],
    statutory: { ...base.statutory, minimumWage: { zone: 'z1', skill: 'skilled' } },
    time: { lopDays: '0' },
    oneOffEarnings: oneOffs,
    deductions: c.recovery
      ? [
          {
            code: 'advance',
            amount: rs(c.recovery),
            type: 'advance',
            section: 'recovery',
          },
        ]
      : [],
    tax: {
      regime: 'new',
      ageBand: 'below_60',
      resident: true,
      ytdTaxableSalary: months.reduce((s, m) => s + m.taxableSalary, 0n),
      ytdTds: months.reduce((s, m) => s + m.tds, 0n),
      ...(months.length > 0 ? { details: { regimeSoFar: 'new', months } } : { details: {} }),
    },
    ...(c.afterExit === false ? {} : { afterExit: { panOnRecord: c.pan ?? true } }),
  };
}

const run = (c: Case, on: AfterExitSwitches = {}): EmployeeResult =>
  computeEmployee(book(on), input(c), calc);

const codes = (r: EmployeeResult) => r.issues.map((i) => `${i.severity}:${i.code}`);

/** Left 31 Jul 2026 after four months at ₹2,00,000; ₹34,650 deducted (the year's tax on ₹8 L). */
const SAME_YEAR: Case = {
  exitDate: '2026-07-31',
  months: [
    record('2026-04', 200000, 8000),
    record('2026-05', 200000, 8000),
    record('2026-06', 200000, 8000),
    record('2026-07', 200000, 10650),
  ],
};

describe('payment after exit: golden cases', () => {
  it('left earlier in the same tax year, pay and tax already recorded: only the extra tax', () => {
    // Year: 8,00,000 + 50,000 = 8,50,000 − 70,000 = 7,80,000 taxable → 10 % of 3,80,000 = 38,000
    // + cess 1,900 = 39,900. Deducted 34,650 → 5,250 now (no months left to spread over).
    const r = run({ ...SAME_YEAR, bonus: 50000 });
    expect(r.status).toBe('ok');
    expect(amounts(r)).toEqual({ 'oneoff.bonus': '50000.00', tds: '5250.00' });
    expect(totals(r)).toEqual({
      gross: '50000.00',
      deductions: '5250.00',
      net: '44750.00',
      employer: '0.00',
    });
    expect(r.facts.time).toBeUndefined();
    expect(r.facts.afterExit).toEqual({
      exitDate: '2026-07-31',
      applied: { pf: false, esi: false, pt: false, lwf: false },
      panOnRecord: true,
    });
    expect(r.facts.tax?.['periodsRemainingAfterThis']).toBe('0');
    expect(show(r.taxSheet!.regimes[0]!.annualTax)).toBe('39900.00');
    // Recorded where the returns read it: the month record of the stored tax sheet.
    expect(r.taxSheet?.monthRecord).toMatchObject({
      periodFrom: '2026-11-01',
      taxableSalary: rs(50000),
      tds: rs(5250),
    });
    // No minimum-wage check and no levy: nothing about a month of work.
    expect(codes(r).filter((c) => !c.endsWith('RULE_UNVERIFIED'))).toEqual([]);
    expect(r.pin.versionIds).toContain('t.after_exit');
  });

  it('left in a previous tax year: the tax year of payment, nothing recorded in it', () => {
    // Left Feb 2026 (2025-26); paid Nov 2026 → 2026-27 rules. 9,00,000 − 70,000 = 8,30,000 →
    // 40,000 + 25 % of 30,000 = 47,500 + cess 2,375 = 49,875 → nearest ₹10 = 49,880.
    const r = run({ exitDate: '2026-02-28', joiningDate: '2023-06-01', bonus: 900000 });
    expect(r.status).toBe('ok');
    expect(r.taxSheet?.taxYear).toBe('2026-27');
    expect(amounts(r)).toEqual({ 'oneoff.bonus': '900000.00', tds: '49880.00' });
    expect(totals(r).net).toBe('850120.00');
  });

  it('an amount that leaves the year below the taxable limit: no tax, with or without a PAN', () => {
    // 4 × 50,000 + 30,000 = 2,30,000 − 70,000 = 1,60,000: below ₹4 L.
    const months = ['04', '05', '06', '07'].map((m) => record(`2026-${m}`, 50000, 0));
    const withPan = run({ exitDate: '2026-07-31', months, bonus: 30000 });
    expect(amounts(withPan)).toEqual({ 'oneoff.bonus': '30000.00' });
    expect(totals(withPan).net).toBe('30000.00');
    const noPan = run({ exitDate: '2026-07-31', months, bonus: 30000, pan: false });
    expect(amounts(noPan)).toEqual({ 'oneoff.bonus': '30000.00' });
    expect(noPan.issues.find((i) => i.code === 'TAX_NO_PAN')).toMatchObject({
      severity: 'warning',
      params: { computed: '0', deducted: '0' },
    });
  });

  it('no PAN on record: the pack’s rule raises the tax', () => {
    // Worked-out tax 5,250 (first case); 15 % of 50,000 = 7,500 is higher.
    const r = run({ ...SAME_YEAR, bonus: 50000, pan: false });
    expect(r.status).toBe('ok');
    expect(amounts(r)).toEqual({ 'oneoff.bonus': '50000.00', tds: '7500.00' });
    expect(totals(r).net).toBe('42500.00');
    expect(r.facts.afterExit?.panOnRecord).toBe(false);
    expect(r.facts.tax?.['tdsWithoutPan']).toBe(String(rs(7500)));
    expect(r.taxSheet?.tds.amount).toBe(rs(7500));
    expect(r.taxSheet?.monthRecord.tds).toBe(rs(7500));
    expect(r.taxSheet?.tds.lines.at(-1)).toMatchObject({
      key: 'tds.no_pan',
      amount: rs(7500),
      labelParams: { section: 'S-INV-NOPAN' },
    });
    expect(r.issues.find((i) => i.code === 'TAX_NO_PAN')?.params).toEqual({
      computed: String(rs(5250)),
      deducted: String(rs(7500)),
    });
  });

  it('no PAN, the year’s tax already deducted in full: the rate still applies (pack assumption)', () => {
    // Deducted so far 39,900 = the year's tax with this payment (first case), so the worked-out tax
    // is 0; the year's tax is not nil, so 15 % of 50,000 = 7,500 is deducted (the sign-off line
    // asks the consultant whether that can exceed the tax due).
    const paid = [
      record('2026-04', 200000, 8000),
      record('2026-05', 200000, 8000),
      record('2026-06', 200000, 8000),
      record('2026-07', 200000, 15900),
    ];
    const r = run({ exitDate: '2026-07-31', months: paid, bonus: 50000, pan: false });
    expect(amounts(r)).toEqual({ 'oneoff.bonus': '50000.00', tds: '7500.00' });
    expect(totals(r).net).toBe('42500.00');
    expect(r.issues.find((i) => i.code === 'TAX_NO_PAN')?.params).toEqual({
      computed: '0',
      deducted: String(rs(7500)),
    });
  });

  it('no PAN and no year’s tax from the calculator: the row is blocked, never taxed as nil', () => {
    // A calculator whose facts lack the year's tax (or give it in no whole paise) cannot feed the
    // no-PAN rule; reading it as nothing would skip the rule without a word.
    const withFacts = (change: (f: Record<string, string>) => Record<string, string>) => ({
      taxCalculator: {
        id: salaryTaxCalculator.id,
        calculate: (...args: Parameters<typeof salaryTaxCalculator.calculate>) => {
          const out = salaryTaxCalculator.calculate(...args);
          return { ...out, facts: change({ ...out.facts }) };
        },
      },
    });
    const missing = withFacts((f) => {
      delete f['annualTax'];
      delete f['annualTaxWithOneOffs'];
      return f;
    });
    const noPan = input({ ...SAME_YEAR, bonus: 50000, pan: false });
    const blocked = computeEmployee(book(), noPan, missing);
    expect(blocked.status).toBe('blocked');
    expect(blocked.issues).toContainEqual(
      expect.objectContaining({
        code: 'INVALID_INPUT',
        params: expect.objectContaining({ path: 'tax.annualTax' }),
      }),
    );
    const malformed = withFacts((f) => ({ ...f, annualTaxWithOneOffs: '12.5' }));
    expect(computeEmployee(book(), noPan, malformed).status).toBe('blocked');
    // With a PAN the rule is not used, so the same calculator still computes.
    const withPan = input({ ...SAME_YEAR, bonus: 50000 });
    expect(computeEmployee(book(), withPan, missing).status).toBe('ok');
  });

  it('tax still due for the year that takes the whole payment is said on its own', () => {
    // Four months of ₹2,00,000 with nothing deducted: the year's tax on ₹8.1 L (₹35,700) is due now
    // and alone exceeds the ₹10,000 paid.
    const owed = [
      record('2026-04', 200000, 0),
      record('2026-05', 200000, 0),
      record('2026-06', 200000, 0),
      record('2026-07', 200000, 0),
    ];
    const r = run({ exitDate: '2026-07-31', months: owed, bonus: 10000 });
    expect(r.status).toBe('blocked');
    expect(codes(r)).toContain('blocking:AFTER_EXIT_TAX_TAKES_ALL');
    expect(codes(r)).not.toContain('blocking:AFTER_EXIT_NOTHING_TO_PAY');
  });

  it('a partial recovery: the cap leaves a carry-forward and a positive net', () => {
    // Year: 8,00,000 + 20,000 − 70,000 = 7,50,000 → 35,000 + cess 1,750 = 36,750; deducted 34,650
    // → TDS 2,100. Wages 20,000 are within the cap's ₹30,000 coverage: cap ₹10,000 (50 %), of which
    // TDS uses 2,100, so 7,900 of the 15,000 advance is recovered and 7,100 carried forward.
    // Net 20,000 − 2,100 − 7,900 = 10,000.
    const r = run({ ...SAME_YEAR, bonus: 20000, recovery: 15000 });
    expect(r.status).toBe('ok');
    expect(amounts(r)).toEqual({
      'oneoff.bonus': '20000.00',
      tds: '2100.00',
      'recovery.advance': '7900.00',
    });
    expect(totals(r).net).toBe('10000.00');
    expect(r.carryForwards).toEqual([
      { code: 'advance', type: 'advance', amount: rs(7100), reason: 'DEDUCTION_CAP' },
    ]);
  });

  it('counts no month after the last day for the year’s months (no inferred months after exit)', () => {
    // No stored month records and a claim: the months with this employer are April to July (4),
    // not April to November.
    const i = input({ exitDate: '2026-07-31', bonus: 50000 });
    const r = computeEmployee(
      book(),
      {
        ...i,
        tax: {
          ...i.tax,
          details: { claims: { investments: { declared: rs(10000) } } },
        },
      },
      calc,
    );
    expect(r.issues.find((x) => x.code === 'TAX_HISTORY_INCOMPLETE')?.params).toEqual({
      months: '4',
    });
  });

  it('an ex-gratia amount beside a statutory bonus: each keeps its own line and category', () => {
    const r = run({ ...SAME_YEAR, bonus: 30000, exGratia: 20000 });
    expect(amounts(r)).toEqual({
      'oneoff.bonus': '30000.00',
      'oneoff.ex_gratia': '20000.00',
      tds: '5250.00',
    });
    expect(totals(r).net).toBe('44750.00');
    expect(r.lines.find((l) => l.code === 'oneoff.ex_gratia')?.taxable).toBe(true);
  });

  it('a levy the pack switches on is worked out on the payment’s own wage bases', () => {
    // Exclusions 50,000, all of the remuneration: 50,000 − 40 % = 30,000 added back → PF wage
    // 30,000, contribution wage capped at 22,000: employee 2,200, employer 2,200 of which EPS
    // 7.5 % = 1,650 and EPF 550; EDLI 0.4 % = 88; admin 0.6 % = 132. Tax unchanged.
    const r = run({ ...SAME_YEAR, bonus: 30000, exGratia: 20000 }, { pf: true });
    expect(amounts(r)).toEqual({
      'oneoff.bonus': '30000.00',
      'oneoff.ex_gratia': '20000.00',
      'pf.employer_epf': '550.00',
      'pf.eps': '1650.00',
      'pf.edli': '88.00',
      'pf.admin': '132.00',
      'pf.employee': '2200.00',
      tds: '5250.00',
    });
    expect(totals(r).net).toBe('42550.00');
    expect(r.facts.afterExit?.applied).toEqual({ pf: true, esi: false, pt: false, lwf: false });
    expect(r.facts.pf?.contributionWage).toBe(rs(22000));
  });

  it('an amount of zero after recoveries is not a payment', () => {
    const recovered = run({ ...SAME_YEAR, bonus: 40000, recovery: 40000 });
    expect(recovered.status).toBe('blocked');
    expect(totals(recovered).net).toBe('0.00');
    expect(codes(recovered)).toContain('blocking:AFTER_EXIT_NOTHING_TO_PAY');
    const nothing = run({ ...SAME_YEAR });
    expect(nothing.status).toBe('blocked');
    expect(codes(nothing)).toContain('blocking:AFTER_EXIT_NOTHING_TO_PAY');
  });

  it('replays identically from the stored input and result', () => {
    const i = input({ ...SAME_YEAR, bonus: 50000, pan: false });
    const r = computeEmployee(book(), i, calc);
    expect(replayEmployee(book(), i, r, { ...calc, usePins: true }).identical).toBe(true);
  });
});

describe('payment after exit: an explicit mode, never a fallback', () => {
  it('a regular member with no employment in the period is still refused', () => {
    const r = run({ ...SAME_YEAR, bonus: 50000, afterExit: false });
    expect(r.status).toBe('blocked');
    expect(r.lines).toEqual([]);
    expect(r.issues[0]).toMatchObject({ code: 'NOT_EMPLOYED_IN_PERIOD', severity: 'blocking' });
  });

  it('the mode is refused when the employment reaches into the period, or has no end', () => {
    const inside = run({ exitDate: '2026-11-10', bonus: 50000 });
    expect(inside.status).toBe('blocked');
    expect(inside.issues[0]).toMatchObject({
      code: 'EMPLOYED_IN_PERIOD',
      params: { exitDate: '2026-11-10' },
    });
    const open = computeEmployee(
      book(),
      { ...input({ exitDate: '2026-07-31', bonus: 1 }), employment: { joiningDate: '2024-01-01' } },
      calc,
    );
    expect(open.issues[0]?.code).toBe('EMPLOYED_IN_PERIOD');
    const backwards = run({ exitDate: '2023-12-31', bonus: 50000 });
    expect(backwards.issues[0]).toMatchObject({
      code: 'INVALID_INPUT',
      params: { path: 'employment.exitDate' },
    });
  });

  it('a book without the after-exit pack blocks the payment, naming the pack', () => {
    const r = computeEmployee(frozenBook(), input({ ...SAME_YEAR, bonus: 50000 }), calc);
    expect(r.status).toBe('blocked');
    expect(r.issues[0]).toMatchObject({
      code: 'NO_RULE',
      params: { pack: 'after_exit_payments' },
    });
  });
});

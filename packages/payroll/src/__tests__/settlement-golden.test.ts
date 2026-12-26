/**
 * GOLDEN CASES for the full and final settlement (WP-37) on the frozen, INVENTED book
 * (fixtures/frozen-book.ts + fixtures/frozen-settlement.ts) and the invented policy there:
 *   encashment = round_rupee(basic_da × days / 30); notice = round_rupee(gross × days / month days);
 *   a resignation's unserved notice is recovered; leave encashment in `other_excluded`.
 * The person is invented: INV-201, state XB (no PT or LWF), ₹50,000 a month (basic 30,000 +
 * special allowance 20,000, no HRA), PF member on the ceiling, joined 1 Apr 2023 (no gratuity:
 * under five years), ₹3,50,000 taxable salary paid April–October 2026 and no TDS so far.
 * Frozen PF from 17 Sep 2026: 10 % / 10 % on at most ₹22,000; EPS 7.5 %; EDLI 0.4 %; admin 0.6 %.
 * ESI ceiling ₹20,000. Deduction cap 50 % of gross for gross up to ₹30,000. New-regime 2026-27:
 * nil to ₹4,00,000 after the ₹70,000 standard deduction.
 */
import { describe, expect, it } from 'vitest';
import {
  computeSettlement,
  type EmployeeInput,
  type SettlementInput,
  type SettlementResult,
} from '../index';
import { employee, fixedSalary, rs, show } from './fixtures/employees';
import { SETTLEMENT_POLICY, settlementBook } from './fixtures/frozen-settlement';

const book = settlementBook();

function base(over: Partial<EmployeeInput> = {}): EmployeeInput {
  const e = employee('2026-11', {
    employeeId: 'INV-201',
    scope: { country: 'IN', state: 'XB', entity: 'INVCO' },
    employment: { joiningDate: '2023-04-01' },
    salary: [fixedSalary({ basic: 30000, special: 20000 }, '2023-04-01')],
  });
  return {
    ...e,
    statutory: { ...e.statutory, minimumWage: null },
    tax: { ...e.tax, ytdTaxableSalary: rs(350000), ytdTds: 0n },
    ...over,
  };
}

function settle(over: Partial<SettlementInput>): SettlementResult {
  return computeSettlement(book, {
    base: base(),
    reason: 'resignation',
    lastWorkingDay: '2026-11-14',
    isFixedTerm: false,
    notice: { requiredDays: 30, servedDays: 30 },
    leave: [],
    bonusMonths: null,
    heldSalary: [],
    recoveries: [],
    policy: SETTLEMENT_POLICY,
    ...over,
  });
}

const lines = (r: SettlementResult) =>
  Object.fromEntries(r.lines.filter((l) => l.amount !== 0n).map((l) => [l.code, show(l.amount)]));
const totals = (r: SettlementResult) =>
  Object.fromEntries(Object.entries(r.totals).map(([k, v]) => [k, show(v)]));

describe('full and final settlement golden cases', () => {
  it('resignation mid-month with leave encashment', () => {
    // Last day 14 Nov 2026 (14 of 30 days): basic 30,000 × 14 / 30 = 14,000; special 20,000 × 14
    // / 30 = 9,333.33 → 9,333. Earned leave 12 days (casual leave is not encashable):
    // 30,000 × 12 / 30 = 12,000. Exemption: least of 12,000, ₹25 lakh, 10 × 30,000 and the cash
    // value of 12 days (≤ 30 × 3 completed years) = 12,000 → all of it exempt (not taxable).
    // Wage bases: Code wages 14,000 + 9,333 = 23,333; exclusions 12,000 ≤ 40 % of 35,333 → no
    // add-back. PF on 22,000 (ceiling): employee 2,200; employer 2,200 = EPS 1,650 + EPF 550; EDLI
    // 88; admin 132. ESI: 23,333 > 20,000, not covered. TDS: 3,50,000 + 23,333 = 3,73,333 − 70,000
    // = 3,03,330 (rounded to ₹10) < 4 lakh → nil.
    // Net = 35,333 − 2,200 = 33,133.
    const r = settle({
      leave: [
        { code: 'EL', label: 'Earned leave', balanceDays: '12', encashable: true, capDays: null },
        { code: 'CL', label: 'Casual leave', balanceDays: '3', encashable: false, capDays: null },
      ],
    });
    expect(r.status).toBe('ok');
    expect(r.items.map((i) => [i.code, show(i.amount), i.taxable])).toEqual([
      ['encash_el_x', '12000.00', false],
    ]);
    expect(lines(r)).toEqual({
      'earning.basic': '14000.00',
      'earning.special': '9333.00',
      'oneoff.src.settlement.encash_el_x': '12000.00',
      'pf.employer_epf': '550.00',
      'pf.eps': '1650.00',
      'pf.edli': '88.00',
      'pf.admin': '132.00',
      'pf.employee': '2200.00',
    });
    expect(totals(r)).toEqual({
      gross: '35333.00',
      deductions: '2200.00',
      paidNow: '33133.00',
      heldSalary: '0.00',
      payable: '33133.00',
      recoverable: '0.00',
      net: '33133.00',
      employerContributions: '2420.00',
    });
    expect(r.gratuity?.eligible).toBe(false);
    expect(r.encashment.map((e) => [e.code, e.days])).toEqual([
      ['EL', '12'],
      ['CL', '0'],
    ]);
  });

  it('notice shortfall recovered within the deduction cap; the rest is recoverable', () => {
    // 60 days' notice, 40 served: 20 days × 50,000 / 30 = 33,333.33 → 33,333 to recover.
    // Gross 23,333 (as above, no leave) ≤ ₹30,000, so the cap applies: round_down_rupee(23,333 ×
    // 50 %) = 11,666. PF 2,200 is taken first, leaving 11,666 − 2,200 = 9,466 of the cap: 9,466 is
    // recovered now, 33,333 − 9,466 = 23,867 is carried as recoverable.
    // Net paid = 23,333 − 2,200 − 9,466 = 11,667; net position = 11,667 − 23,867 = −12,200.
    const r = settle({ notice: { requiredDays: 60, servedDays: 40 } });
    expect(r.notice).toMatchObject({ shortfallDays: 20, treatment: 'recover', amount: 3333300n });
    expect(lines(r)['recovery.src.settlement.notice_recovery']).toBe('9466.00');
    expect(r.engine.carryForwards).toEqual([
      expect.objectContaining({ amount: 2386700n, reason: 'DEDUCTION_CAP' }),
    ]);
    expect(totals(r)).toMatchObject({
      gross: '23333.00',
      deductions: '11666.00',
      paidNow: '11667.00',
      recoverable: '23867.00',
      net: '-12200.00',
    });
  });

  it('negative net: a recovery larger than the final pay', () => {
    // Last day 20 Nov: basic 30,000 × 20 / 30 = 20,000; special 13,333.33 → 13,333; gross 33,333
    // (> ₹30,000: no deduction cap). PF 2,200. An unreturned laptop, ₹45,000: only 33,333 − 2,200 =
    // 31,133 can be taken; 13,867 is recoverable. Net paid nil; net position −13,867.
    const r = settle({
      lastWorkingDay: '2026-11-20',
      recoveries: [
        { code: 'laptop', label: 'Laptop not returned', amount: rs(45000), type: 'asset' },
      ],
    });
    expect(lines(r)['recovery.src.settlement.rec_laptop']).toBe('31133.00');
    expect(totals(r)).toMatchObject({
      gross: '33333.00',
      paidNow: '0.00',
      recoverable: '13867.00',
      net: '-13867.00',
    });
    expect(r.issues.map((i) => i.code)).toEqual(expect.arrayContaining(['NEGATIVE_NET']));
  });

  it('includes a held salary and a pending reimbursement', () => {
    // Last day 30 Nov (full month): salary 50,000. An approved reimbursement already in the input
    // (registered payroll source `expenses`): ₹2,500, not taxable. PF 2,200. TDS: 3,50,000 +
    // 50,000 = 4,00,000 − 70,000 = 3,30,000 → nil. Net paid = 52,500 − 2,200 = 50,300.
    // October's pay of ₹47,800 was held: payable = 50,300 + 47,800 = 98,100.
    const withClaim = base({
      oneOffEarnings: [
        {
          code: 'src.expenses.c1_n',
          labelKey: 'Expense claim EXP-1 (not taxable)',
          amount: rs(2500),
          category: 'other_excluded',
          taxable: false,
        },
      ],
    });
    const r = settle({
      base: withClaim,
      lastWorkingDay: '2026-11-30',
      heldSalary: [{ periodFrom: '2026-10-01', net: rs(47800) }],
    });
    expect(lines(r)).toMatchObject({
      'earning.basic': '30000.00',
      'earning.special': '20000.00',
      'oneoff.src.expenses.c1_n': '2500.00',
      'pf.employee': '2200.00',
    });
    expect(totals(r)).toMatchObject({
      gross: '52500.00',
      paidNow: '50300.00',
      heldSalary: '47800.00',
      payable: '98100.00',
      recoverable: '0.00',
      net: '98100.00',
    });
  });

  it('termination without full notice pays the shortfall as notice pay', () => {
    // Terminated 14 Nov with 10 of 30 days' notice given: 20 × 50,000 / 30 = 33,333 notice pay,
    // a wage (other allowances, taxable). Gross 23,333 + 33,333 = 56,666; Code wages 56,666 → PF
    // on 22,000 = 2,200. TDS: 3,50,000 + 56,666 = 4,06,666 − 70,000 = 3,36,670 (₹10) → nil.
    // Net = 56,666 − 2,200 = 54,466.
    const r = settle({ reason: 'termination', notice: { requiredDays: 30, servedDays: 10 } });
    expect(r.notice).toMatchObject({ treatment: 'pay', amount: 3333300n });
    expect(totals(r)).toMatchObject({ gross: '56666.00', paidNow: '54466.00', net: '54466.00' });
  });

  it('pays gratuity outside every wage base (terminal_benefits), exempt from tax', () => {
    // Joined 1 Apr 2020, resigned 30 Nov 2026 with full notice: 6 years 8 months → 7 years counted.
    // Gratuity wage = the full month's Code wages 50,000: 50,000 × 15 / 26 × 7 = 52,50,000 / 26 =
    // 2,01,923.08 → ₹2,01,923, all exempt (below ₹20 lakh), category terminal_benefits: it counts in
    // no base, so PF stays 2,200 on the ceiling. TDS: 3,50,000 + 50,000 − 70,000 = 3,30,000 → nil.
    // Net = 50,000 + 2,01,923 − 2,200 = 2,49,723.
    const r = settle({
      base: base({ employment: { joiningDate: '2020-04-01' } }),
      lastWorkingDay: '2026-11-30',
    });
    expect(r.gratuity).toMatchObject({ eligible: true, countableYears: '7', amount: 20192300n });
    expect(r.items.map((i) => [i.code, show(i.amount), i.taxable, i.category])).toEqual([
      ['gratuity_x', '201923.00', false, 'terminal_benefits'],
    ]);
    expect(lines(r)['oneoff.src.settlement.gratuity_x']).toBe('201923.00');
    expect(lines(r)['pf.employee']).toBe('2200.00');
    expect(
      r.engine.lines.find((l) => l.code === 'oneoff.src.settlement.gratuity_x')?.wageBases,
    ).toEqual([]);
    expect(totals(r)).toMatchObject({ gross: '251923.00', paidNow: '249723.00', net: '249723.00' });
  });

  it('takes the start of service from the date given, not the employment row (seat transfer)', () => {
    // The employment row in the base input starts on 1 Oct 2023 (a seat transfer); service began
    // on 1 Apr 2020: 6 years 8 months → gratuity on 7 years, as above.
    const r = settle({
      base: base({ employment: { joiningDate: '2023-10-01' } }),
      serviceFrom: '2020-04-01',
      lastWorkingDay: '2026-11-30',
    });
    expect(r.service).toMatchObject({ completedYears: 6, extraMonths: 8 });
    expect(r.gratuity?.amount).toBe(20192300n);
  });

  it('pays an earlier year’s approved bonus the person left before receiving (review 2)', () => {
    // Left 30 Nov 2026; the 2025-26 bonus run approved ₹6,997 bonus and ₹500 ex-gratia for him but
    // pays with a later month's salary he will not draw. Both are paid here: gross 50,000 + 6,997 +
    // 500 = 57,497; PF stays 2,200 (bonus is outside PF wages; ex-gratia other_excluded is within the
    // 40 % exclusion share). TDS: 3,50,000 + 57,497 = 4,07,497 − 70,000 = 3,37,500 → nil.
    // Net = 57,497 − 2,200 = 55,297.
    const r = settle({
      lastWorkingDay: '2026-11-30',
      earlierBonus: [
        {
          year: '2025-26',
          bonus: rs(6997),
          exGratia: rs(500),
          rate: '8.33',
          exGratiaCategory: 'other_excluded',
        },
      ],
    });
    expect(r.items.map((i) => [i.code, show(i.amount)])).toEqual([
      ['bonus_2025_26', '6997.00'],
      ['ex_gratia_2025_26', '500.00'],
    ]);
    expect(totals(r)).toMatchObject({ gross: '57497.00', paidNow: '55297.00' });
  });

  it('pays no gratuity when it was already paid for this service (review 4)', () => {
    const r = settle({
      base: base({ employment: { joiningDate: '2020-04-01' } }),
      lastWorkingDay: '2026-11-30',
      gratuityPaid: true,
    });
    expect(r.gratuity).toBeNull();
    expect(r.items.filter((i) => i.group === 'gratuity')).toEqual([]);
  });

  it('counts the leaving month as paid where it was, and changes nothing where not said', () => {
    // Last day 14 Nov 2026 on a base that pays no day of it (paid outside this calculation).
    const paidOutside = base({ time: { lopDays: '14' } });
    const october = {
      periodFrom: '2026-10-01',
      bonusWage: rs(20000),
      daysWorked: '20',
      minimumWageMonthly: 0n,
    };
    const without = settle({ base: paidOutside, bonusMonths: [october] });
    // October alone: ₹7,000 counted, 20 days, under the 30 a bonus needs.
    expect([without.bonus!.daysWorked, show(without.bonus!.bonus)]).toEqual(['20', '0.00']);

    const finalMonthPaid = { bonusWage: rs(20000), daysWorked: '14' };
    const counted = settle({ base: paidOutside, bonusMonths: [october], finalMonthPaid });
    // ₹7,000 for each of the two months at 12 % is ₹1,680; 34 days.
    expect(counted.bonus!.daysWorked).toBe('34');
    expect(show(counted.bonus!.bonus)).toBe('1680.00');
    expect(counted.items.find((i) => i.code === 'bonus')?.amount).toBe(rs(1680));
    // Nothing else of the settlement moves but what the bonus adds.
    expect(counted.totals.gross - without.totals.gross).toBe(rs(1680));

    // Days beyond the month, or a negative wage, block: never a figure worked from them.
    for (const bad of [
      { ...finalMonthPaid, daysWorked: '31' },
      { ...finalMonthPaid, bonusWage: -1n },
    ]) {
      const refused = settle({ base: paidOutside, bonusMonths: [october], finalMonthPaid: bad });
      expect(refused.status).toBe('blocked');
      expect(refused.issues.map((i) => i.code)).toContain('INVALID_INPUT');
    }
  });

  it('is deterministic and every settlement line explains itself', () => {
    const input = {
      leave: [
        { code: 'EL', label: 'Earned leave', balanceDays: '12', encashable: true, capDays: '10' },
      ],
    };
    const a = settle(input);
    expect(settle(input)).toEqual(a);
    // Capped at 10 days: 30,000 × 10 / 30 = 10,000.
    expect(a.items[0]).toMatchObject({ amount: rs(10000) });
    const line = a.lines.find((l) => l.code.startsWith('oneoff.src.settlement.'));
    expect(line?.explain.map((b) => b.title)).toEqual(
      expect.arrayContaining([
        'settlement.explain.leave',
        'settlement.explain.rates',
        'policy:settlement_policy.encashment',
        'components:separation_tax.leave_encashment_exemption',
      ]),
    );
  });
});

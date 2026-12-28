/**
 * Services ended for abandonment, on the frozen INVENTED book and the invented person of the golden
 * cases (₹50,000 a month: basic 30,000 + special allowance 20,000). Last attended 10 Nov 2026 (10 of
 * 30 days), 30 days of notice not served, 12 days of earned leave. The person was paid either way
 * while the case was open: left out of November's run, or paid for the days worked with every
 * absent day as loss of pay. The settlement comes to the same total on both.
 */
import { describe, expect, it } from 'vitest';
import {
  computeEmployee,
  computeSettlement,
  salaryTaxCalculator,
  type EmployeeInput,
  type SettlementInput,
  type SettlementPolicy,
  type SettlementResult,
} from '../index';
import { employee, fixedSalary, rs, show } from './fixtures/employees';
import { SETTLEMENT_POLICY, settlementBook } from './fixtures/frozen-settlement';

const book = settlementBook();

function month(lopDays = '0'): EmployeeInput {
  const e = employee('2026-11', {
    employeeId: 'INV-201',
    scope: { country: 'IN', state: 'XB', entity: 'INVCO' },
    employment: { joiningDate: '2023-04-01' },
    salary: [fixedSalary({ basic: 30000, special: 20000 }, '2023-04-01')],
  });
  return {
    ...e,
    time: { ...e.time, lopDays },
    statutory: { ...e.statutory, minimumWage: null },
    tax: { ...e.tax, ytdTaxableSalary: rs(350000), ytdTds: 0n },
  };
}

const input = (policy: SettlementPolicy, over: Partial<SettlementInput> = {}): SettlementInput => ({
  base: month(),
  reason: 'abandonment',
  lastWorkingDay: '2026-11-10',
  isFixedTerm: false,
  notice: { requiredDays: 30, servedDays: 0 },
  leave: [
    { code: 'EL', label: 'Earned leave', balanceDays: '12', encashable: true, capDays: null },
  ],
  bonusMonths: null,
  heldSalary: [],
  recoveries: [],
  policy,
  ...over,
});

const policy = (over: Partial<SettlementPolicy> = {}): SettlementPolicy => ({
  ...SETTLEMENT_POLICY,
  ...over,
});

/** Left out of November's run: the settlement pays the days worked. */
const leftOut = (p: SettlementPolicy) => computeSettlement(book, input(p));

/** Paid the days worked: absent 11–30 Nov, 17 working days recorded as loss of pay. */
function paidDaysWorked(p: SettlementPolicy): { paid: bigint; result: SettlementResult } {
  const run = computeEmployee(book, month('17'), { taxCalculator: salaryTaxCalculator });
  const paid = run.totals.net;
  const result = computeSettlement(
    book,
    input(p, {
      // A one-off input: the 10 days employed, all taken off, so no salary is paid again.
      base: month('10'),
      paidByRuns: { net: paid, asEnded: month('0') },
    }),
  );
  return { paid, result };
}

describe('settlement on abandonment', () => {
  it('recovers the unserved notice as for a resignation when the policy says nothing else', () => {
    // Salary for 10 of 30 days: basic 10,000 + special 6,667 = 16,667; leave 30,000 × 12 / 30 =
    // 12,000. The leave is over 40 % of the 28,667 paid, so the wage code adds the excess back:
    // wages 17,200. PF 1,720 and ESI 173 on them. Notice 50,000 × 30 / 30 = 50,000.
    // Net = 28,667 − 1,893 − 50,000 = −23,226.
    const r = leftOut(policy());
    expect(r.status).toBe('ok');
    expect(r.notice).toMatchObject({ shortfallDays: 30, treatment: 'recover', amount: 5000000n });
    expect(r.totals.gross).toBe(2866700n);
    expect(r.totals.net).toBe(-2322600n);
  });

  it('follows the absence policy when it says to recover or to waive', () => {
    const waived = leftOut(policy({ recoverNoticeOnAbandonment: false }));
    expect(waived.notice.treatment).toBe('none');
    expect(waived.totals.net).toBe(2677400n);
    const recovered = leftOut(
      policy({ recoverNoticeShortfall: false, recoverNoticeOnAbandonment: true }),
    );
    expect(recovered.totals.net).toBe(-2322600n);
    const neither = leftOut(policy({ recoverNoticeShortfall: false }));
    expect(neither.totals.net).toBe(2677400n);
  });

  it('pays no notice to the person: abandonment is not the employer ending with notice owed', () => {
    const r = leftOut(policy({ payNoticeShortfall: true, recoverNoticeOnAbandonment: false }));
    expect(r.notice.treatment).toBe('none');
    expect(r.items.some((i) => i.code.startsWith('notice_pay'))).toBe(false);
  });

  it('pays gratuity on abandonment unless the company’s answer is to forfeit it', () => {
    const flagged = (r: SettlementResult) => r.issues.some((i) => i.code === 'GRATUITY_FORFEITED');
    const kept = leftOut(policy());
    expect(kept.gratuity).not.toBeNull();
    expect(flagged(kept)).toBe(false);
    const forfeited = leftOut(policy({ forfeitGratuityOnAbandonment: true }));
    expect(forfeited.gratuity).toBeNull();
    expect(flagged(forfeited)).toBe(true);
    // The answer is about abandonment only.
    const resigned = computeSettlement(
      book,
      input(policy({ forfeitGratuityOnAbandonment: true }), { reason: 'resignation' }),
    );
    expect(resigned.gratuity).not.toBeNull();
    expect(flagged(resigned)).toBe(false);
  });

  it.each([
    ['notice recovered', policy()],
    ['notice waived', policy({ recoverNoticeOnAbandonment: false })],
  ])('comes to the same total whichever way the month was paid (%s)', (_name, p) => {
    const whole = leftOut(p);
    const { paid, result } = paidDaysWorked(p);
    expect(result.status).toBe('ok');
    expect(paid).toBeGreaterThan(0n);
    expect(paid + result.totals.net).toBe(whole.totals.net);
    // The three days off after the last day attended, paid by the run, are what comes back.
    const back = result.items.find((i) => i.code === 'paid_after_leaving');
    expect(back?.kind).toBe('recovery');
    expect(show(back!.amount)).not.toBe('0.00');
    expect(
      result.items.filter((i) => i.group !== 'balance').map((i) => [i.code, i.amount]),
    ).toEqual(whole.items.map((i) => [i.code, i.amount]));
  });

  it('keeps a claim and a recovery still waiting: they are not netted away', () => {
    // Waiting for the person when the month was already paid: a claim of ₹3,000 and a loan
    // instalment of ₹1,000. Both travel in the one-off input.
    const waiting = (base: EmployeeInput): EmployeeInput => ({
      ...base,
      oneOffEarnings: [
        {
          code: 'claim',
          labelKey: 'x.claim',
          amount: rs(3000),
          category: 'other_excluded',
          taxable: false,
        },
      ],
      deductions: [
        {
          code: 'loan',
          labelKey: 'x.loan',
          amount: rs(1000),
          type: 'loan',
          section: 'recovery',
        },
      ],
    });
    const run = computeEmployee(book, month('17'), { taxCalculator: salaryTaxCalculator });
    const whole = computeSettlement(book, input(policy(), { base: waiting(month()) }));
    const result = computeSettlement(
      book,
      input(policy(), {
        base: waiting(month('10')),
        paidByRuns: { net: run.totals.net, asEnded: month('0') },
      }),
    );
    expect(result.status).toBe('ok');
    expect(run.totals.net + result.totals.net).toBe(whole.totals.net);
    // The one-off run pays the claim itself; and the whole comes to ₹1,802 more than without the
    // two: 3,000 claimed, less 1,000 of loan, less 198 more of PF and ESI on the added-back wages.
    expect(result.lines.find((l) => l.code === 'oneoff.claim')?.amount).toBe(300000n);
    expect(whole.totals.net - leftOut(policy()).totals.net).toBe(180200n);
  });

  it('leaves every other reason as it was: no balancing line without pay already given', () => {
    const r = computeSettlement(book, input(policy(), { reason: 'resignation' }));
    expect(r.items.some((i) => i.group === 'balance')).toBe(false);
    expect(r.totals.net).toBe(-2322600n);
  });
});

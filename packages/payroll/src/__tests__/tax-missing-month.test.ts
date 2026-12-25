/**
 * A month the person was left out of after go-live (INVENTED person, frozen INVENTED rule book,
 * old regime, state XB). Paid April and May; left out of June's locked run; paid in July. Basic
 * ₹50,000 and HRA ₹20,000 a month; rent ₹12,000 a month in "zcity" (35 % of basic, rent less 8 %
 * of basic) declared for the whole year.
 *
 * A month nothing is known about (no record at all) still blocks when rent is declared for it.
 * A month known to have paid nothing (a nil record, which the payroll-run service builds when the
 * pay group's run for it is locked) carries no HRA, so its rent must stay out of the HRA test.
 */
import { describe, expect, it } from 'vitest';
import {
  computeEmployee,
  salaryTaxCalculator,
  type EmployeeInput,
  type EmployeeResult,
  type TaxMonthRecord,
} from '../index';
import { POLICY, employee, fixedSalary, rs, show } from './fixtures/employees';
import { frozenBook } from './fixtures/frozen-book';

const book = frozenBook();

const paid = (ym: string): TaxMonthRecord => ({
  periodFrom: `${ym}-01`,
  taxableSalary: rs(70000),
  hraReceived: rs(20000),
  basicSalary: rs(50000),
  professionalTax: 0n,
  tds: 0n,
  regime: 'old',
});
const nil = (ym: string): TaxMonthRecord => ({
  ...paid(ym),
  taxableSalary: 0n,
  hraReceived: 0n,
  basicSalary: 0n,
  nilPay: true,
});

function july(
  months: TaxMonthRecord[],
  extra: { ym?: string; monthsWithoutPayGroup?: string[] } = {},
): EmployeeResult {
  const base = employee(extra.ym ?? '2026-07', {
    scope: { country: 'IN', state: 'XB', entity: 'INVCO' },
    salary: [fixedSalary({ basic: 50000, hra: 20000 })],
  });
  const input: EmployeeInput = {
    ...base,
    statutory: { ...base.statutory, minimumWage: null },
    tax: {
      regime: 'old',
      ageBand: 'below_60',
      resident: true,
      ytdTaxableSalary: months.reduce((s, m) => s + m.taxableSalary, 0n),
      ytdTds: 0n,
      details: {
        taxYear: '2026-27',
        months,
        regimeSoFar: 'old',
        rent: [{ from: '2026-04-01', to: '2027-03-31', monthlyRent: rs(12000), city: 'zcity' }],
        ...(extra.monthsWithoutPayGroup
          ? { monthsWithoutPayGroup: extra.monthsWithoutPayGroup }
          : {}),
      },
    },
    policy: POLICY,
  };
  return computeEmployee(book, input, { taxCalculator: salaryTaxCalculator });
}

const hraLines = (r: EmployeeResult) =>
  (r.taxSheet?.regimes.find((x) => x.regime === 'old')?.lines ?? [])
    .filter((l) => l.key.startsWith('exempt.hra.'))
    .map((l) => [l.labelParams?.from, l.labelParams?.to, show(l.amount)]);

describe('a month left out of a locked run, after go-live', () => {
  it('with June not on record at all, July blocks (nothing is known about June)', () => {
    const r = july([paid('2026-04'), paid('2026-05')]);
    expect(r.status).toBe('blocked');
    expect(r.issues).toContainEqual({
      code: 'TAX_HISTORY_INCOMPLETE',
      severity: 'blocking',
      params: { months: '1', rentMonths: '1' },
    });
  });

  it('with June on record as a month of nil pay, July runs and June’s rent stays out', () => {
    // April–May: HRA 40,000, basic 1,00,000, rent 24,000 − 8,000 = 16,000 (binds) → 16,000.
    // July–March (9 months): HRA 1,80,000, basic 4,50,000, rent 1,08,000 − 36,000 = 72,000 (binds;
    // 35 % = 1,57,500) → 72,000. Total 88,000.
    // Before the fix June joined one stretch April–March with no HRA: rent 1,44,000 − 44,000 =
    // 1,00,000 → 1,00,000, i.e. ₹12,000 of exemption for a month in which no HRA was received.
    const r = july([paid('2026-04'), paid('2026-05'), nil('2026-06')]);
    expect(r.status).toBe('ok');
    expect(r.issues.map((i) => i.code)).not.toContain('TAX_HISTORY_INCOMPLETE');
    expect(hraLines(r)).toEqual([
      ['2026-04', '2026-05', '16000.00'],
      ['2026-07', '2027-03', '72000.00'],
    ]);
    // Visible: on the tax sheet and as an issue the run's checks name.
    expect(r.taxSheet?.nilPayMonths).toEqual(['2026-06']);
    expect(r.issues).toContainEqual({
      code: 'TAX_NIL_PAY_MONTH',
      severity: 'warning',
      params: { months: '2026-06' },
    });
  });

  it('a month in no pay group blocks with its own code, naming the month', () => {
    const r = july([paid('2026-04'), paid('2026-05')], { monthsWithoutPayGroup: ['2026-06'] });
    expect(r.status).toBe('blocked');
    expect(r.issues).toContainEqual({
      code: 'TAX_NO_PAY_GROUP',
      severity: 'blocking',
      params: { months: '2026-06' },
    });
    expect(r.issues.map((i) => i.code)).not.toContain('TAX_HISTORY_INCOMPLETE');
  });

  it('left out of the first run after go-live, with opening months before it', () => {
    // April–January from the opening figures, February left out, March now: February counts as a
    // month of no pay; its rent stays out; nothing blocks.
    const opening = [
      '2026-04',
      '2026-05',
      '2026-06',
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
      '2027-01',
    ].map(paid);
    const r = july([...opening, nil('2027-02')], { ym: '2027-03' });
    expect(r.status).toBe('ok');
    expect(r.taxSheet?.nilPayMonths).toEqual(['2027-02']);
    // April–January (10 months): HRA 2,00,000, basic 5,00,000, rent 1,20,000 − 40,000 = 80,000;
    // March: rent 12,000 − 4,000 = 8,000. February is not in either stretch.
    expect(hraLines(r)).toEqual([
      ['2026-04', '2027-01', '80000.00'],
      ['2027-03', '2027-03', '8000.00'],
    ]);
  });

  it('a recorded month with HRA but a later month without HRA: only months with HRA carry rent', () => {
    // The engine half reaches beyond nil months: a month on record with no HRA received (full loss
    // of pay, a structure without HRA) carries no rent either.
    const noHra: TaxMonthRecord = { ...paid('2026-06'), hraReceived: 0n };
    const r = july([paid('2026-04'), paid('2026-05'), noHra]);
    expect(r.status).toBe('ok');
    expect(hraLines(r)).toEqual([
      ['2026-04', '2026-05', '16000.00'],
      ['2026-07', '2027-03', '72000.00'],
    ]);
    expect(r.taxSheet?.nilPayMonths).toBeUndefined();
  });
});

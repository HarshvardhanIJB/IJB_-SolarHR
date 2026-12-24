/**
 * INTEGRATION of the salary tax calculator with the real seeded statutory packs
 * (`statutoryBook()`, all UNVERIFIED). Invented employees only. Asserts invariants and the
 * structure of the tax sheet — never exact amounts, because the seeded values will be corrected.
 */
import { describe, expect, it } from 'vitest';
import { statutoryBook } from '@solarhr/rules/packs';
import {
  computeEmployee,
  computeRun,
  replayRun,
  salaryTaxCalculator,
  toJson,
  type EmployeeInput,
  type EmployeeResult,
  type TaxDetails,
  type TaxMonthRecord,
} from '../index';
import { POLICY, employee, fixedSalary, rs } from './fixtures/employees';
import { addYm, runYear } from './fixtures/tax-year';

const book = statutoryBook();
const calc = { taxCalculator: salaryTaxCalculator };

const details: TaxDetails = {
  rent: [{ from: '2025-04-01', to: '2027-03-31', monthlyRent: rs(35000), city: 'bengaluru' }],
  claims: {
    investments: { declared: rs(150000), verified: rs(90000) },
    health_self: { declared: rs(25000) },
    nps_employer: { declared: rs(60000) },
  },
  motorCar: {
    costBearer: 'employer',
    engineBand: 'up_to_1600cc',
    withDriver: false,
    from: '2025-04-01',
  },
  allowances: { children: 1, educationAllowance: rs(2400), hostelAllowance: 0n },
};

/** Invented employee in a seeded state, both regimes, either tax year. */
function invented(
  i: number,
  ym: string,
  state: string,
  regime: 'new' | 'old',
  basic: number,
  extra: Partial<TaxDetails> = {},
): EmployeeInput {
  const base = employee(ym, {
    employeeId: `INT-TAX-${i}`,
    scope: { country: 'IN', state, entity: 'INVCO' },
    salary: [fixedSalary({ basic, hra: basic / 2, special: basic / 5 })],
  });
  return {
    ...base,
    statutory: { ...base.statutory, minimumWage: null },
    tax: {
      regime,
      ageBand: 'below_60',
      resident: true,
      ytdTaxableSalary: 0n,
      ytdTds: 0n,
      details: { ...details, ...extra },
    },
    policy: { ...POLICY, tax: { oneOffMethod: 'tax_in_month', proofsRequiredFromMonth: 1 } },
  };
}

const STATES = ['MH', 'KA', 'GJ', 'TN', 'DL', 'RJ'];

/**
 * A June run with April and May on record (the rent is declared from April, so those months'
 * HRA and basic must be known): the invented structure paid in full, no TDS deducted.
 */
function withAprilMay(e: EmployeeInput, basic: number): EmployeeInput {
  const year = e.period.from.slice(0, 4);
  const months: TaxMonthRecord[] = ['04', '05'].map((mm) => ({
    periodFrom: `${year}-${mm}-01`,
    taxableSalary: rs(basic + basic / 2 + basic / 5),
    hraReceived: rs(basic / 2),
    basicSalary: rs(basic),
    professionalTax: 0n,
    tds: 0n,
    regime: e.tax.regime,
  }));
  return {
    ...e,
    tax: {
      ...e.tax,
      ytdTaxableSalary: months.reduce((s, m) => s + m.taxableSalary, 0n),
      details: { ...e.tax.details, months, regimeSoFar: e.tax.regime },
    },
  };
}

const plain: { e: EmployeeInput; basic: number }[] = [
  '2025-06',
  '2026-01',
  '2026-06',
  '2027-01',
].flatMap((ym, k) =>
  STATES.map((s, j) => {
    const basic = 20000 + 30000 * j + 10000 * k;
    return { e: invented(k * 10 + j, ym, s, j % 2 ? 'old' : 'new', basic), basic };
  }),
);
const employees: EmployeeInput[] = plain.map(({ e, basic }) =>
  e.period.from.slice(5, 7) === '06' ? withAprilMay(e, basic) : e,
);

describe('salary tax calculator with the seeded statutory packs', () => {
  const run = computeRun(book, { runId: 'INT-TAX', employees }, calc);

  it('computes every invented employee without a blocking issue', () => {
    const blocking = run.employees.flatMap((r) =>
      r.issues
        .filter((i) => i.severity === 'blocking')
        .map((i) => [r.employeeId, i.code, i.params]),
    );
    expect(blocking).toEqual([]);
    expect(run.employees.every((r) => r.taxCalculator === 'salary-tax/1')).toBe(true);
  });

  it('the same June employees without April and May on record block: rent with no HRA or pay known', () => {
    const june = plain.filter(({ e }) => e.period.from.slice(5, 7) === '06');
    expect(june).toHaveLength(12);
    for (const { e } of june) {
      const r = computeEmployee(book, e, calc);
      expect(r.status).toBe('blocked');
      expect(r.issues).toContainEqual({
        code: 'TAX_HISTORY_INCOMPLETE',
        severity: 'blocking',
        params: { months: '2', rentMonths: '2' },
      });
    }
  });

  it('produces a tax sheet for both regimes with label keys, references and rule versions', () => {
    for (const r of run.employees) {
      const s = r.taxSheet;
      if (!s) throw new Error(`no sheet for ${r.employeeId}`);
      const y2026 = r.period.payDate >= '2026-04-01';
      expect(s.law).toBe(y2026 ? 'it_act_2025' : 'it_act_1961');
      expect(s.taxYear).toBe(y2026 ? '2026-27' : '2025-26');
      expect(s.versionIds).toContain(
        y2026 ? 'income_tax.IN.2026-04-01' : 'income_tax.IN.2025-04-01',
      );
      expect(s.regimes.map((x) => x.regime)).toEqual(['new', 'old']);
      for (const x of s.regimes) {
        const keys = x.lines.map((l) => l.key);
        for (const k of [
          'salary.gross',
          'perquisite.motor_car',
          'salary.net',
          'deduction.standard',
          'deduction.total',
          'income.taxable',
          'tax.slab',
          'tax.rebate',
          'tax.cess',
          'tax.total',
          'tax.annual',
        ])
          expect(keys).toContain(k);
        // Unverified rent stops counting at the January proof cut-off.
        expect(keys.includes('exempt.hra.1')).toBe(!s.proofsOnly);
        expect(x.annualTax >= 0n).toBe(true);
        for (const l of x.lines) {
          expect(l.labelKey).toMatch(/^tax\.sheet\./);
          if (l.reference) expect(l.reference.law).toBe(s.law);
        }
      }
      // Sections come from the pack of the year paid.
      const hra = s.regimes[1]?.lines.find((l) => l.key === 'exempt.hra.1');
      if (hra)
        expect(hra.reference?.section).toBe(
          y2026 ? 'Schedule III Sl. No. 11 (s.11)' : '10(13A), Rule 2A',
        );
      // The new regime gives no HRA exemption under the seeded rules.
      if (hra) expect(s.regimes[0]?.lines.find((l) => l.key === 'exempt.hra.1')?.amount).toBe(0n);
      const { new: n, old: o, lower, difference } = s.comparison;
      expect(lower).toBe(n < o ? 'new' : o < n ? 'old' : 'equal');
      expect(difference).toBe(n > o ? n - o : o - n);
      expect(s.tds.amount >= 0n).toBe(true);
      expect(r.facts.tax?.section).toBe(y2026 ? '392' : '192');
    }
  });

  it('proofs count only from January: January periods report pending proofs', () => {
    for (const r of run.employees) {
      const jan = r.period.from.slice(5, 7) === '01';
      expect(r.taxSheet?.proofsOnly).toBe(jan);
      if (jan) expect(r.issues.map((i) => i.code)).toContain('TAX_PROOFS_PENDING');
    }
  });

  it('replays the run byte for byte from its pins', () => {
    const replay = replayRun(book, { runId: 'INT-TAX', employees }, run, calc);
    expect(replay.identical).toBe(true);
    const again = computeRun(statutoryBook(), { runId: 'INT-TAX', employees }, calc);
    expect(toJson(again)).toBe(toJson(run));
  });

  it('a whole year in a state without professional tax: TDS adds up to the year’s tax', () => {
    for (const [regime, start] of [
      ['new', '2026-04'],
      ['old', '2025-04'],
    ] as const) {
      const months = Array.from({ length: 12 }, (_, k) => addYm(start, k));
      const y = runYear(book, months, (ym, ytd) => {
        const e = invented(99, ym, 'DL', regime, 150000, {
          months: ytd.records,
          ...(ytd.records.length ? { regimeSoFar: regime } : {}),
        });
        return {
          ...e,
          tax: { ...e.tax, ytdTaxableSalary: ytd.salary, ytdTds: ytd.tds },
          oneOffEarnings:
            ym === addYm(start, 7)
              ? [{ code: 'bonus', amount: rs(200000), category: 'statutory_bonus', taxable: true }]
              : [],
        };
      });
      const last = y.results.at(-1) as EmployeeResult;
      const applied = last.taxSheet?.regimes.find((x) => x.regime === regime);
      expect(y.results.every((r) => r.status === 'ok')).toBe(true);
      expect(y.deducted).toBe(applied?.annualTax);
      expect(y.deducted > 0n).toBe(true);
    }
  });

  it('the baseline calculator still runs on the extended packs without a tax-year end input', () => {
    const e = invented(1, '2026-10', 'MH', 'new', 80000);
    const r = computeEmployee(book, e);
    expect(r.taxCalculator).toBe('projection/1');
    expect(r.facts.tax?.periodsRemainingAfterThis).toBe('5');
    expect(r.taxSheet).toBeUndefined();
  });
});

/**
 * Invariants of the salary tax calculator over generated INVENTED employees on the frozen,
 * invented rule book, each run through a whole tax year (2026-27) with month records fed back:
 * the year's tax is never negative, TDS is never negative, the TDS deducted over the year adds
 * up exactly to the year's tax (the last period takes the remainder, so the per-period rupee
 * rounding cannot leave a difference), the regime comparison agrees with computing each regime on
 * its own, and identical inputs give byte-identical results.
 */
import { describe, expect, it } from 'vitest';
import {
  computeEmployee,
  fromJson,
  salaryTaxCalculator,
  toJson,
  type EmployeeInput,
  type EmployeeResult,
  type TaxDetails,
} from '../index';
import { POLICY, employee, fixedSalary, month, rs } from './fixtures/employees';
import { frozenBook } from './fixtures/frozen-book';
import { prng } from './fixtures/generate';
import { addYm, runYear, type YearRun } from './fixtures/tax-year';

const book = frozenBook();
const HEADS = ['investments', 'nps_additional', 'nps_employer', 'health_self', 'health_parents'];

interface Person {
  readonly id: string;
  readonly months: string[];
  readonly make: Parameters<typeof runYear>[2];
}

function person(i: number): Person {
  const rand = prng(7000 + i);
  const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const pick = <T>(l: readonly T[]): T => l[Math.floor(rand() * l.length)] as T;
  const joinIdx = rand() < 0.75 ? 0 : int(1, 9);
  const first = addYm('2026-04', joinIdx);
  const joining = joinIdx === 0 ? '2024-01-01' : `${first}-${String(int(1, 28)).padStart(2, '0')}`;
  const months = Array.from({ length: 12 - joinIdx }, (_, k) => addYm(first, k));
  const basic = int(40, 600) * 500;
  const hra = rand() < 0.7 ? Math.floor((basic * int(10, 50)) / 100) : undefined;
  const special = rand() < 0.5 ? int(0, 80) * 250 : undefined;
  const regime = pick(['new', 'old'] as const);
  const ageBand = pick(['below_60', 'below_60', '60_to_79', '80_plus'] as const);
  const bonusMonth = rand() < 0.4 ? pick(months) : undefined;
  const bonus = int(1, 40) * 10000;
  const method = pick(['tax_in_month', 'spread'] as const);
  const proofs = rand() < 0.5 ? pick([12, 1, 2]) : undefined;
  const claims: NonNullable<TaxDetails['claims']> = {};
  for (const h of HEADS)
    if (rand() < 0.5) {
      const declared = BigInt(int(1, 200)) * 1000n * 100n;
      claims[h] = { declared, verified: (declared * BigInt(int(0, 100))) / 100n };
    }
  const rent =
    hra !== undefined && rand() < 0.7
      ? [
          {
            from: '2026-04-01',
            to: '2027-03-31',
            monthlyRent: BigInt(int(5, 60)) * 100000n,
            city: pick(['xcity', 'zcity', 'ycity']),
            verified: rand() < 0.6,
          },
        ]
      : undefined;
  const previous =
    joinIdx > 0 && rand() < 0.6
      ? [
          {
            grossSalary: BigInt(int(1, 80)) * 1000000n,
            exemptions: BigInt(int(0, 5)) * 1000000n,
            professionalTax: BigInt(int(0, 25)) * 10000n,
            tds: BigInt(int(0, 40)) * 100000n,
          },
        ]
      : undefined;
  const other = rand() < 0.3 ? BigInt(int(1, 100)) * 100000n : undefined;
  return {
    id: `TAXGEN-${i}`,
    months,
    make: (ym, ytd) => {
      const base = employee(ym, {
        employeeId: `TAXGEN-${i}`,
        scope: { country: 'IN', state: 'XB', entity: 'INVCO' },
        employment: { joiningDate: joining },
        salary: [
          fixedSalary({
            basic,
            ...(hra !== undefined ? { hra } : {}),
            ...(special !== undefined ? { special } : {}),
          }),
        ],
      });
      const details: TaxDetails = {
        taxYear: '2026-27',
        months: ytd.records,
        ...(ytd.records.length > 0 ? { regimeSoFar: regime } : {}),
        claims,
        ...(rent ? { rent } : {}),
        ...(previous ? { previousEmployers: previous } : {}),
        ...(other !== undefined ? { otherIncome: other } : {}),
      };
      return {
        ...base,
        statutory: { ...base.statutory, minimumWage: null },
        oneOffEarnings:
          ym === bonusMonth
            ? [{ code: 'bonus', amount: rs(bonus), category: 'statutory_bonus', taxable: true }]
            : [],
        tax: {
          regime,
          ageBand,
          resident: true,
          ytdTaxableSalary: ytd.salary,
          ytdTds: ytd.tds,
          details,
        },
        policy: {
          ...POLICY,
          tax: {
            oneOffMethod: method,
            ...(proofs !== undefined ? { proofsRequiredFromMonth: proofs } : {}),
          },
        },
      };
    },
  };
}

const people = Array.from({ length: 24 }, (_, i) => person(i));
const years: YearRun[] = people.map((p) => runYear(book, p.months, p.make));
const all: EmployeeResult[] = years.flatMap((y) => y.results);

describe('salary tax invariants over generated employees (whole year 2026-27)', () => {
  it('every period computes without a blocking issue and has a tax sheet', () => {
    for (const r of all) {
      expect(r.issues.filter((i) => i.severity === 'blocking')).toEqual([]);
      expect(r.taxSheet?.format).toBe('solarhr.taxsheet/1');
    }
    expect(years.every((y, i) => y.results.length === people[i]?.months.length)).toBe(true);
  });

  it('the year’s tax and every period’s TDS are never negative', () => {
    for (const r of all) {
      for (const x of r.taxSheet?.regimes ?? []) {
        expect(x.annualTax >= 0n).toBe(true);
        expect(x.annualTaxWithoutOneOffs >= 0n).toBe(true);
      }
      expect((r.taxSheet?.tds.amount ?? -1n) >= 0n).toBe(true);
      for (const l of r.lines) expect(l.amount >= 0n).toBe(true);
    }
  });

  it('TDS deducted over the year equals the year’s tax exactly', () => {
    for (const y of years) {
      const last = y.results.at(-1)?.taxSheet;
      const applied = last?.regimes.find((x) => x.regime === last.regime.applied);
      const previous = (y.inputs.at(-1)?.tax.details?.previousEmployers ?? []).reduce(
        (s, p) => s + p.tds,
        0n,
      );
      const expected = (applied?.annualTax ?? 0n) - previous;
      // A previous employer that over-deducted leaves nothing due here (never a refund).
      expect(y.deducted).toBe(expected > 0n ? expected : 0n);
    }
  });

  it('the regime comparison is consistent with each regime computed on its own', () => {
    for (const [i, y] of years.entries()) {
      const k = i % y.results.length;
      const r = y.results[k] as EmployeeResult;
      const s = r.taxSheet;
      if (!s) throw new Error('no sheet');
      const { new: n, old: o, lower, difference } = s.comparison;
      expect(lower).toBe(n < o ? 'new' : o < n ? 'old' : 'equal');
      expect(difference).toBe(n > o ? n - o : o - n);
      expect(s.regimes.map((x) => x.annualTax)).toEqual([n, o]);
      // Asking for the other regime (as a fresh choice) gives the other regime's figure.
      const input = y.inputs[k] as EmployeeInput;
      const other = s.regime.applied === 'new' ? 'old' : 'new';
      const details = { ...input.tax.details };
      delete details.regimeSoFar;
      const flipped = computeEmployee(
        book,
        { ...input, tax: { ...input.tax, regime: other, details } },
        { taxCalculator: salaryTaxCalculator },
      ).taxSheet;
      expect(flipped?.regime.applied).toBe(other);
      expect(flipped?.comparison).toEqual(s.comparison);
    }
  });

  // ~270 periods recomputed with a fresh book (~2 s alone). CPU-bound and deterministic, so an
  // explicit budget keeps it from failing under parallel load instead of dropping cases; the
  // JSON round trip (the slow part: whole explain trees) is checked on every fourth period.
  const DETERMINISM_TIMEOUT_MS = 30_000;
  it(
    'identical inputs give byte-identical results; results round-trip through JSON',
    () => {
      const fresh = frozenBook();
      let n = 0;
      for (const y of years)
        for (const [k, input] of y.inputs.entries()) {
          const again = computeEmployee(fresh, input, { taxCalculator: salaryTaxCalculator });
          const json = toJson(again);
          expect(json).toBe(toJson(y.results[k]));
          if (n++ % 4 === 0) expect(fromJson<EmployeeResult>(json)).toEqual(again);
        }
    },
    DETERMINISM_TIMEOUT_MS,
  );

  it('the generator reaches the interesting paths', () => {
    const issueCodes = all.flatMap((r) => r.issues.map((i) => i.code));
    expect(issueCodes).toContain('TAX_PROOFS_PENDING');
    expect(all.some((r) => r.taxSheet?.proofsOnly)).toBe(true);
    expect(all.some((r) => r.taxSheet?.tds.lines.some((l) => l.key === 'tds.one_off'))).toBe(true);
    expect(all.some((r) => r.taxSheet?.comparison.lower === 'old')).toBe(true);
    expect(all.some((r) => r.taxSheet?.comparison.lower === 'new')).toBe(true);
    expect(
      all.some((r) => r.taxSheet?.regimes[1]?.lines.some((l) => l.key.startsWith('exempt.hra'))),
    ).toBe(true);
    expect(month('2026-04').payDate).toBe('2026-04-30');
  });
});

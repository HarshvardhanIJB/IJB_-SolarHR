/**
 * Runs an INVENTED employee through every pay period of a tax year with the salary tax
 * calculator, feeding each period's stored month record and TDS back in as the next period's
 * year-to-date figures — what a payroll-run service will do.
 */
import type { RuleBook } from '@solarhr/rules';
import {
  computeEmployee,
  salaryTaxCalculator,
  type EmployeeInput,
  type EmployeeResult,
  type TaxMonthRecord,
} from '../../index';
import { month } from './employees';

export function addYm(ym: string, k: number): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const t = y * 12 + m - 1 + k;
  return `${(t - (t % 12)) / 12}-${String((t % 12) + 1).padStart(2, '0')}`;
}

export interface YearRun {
  readonly results: EmployeeResult[];
  readonly inputs: EmployeeInput[];
  /** TDS actually deducted (payslip lines), summed. */
  readonly deducted: bigint;
}

/**
 * @param make builds the period's input from the month and the year-to-date figures
 */
export function runYear(
  book: RuleBook,
  months: readonly string[],
  make: (
    ym: string,
    ytd: { salary: bigint; tds: bigint; records: TaxMonthRecord[] },
  ) => EmployeeInput,
): YearRun {
  const results: EmployeeResult[] = [];
  const inputs: EmployeeInput[] = [];
  const records: TaxMonthRecord[] = [];
  let salary = 0n;
  let tds = 0n;
  for (const ym of months) {
    const input = make(ym, { salary, tds, records: [...records] });
    const r = computeEmployee(
      book,
      { ...input, period: input.period ?? month(ym) },
      {
        taxCalculator: salaryTaxCalculator,
      },
    );
    inputs.push(input);
    results.push(r);
    const paid = r.lines.find((l) => l.code === 'tds')?.amount ?? 0n;
    const rec = r.taxSheet?.monthRecord;
    if (!rec) break;
    records.push({ ...rec, tds: paid });
    salary += rec.taxableSalary;
    tds += paid;
  }
  return { results, inputs, deducted: tds };
}

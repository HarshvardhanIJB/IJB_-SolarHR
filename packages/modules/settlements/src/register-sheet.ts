import type ExcelJS from 'exceljs';
import { ValidationError } from '@solarhr/core';
import type { BonusRunView } from './bonus';
import { exactRupees } from './pure';

/*
 * The bonus register sheet (STAT-05). Money cells are numbers, so the columns can be summed, with
 * a two-decimal rupee format; each number is built from the exact rupee text of integer paise, so
 * no arithmetic happens in floating point and every value round-trips to the same paise. A double
 * round-trips any decimal of up to 15 significant digits, so amounts up to 10^15 − 1 paise
 * (₹9,99,99,99,99,999.99) are written; a larger one is refused rather than written approximately.
 */

const OUTCOME: Record<string, string> = {
  eligible: 'Eligible',
  ex_gratia: 'Ex-gratia only (above the eligibility wage)',
  excluded: 'Not eligible',
};
const REASON: Record<string, string> = {
  below_days: 'Fewer days worked than the minimum',
  above_wage: 'Above the eligibility wage every month',
  no_wages: 'No bonus wages in the year',
  settled: 'Paid in the final settlement',
};
export const RUPEE_FORMAT = '#,##0.00';
/** 15 significant digits: the largest paise a double writes back exactly as rupees. */
export const MAX_REGISTER_PAISE = 999_999_999_999_999n;

/** Rupees as a number from paise text: exact (refused beyond 15 significant digits). */
export function registerAmount(paise: string | null): number {
  const p = BigInt(paise ?? '0');
  if (p > MAX_REGISTER_PAISE || -p > MAX_REGISTER_PAISE)
    throw new ValidationError('errors.settlements.amountTooLarge');
  return Number(exactRupees(p));
}

export type RegisterRun = Pick<
  BonusRunView,
  'entityName' | 'yearFrom' | 'yearTo' | 'ratePercent' | 'register'
>;

/** Fills a workbook with the register of a revealed bonus run. */
export function fillRegister(book: ExcelJS.Workbook, run: RegisterRun): ExcelJS.Worksheet {
  const sheet = book.addWorksheet('Bonus register');
  sheet.addRow([
    `Bonus register ${run.entityName}, ${run.yearFrom} to ${run.yearTo}, rate ${run.ratePercent}%`,
  ]);
  sheet.addRow([
    'Employee',
    'Outcome',
    'Reason',
    'Months',
    'Days worked',
    'Bonus wages (₹)',
    'Rate (%)',
    'Statutory bonus (₹)',
    'Ex-gratia wages (₹)',
    'Ex-gratia (₹)',
    'Paid',
    'Paid at exit (₹)',
    'Rate at exit (%)',
    'Shortfall at declared rate (₹)',
    'Paid by run',
  ]);
  for (const r of run.register) {
    const row = sheet.addRow([
      r.name,
      OUTCOME[r.outcome] ?? r.outcome,
      r.exclusion ? (REASON[r.exclusion] ?? r.exclusion) : '',
      r.months,
      Number(r.daysWorked),
      registerAmount(r.bonusWages),
      Number(r.rateApplied),
      registerAmount(r.bonus),
      registerAmount(r.exGratiaWages),
      registerAmount(r.exGratia),
      r.paid ? 'Yes' : 'No',
      r.atExit ? registerAmount(r.atExit.bonus) : null,
      r.atExit ? Number(r.atExit.ratePercent) : null,
      r.atExit ? registerAmount(r.atExit.shortfall) : null,
      // WP-39: which payroll run paid the row (kind and pay month, and its name when it has one).
      r.paidIn
        ? `${r.paidIn.kind === 'regular' ? 'Regular' : r.paidIn.kind === 'supplementary' ? 'Supplementary' : 'Off-cycle'} ${r.paidIn.month.slice(0, 7)}${r.paidIn.label ? ` (${r.paidIn.label})` : ''}`
        : null,
    ]);
    for (const c of r.atExit ? [6, 8, 9, 10, 12, 14] : [6, 8, 9, 10]) {
      row.getCell(c).numFmt = RUPEE_FORMAT;
      row.getCell(c).alignment = { horizontal: 'right' };
    }
  }
  return sheet;
}

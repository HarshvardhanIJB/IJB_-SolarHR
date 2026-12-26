import type { ScopedSession } from '@solarhr/core';
import { exportToBuffer, type CellValue } from '@solarhr/core/excel';
import { openingPaySpec } from './spec';

/*
 * A filled-in copy of the template, written the way the kit writes its own exports: what the demo
 * story and the tests bring in.
 */

/** One row of the template by column key. Amounts are paise; the sheet shows rupees. */
export type TemplateRow = Record<string, CellValue>;

export interface MonthOfPay {
  employeeCode: string;
  /** `YYYY-MM`. */
  month: string;
  /** Paise. */
  taxable: bigint;
  taxDeducted: bigint;
  professionalTax?: bigint;
  basic?: bigint;
  hra?: bigint;
  gross?: bigint;
  regime?: 'new' | 'old';
  /** Takes the month out of the approved figures (give zero amounts with it). */
  removeReason?: string;
}

export function templateRow(m: MonthOfPay): TemplateRow {
  const basic = m.basic ?? m.taxable / 2n;
  const gross = m.gross ?? m.taxable;
  return {
    month: `${m.month}-01`,
    employeeCode: m.employeeCode,
    presentDays: 30,
    basic,
    hra: m.hra ?? 0n,
    gross,
    professionalTax: m.professionalTax ?? 0n,
    incomeTax: m.taxDeducted,
    taxablePay: m.taxable,
    regime: m.regime ?? 'new',
    ...(m.removeReason ? { removeReason: m.removeReason } : {}),
  };
}

export async function openingWorkbook(
  s: ScopedSession,
  rows: readonly TemplateRow[],
  now = new Date(),
): Promise<Uint8Array> {
  const { bytes } = await exportToBuffer(
    { ...openingPaySpec, exportRows: async () => [...rows] },
    { s, now },
    { reveal: true },
  );
  return bytes;
}

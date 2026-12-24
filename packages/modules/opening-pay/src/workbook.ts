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
}

export function templateRow(m: MonthOfPay): TemplateRow {
  const basic = m.basic ?? m.taxable / 2n;
  return {
    employeeCode: m.employeeCode,
    month: `${m.month}-01`,
    regime: m.regime ?? 'new',
    taxablePay: m.taxable,
    taxDeducted: m.taxDeducted,
    professionalTax: m.professionalTax ?? 0n,
    basic,
    hra: m.hra ?? 0n,
    gross: m.gross ?? m.taxable,
    bonusWage: basic,
    paidDays: 30,
    esiCovered: false,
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

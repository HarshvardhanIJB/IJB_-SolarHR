import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { exactRupees } from './pure';
import { MAX_REGISTER_PAISE, RUPEE_FORMAT, fillRegister, registerAmount } from './register-sheet';

/*
 * Review N7: the register's money columns are numbers Excel can sum, with a rupee format, and each
 * value is exact (built from the integer paise as text; refused beyond 15 significant digits).
 * Invented figures only.
 */
const row = (paise: string) => ({
  personId: 'p1',
  name: 'Invented Person',
  outcome: 'eligible' as const,
  exclusion: null,
  months: 12,
  daysWorked: '240',
  bonusWages: paise,
  rateApplied: '8.33',
  bonus: '1166000',
  exGratiaWages: '0',
  exGratia: '-5',
  paid: false,
});

describe('bonus register sheet', () => {
  it('writes money as exact, summable numbers with a rupee format', async () => {
    const book = new ExcelJS.Workbook();
    fillRegister(book, {
      entityName: 'Invented Entity',
      yearFrom: '2026-04-01',
      yearTo: '2027-03-31',
      ratePercent: '8.33',
      register: [row('8400012'), row(String(MAX_REGISTER_PAISE))],
    });
    // Through a real file and back, as a reader would open it.
    const again = new ExcelJS.Workbook();
    await again.xlsx.load(await book.xlsx.writeBuffer());
    const sheet = again.getWorksheet('Bonus register')!;
    const first = sheet.getRow(3);
    for (const c of [6, 8, 9, 10]) {
      expect(first.getCell(c).type).toBe(ExcelJS.ValueType.Number);
      expect(first.getCell(c).numFmt).toBe(RUPEE_FORMAT);
    }
    expect(first.getCell(6).value).toBe(84000.12);
    expect(first.getCell(8).value).toBe(11660);
    expect(first.getCell(10).value).toBe(-0.05);
    // The largest amount still comes back to the same paise.
    const big = sheet.getRow(4).getCell(6).value as number;
    expect(big.toFixed(2)).toBe(exactRupees(MAX_REGISTER_PAISE));
  });

  it('never writes an amount a double cannot hold exactly', () => {
    expect(registerAmount('123456')).toBe(1234.56);
    expect(registerAmount(null)).toBe(0);
    expect(() => registerAmount(String(MAX_REGISTER_PAISE + 1n))).toThrow(/amountTooLarge/);
    expect(() => registerAmount(String(-MAX_REGISTER_PAISE - 1n))).toThrow(/amountTooLarge/);
  });
});

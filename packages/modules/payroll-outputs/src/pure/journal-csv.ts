import { splitDelimited } from './bankfile';
import { parseRupees, plainRupees, sum } from './money';
import type { ReadVoucher, TallyInput } from './tally';

/*
 * The same vouchers as a plain CSV, for any accounting tool or a spreadsheet: one row per ledger
 * entry, debit and credit in their own columns, rupees with two decimals. The bytes depend only on
 * the vouchers, so the same run gives the same file.
 */

export const JOURNAL_CSV_HEADINGS = [
  'Date',
  'Voucher type',
  'Voucher number',
  'Ledger',
  'Cost centre',
  'Debit',
  'Credit',
  'Narration',
] as const;

/** A cell a spreadsheet would run as a formula is written as text (a leading apostrophe). */
const defuse = (value: string): string => (/^[=+\-@\t\r]/.test(value) ? `'${value}` : value);
const refuse = (value: string): string => value.replace(/^'(?=[=+\-@\t\r])/, '');

const cell = (value: string): string =>
  /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

export function journalCsv(vouchers: readonly Omit<TallyInput, 'company'>[]): string {
  const rows: string[][] = [[...JOURNAL_CSV_HEADINGS]];
  for (const v of vouchers)
    for (const l of v.journal.lines)
      rows.push([
        v.date,
        v.voucherType ?? 'Journal',
        defuse(v.voucherNumber),
        defuse(l.ledger),
        defuse(v.costName(l.departmentId, l.costCentreId, l.locationId) ?? ''),
        l.side === 'debit' ? plainRupees(l.amount) : '',
        l.side === 'credit' ? plainRupees(l.amount) : '',
        defuse(v.narration),
      ]);
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

/** Reads back a file written by `journalCsv`, grouped into its vouchers. */
export function readJournalCsv(text: string): ReadVoucher[] {
  const out: ReadVoucher[] = [];
  for (const row of splitDelimited(text, ',').slice(1)) {
    const [date, type, number, ledger, cost, debit, credit, narration] = row.map(refuse);
    let voucher = out.at(-1);
    if (!voucher || voucher.number !== number || voucher.date !== date || voucher.type !== type) {
      voucher = { type: type!, date: date!, number: number!, narration: narration!, entries: [] };
      out.push(voucher);
    }
    voucher.entries.push({
      ledger: ledger!,
      side: debit ? 'debit' : 'credit',
      amount: parseRupees(debit || credit!),
      cost: cost || null,
    });
  }
  return out;
}

/** Debits less credits of a file read back; zero when every voucher balances. */
export function imbalanceOf(vouchers: readonly ReadVoucher[]): bigint {
  for (const v of vouchers) {
    const of = (side: 'debit' | 'credit') =>
      sum(v.entries.filter((e) => e.side === side).map((e) => e.amount));
    const difference = of('debit') - of('credit');
    if (difference !== 0n) return difference;
  }
  return 0n;
}

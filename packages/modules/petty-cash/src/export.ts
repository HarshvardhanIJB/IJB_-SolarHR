import ExcelJS from 'exceljs';
import { AccessDeniedError, hasPermission, type ScopedSession } from '@solarhr/core';
import { neutralizeCell } from '@solarhr/core/excel';
import { orgToday, readableFloat } from './access';
import { AUDIT } from './constants';
import { pettyCashPermissions as p } from './permissions';
import { mayExport, voucherRegister, type RegisterFilter, type VoucherView } from './views';

/*
 * The voucher register and the cash book as workbooks, with the same scope as the screens. Amounts
 * are written as exact rupee text, never through a float.
 */

export interface Workbook {
  fileName: string;
  base64: string;
  rows: number;
}

const rupees = (paise: string) => {
  const value = BigInt(paise);
  const abs = value < 0n ? -value : value;
  return `${value < 0n ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
};
const day = (iso: string) => iso.split('-').reverse().join('-');

async function workbook(
  s: ScopedSession,
  kind: 'register' | 'cash_book',
  filter: RegisterFilter,
  sheetName: string,
  columns: { header: string; key: string; width: number }[],
  rows: Record<string, string>[],
): Promise<Workbook> {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet(sheetName);
  sheet.columns = columns;
  for (const row of rows) sheet.addRow(row);
  sheet.getRow(1).font = { bold: true };
  await s.audit({
    action: 'export',
    entityType: AUDIT.export,
    entityId: filter.floatId ?? s.actor.orgId,
    metadata: { kind, rows: rows.length, from: filter.from, to: filter.to },
  });
  const buffer = await book.xlsx.writeBuffer();
  return {
    fileName: `petty-cash-${kind.replace('_', '-')}-${await orgToday(s)}.xlsx`,
    base64: Buffer.from(buffer).toString('base64'),
    rows: rows.length,
  };
}

function assertMayExport(s: ScopedSession) {
  if (!hasPermission(s.actor, p['pettycash.register.export'])) throw new AccessDeniedError();
}

const common = (v: VoucherView) => ({
  number: neutralizeCell(v.label),
  date: day(v.postingDate),
  dated: v.txnDate === v.postingDate ? '' : day(v.txnDate),
  party: neutralizeCell(v.party),
  purpose: neutralizeCell(v.purpose),
  note: neutralizeCell(
    [
      v.reverses ? `Cancels ${v.reverses}` : '',
      v.reversedBy ? `Cancelled by ${v.reversedBy}` : '',
      v.reason ?? '',
    ]
      .filter(Boolean)
      .join('. '),
  ),
});

export async function exportRegister(s: ScopedSession, filter: RegisterFilter): Promise<Workbook> {
  assertMayExport(s);
  const vouchers = await voucherRegister(s, filter, (float) => mayExport(s, float));
  return workbook(
    s,
    'register',
    filter,
    'Voucher register',
    [
      { header: 'Voucher', key: 'number', width: 22 },
      { header: 'Date', key: 'date', width: 12 },
      { header: 'Dated', key: 'dated', width: 12 },
      { header: 'Type', key: 'type', width: 10 },
      { header: 'Paid to / received from', key: 'party', width: 28 },
      { header: 'Purpose', key: 'purpose', width: 36 },
      { header: 'Category', key: 'category', width: 22 },
      { header: 'Bill number', key: 'bill', width: 16 },
      { header: 'Amount (₹)', key: 'amount', width: 14 },
      { header: 'Balance (₹)', key: 'balance', width: 14 },
      { header: 'Note', key: 'note', width: 40 },
    ],
    vouchers.map((v) => ({
      ...common(v),
      type: v.type === 'payment' ? 'Payment' : 'Receipt',
      category: neutralizeCell(v.category ?? ''),
      bill: neutralizeCell(v.billNumber ?? ''),
      amount: rupees(v.amountPaise),
      balance: rupees(v.balanceAfterPaise),
    })),
  );
}

/** One float's cash book: receipts and payments side by side with the running balance. */
export async function exportCashBook(
  s: ScopedSession,
  filter: RegisterFilter & { floatId: string },
): Promise<Workbook> {
  assertMayExport(s);
  const float = await readableFloat(s, filter.floatId);
  if (!(await mayExport(s, float))) throw new AccessDeniedError();
  const vouchers = await voucherRegister(s, filter);
  return workbook(
    s,
    'cash_book',
    filter,
    'Cash book',
    [
      { header: 'Date', key: 'date', width: 12 },
      { header: 'Voucher', key: 'number', width: 22 },
      { header: 'Dated', key: 'dated', width: 12 },
      { header: 'Particulars', key: 'party', width: 28 },
      { header: 'Purpose', key: 'purpose', width: 36 },
      { header: 'Receipt (₹)', key: 'receipt', width: 14 },
      { header: 'Payment (₹)', key: 'payment', width: 14 },
      { header: 'Balance (₹)', key: 'balance', width: 14 },
      { header: 'Note', key: 'note', width: 40 },
    ],
    vouchers.map((v) => ({
      ...common(v),
      receipt: v.type === 'receipt' ? rupees(v.amountPaise) : '',
      payment: v.type === 'payment' ? rupees(v.amountPaise) : '',
      balance: rupees(v.balanceAfterPaise),
    })),
  );
}

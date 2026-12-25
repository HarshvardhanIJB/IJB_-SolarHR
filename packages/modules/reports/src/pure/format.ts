/* How a report's values are written on the screen and in a PDF (Excel keeps typed cells). */

const group = new Intl.NumberFormat('en-IN');

/** Integer paise (as digits) to rupees with Indian grouping; never through floating point. */
export function formatPaise(paise: string | bigint): string {
  const value = typeof paise === 'bigint' ? paise : BigInt(paise);
  const abs = value < 0n ? -value : value;
  return `${value < 0n ? '-' : ''}₹${group.format(abs / 100n)}.${(abs % 100n).toString().padStart(2, '0')}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 2026-12-05 to "05 Dec 2026". */
export function formatDay(date: string): string {
  const [y, m, d] = date.split('-');
  return `${d} ${MONTHS[Number(m) - 1]} ${y}`;
}

export type ColumnType = 'text' | 'integer' | 'decimal' | 'percent' | 'date' | 'money' | 'masked';

/** A cell of a report: money is paise as digits, dates are YYYY-MM-DD, percent is a number. */
export type Cell = string | number | null;

export function formatCell(type: ColumnType, value: Cell | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  if (type === 'money') return formatPaise(String(value));
  if (type === 'date') return formatDay(String(value));
  if (type === 'percent') return `${Number(value).toFixed(1)}%`;
  if (type === 'integer' || type === 'decimal') return group.format(Number(value));
  return String(value);
}

export const isNumeric = (type: ColumnType): boolean =>
  type === 'integer' || type === 'decimal' || type === 'percent' || type === 'money';

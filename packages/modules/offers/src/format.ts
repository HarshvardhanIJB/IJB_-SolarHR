/*
 * Money and date text for letters and screens. Pure. Money is bigint paise and prints as Indian
 * rupees with lakh/crore grouping; a value is never rounded here (the engine's rounding rule has
 * already produced whole paise).
 */

/** Rupees with Indian digit grouping: 1234567890 paise → "₹ 1,23,45,678.90"; whole rupees drop the decimals. */
export function formatRupees(paise: bigint): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  const rupees = abs / 100n;
  const rest = abs % 100n;
  const digits = rupees.toString();
  let grouped: string;
  if (digits.length <= 3) grouped = digits;
  else {
    const last3 = digits.slice(-3);
    const head = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    grouped = `${head},${last3}`;
  }
  const decimals = rest === 0n ? '' : `.${rest.toString().padStart(2, '0')}`;
  return `${negative ? '-' : ''}₹ ${grouped}${decimals}`;
}

/** The same without the symbol, for table columns. */
export function formatAmount(paise: bigint): string {
  return formatRupees(paise).replace(/^(-?)₹ /, '$1');
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/** `2030-06-03` → `03 Jun 2030`. */
export function formatDay(date: string): string {
  const [y, m, d] = date.split('-');
  return `${d} ${MONTHS[Number(m) - 1] ?? ''} ${y}`;
}

/** The mask shown wherever pay is hidden. */
export const PAY_MASK = '₹ ••••••';

/*
 * An amount in words, the Indian way (thousand, lakh, crore). Input is integer paise; nothing passes
 * through a float. "Rupees Twelve Lakh Thirty-Four Thousand Five Hundred Sixty-Seven and Eighty-Nine
 * Paise Only".
 */

const ONES = [
  'Zero',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function below100(n: number): string {
  if (n < 20) return ONES[n]!;
  const tens = TENS[Math.floor(n / 10)]!;
  return n % 10 === 0 ? tens : `${tens}-${ONES[n % 10]}`;
}

function below1000(n: number): string {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  const parts: string[] = [];
  if (hundreds > 0) parts.push(`${ONES[hundreds]} Hundred`);
  if (rest > 0) parts.push(below100(rest));
  return parts.join(' ');
}

const CRORE = 10_000_000n;
const LAKH = 100_000n;
const THOUSAND = 1000n;

/** A non-negative whole number in words (positive values; zero is "Zero"). */
export function numberInWords(value: bigint): string {
  if (value < 0n) throw new RangeError('A negative amount has no words');
  if (value === 0n) return 'Zero';
  const parts: string[] = [];
  let rest = value;
  if (rest >= CRORE) {
    parts.push(`${numberInWords(rest / CRORE)} Crore`);
    rest %= CRORE;
  }
  if (rest >= LAKH) {
    parts.push(`${below100(Number(rest / LAKH))} Lakh`);
    rest %= LAKH;
  }
  if (rest >= THOUSAND) {
    parts.push(`${below100(Number(rest / THOUSAND))} Thousand`);
    rest %= THOUSAND;
  }
  if (rest > 0n) parts.push(below1000(Number(rest)));
  return parts.join(' ');
}

export function amountInWords(paise: bigint): string {
  if (paise < 0n) throw new RangeError('A negative amount has no words');
  const rupees = paise / 100n;
  const fraction = Number(paise % 100n);
  if (fraction === 0) return `Rupees ${numberInWords(rupees)} Only`;
  if (rupees === 0n) return `Rupees Zero and ${below100(fraction)} Paise Only`;
  return `Rupees ${numberInWords(rupees)} and ${below100(fraction)} Paise Only`;
}

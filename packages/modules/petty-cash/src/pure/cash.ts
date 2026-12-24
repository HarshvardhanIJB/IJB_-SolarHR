/*
 * Pure petty-cash arithmetic: no database, no server modules (browser code imports it).
 * Money is integer paise (bigint).
 */

/** The total of a count: face value in paise (as a string) × how many. */
export function countedPaise(denominations: Readonly<Record<string, number>>): bigint {
  let total = 0n;
  for (const [face, count] of Object.entries(denominations)) {
    total += BigInt(face) * BigInt(count);
  }
  return total;
}

/** Start year of the April-to-March financial year of a YYYY-MM-DD date. */
export function fyStartOf(date: string): number {
  const [year, month] = date.split('-').map(Number) as [number, number];
  return month >= 4 ? year : year - 1;
}

/** e.g. PUN1/26-27/0007 */
export function voucherLabel(floatCode: string, fyStart: number, number: number): string {
  const short = (year: number) => String(year % 100).padStart(2, '0');
  return `${floatCode}/${short(fyStart)}-${short(fyStart + 1)}/${String(number).padStart(4, '0')}`;
}

/** Two spellings of one payee or vendor: case, spacing and punctuation do not count. */
export function partyKey(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

export function billNumberKey(number: string): string {
  return number.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * True when what one payee is paid in a day, this payment included, passes the cash limit of
 * income-tax law. A warning only: nothing is blocked.
 */
export function crossesCashLimit(input: {
  alreadyPaidPaise: bigint;
  amountPaise: bigint;
  limitPaise: bigint | null;
}): boolean {
  if (input.limitPaise === null || input.limitPaise <= 0n) return false;
  return input.alreadyPaidPaise + input.amountPaise > input.limitPaise;
}

export const abs = (value: bigint): bigint => (value < 0n ? -value : value);

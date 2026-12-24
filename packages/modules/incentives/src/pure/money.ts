/*
 * Whole-number money and measures. Money is integer paise (bigint). A measured value (megawatts, deals,
 * rupees of sales) is a whole number of thousandths ("milli"), so 12.5 is 12500. Percentages are basis
 * points (10 000 = 100 %). Nothing here uses a float.
 */

export const ROUNDINGS = ['nearest', 'down', 'up'] as const;
export type Rounding = (typeof ROUNDINGS)[number];

/** n / d for n >= 0 and d > 0, rounded as the rule says (a half rounds up under `nearest`). */
export function divRound(n: bigint, d: bigint, mode: Rounding): bigint {
  if (d <= 0n) throw new RangeError('divisor must be positive');
  if (n < 0n) throw new RangeError('amount must not be negative');
  const q = n / d;
  const r = n % d;
  if (r === 0n) return q;
  if (mode === 'up') return q + 1n;
  if (mode === 'down') return q;
  return r * 2n >= d ? q + 1n : q;
}

export const mulDiv = (a: bigint, b: bigint, d: bigint, mode: Rounding): bigint =>
  divRound(a * b, d, mode);

export const BPS = 10_000n;

/** A non-negative decimal with up to three places, as thousandths; null when it is not one. */
export function parseMilli(text: string): bigint | null {
  const m = /^(\d{1,15})(?:\.(\d{1,3}))?$/.exec(text.trim());
  if (!m) return null;
  return BigInt(m[1]!) * 1000n + BigInt((m[2] ?? '').padEnd(3, '0') || '0');
}

/** A non-negative percent with up to two places ("62.5"), as basis points; null when it is not one. */
export function percentToBps(text: string): bigint | null {
  const m = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  return BigInt(m[1]!) * 100n + BigInt((m[2] ?? '').padEnd(2, '0') || '0');
}

/** Thousandths as plain decimal text without trailing zeros: 12500n -> "12.5". */
export function formatMilli(value: bigint): string {
  const whole = value / 1000n;
  const frac = (value % 1000n).toString().padStart(3, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/** Basis points as a percent text: 5000n -> "50", 6250n -> "62.5". */
export function formatBps(bps: bigint): string {
  const whole = bps / 100n;
  const frac = (bps % 100n).toString().padStart(2, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/**
 * Splits `total` paise among parts by basis points that add up to 10 000. Each part gets its share
 * rounded down; the paise left over go to the largest share, then, among equal shares, to the lowest id.
 */
export function splitByBps(
  total: bigint,
  parts: readonly { id: string; bps: number }[],
): Map<string, bigint> {
  const out = new Map<string, bigint>();
  if (parts.length === 0) return out;
  let given = 0n;
  for (const part of parts) {
    const share = (total * BigInt(part.bps)) / BPS;
    out.set(part.id, (out.get(part.id) ?? 0n) + share);
    given += share;
  }
  const left = total - given;
  if (left > 0n) {
    const heir = [...parts].sort(
      (a, b) => b.bps - a.bps || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )[0]!;
    out.set(heir.id, (out.get(heir.id) ?? 0n) + left);
  }
  return out;
}

/** Rupees with up to two places ("1500.50") as paise; null when it is not a non-negative amount. */
export function parseRupees(text: string): bigint | null {
  const m = /^(\d{1,15})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  return BigInt(m[1]!) * 100n + BigInt((m[2] ?? '').padEnd(2, '0') || '0');
}

/** Paise as rupee text: 150050n -> "1500.50"; whole rupees have no decimals. */
export function formatRupees(paise: bigint): string {
  const whole = paise / 100n;
  const rest = paise % 100n;
  return rest === 0n ? `${whole}` : `${whole}.${rest.toString().padStart(2, '0')}`;
}

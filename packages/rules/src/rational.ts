import { RulesError } from './errors';

/**
 * Exact rational number: numerator / denominator as bigints, always normalised
 * (denominator > 0, gcd 1). Used for rates, counts and every intermediate result, so no value
 * is ever rounded unless a rounding function asks for it. Size is capped (see RATIONAL_MAX_BITS)
 * so hostile input cannot make arithmetic unbounded.
 */
export interface Rational {
  readonly n: bigint;
  readonly d: bigint;
}

export const RATIONAL_MAX_BITS = 256;
const LIMIT = 1n << BigInt(RATIONAL_MAX_BITS);

/** Largest money value in paise: PostgreSQL `bigint` (signed 64-bit). */
export const MAX_PAISE = (1n << 63n) - 1n;

export type RoundingMode = 'nearest' | 'up' | 'down';
export const ROUNDING_MODES: readonly RoundingMode[] = ['nearest', 'up', 'down'];

function abs(x: bigint): bigint {
  return x < 0n ? -x : x;
}

function gcd(a: bigint, b: bigint): bigint {
  let x = abs(a);
  let y = abs(b);
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

export function rational(numerator: bigint, denominator = 1n): Rational {
  if (denominator === 0n) throw new RulesError('DIVISION_BY_ZERO', 'Division by zero.');
  let n = numerator;
  let d = denominator;
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const g = gcd(n, d);
  if (g > 1n) {
    n /= g;
    d /= g;
  }
  if (abs(n) >= LIMIT || d >= LIMIT) {
    throw new RulesError('NUMBER_TOO_LARGE', `Number exceeds ${RATIONAL_MAX_BITS} bits.`);
  }
  return Object.freeze({ n, d });
}

export const ZERO = rational(0n);
export const ONE = rational(1n);
export const HUNDRED = rational(100n);

export const add = (a: Rational, b: Rational): Rational =>
  rational(a.n * b.d + b.n * a.d, a.d * b.d);
export const sub = (a: Rational, b: Rational): Rational =>
  rational(a.n * b.d - b.n * a.d, a.d * b.d);
export const mul = (a: Rational, b: Rational): Rational => rational(a.n * b.n, a.d * b.d);
export const div = (a: Rational, b: Rational): Rational => {
  if (b.n === 0n) throw new RulesError('DIVISION_BY_ZERO', 'Division by zero.');
  return rational(a.n * b.d, a.d * b.n);
};
export const neg = (a: Rational): Rational => rational(-a.n, a.d);
export const absR = (a: Rational): Rational => rational(abs(a.n), a.d);
export const cmp = (a: Rational, b: Rational): -1 | 0 | 1 => {
  const l = a.n * b.d;
  const r = b.n * a.d;
  return l < r ? -1 : l > r ? 1 : 0;
};
export const eq = (a: Rational, b: Rational): boolean => a.n === b.n && a.d === b.d;
export const isInteger = (a: Rational): boolean => a.d === 1n;
export const fromBigInt = (x: bigint): Rational => rational(x);

function floorDiv(n: bigint, d: bigint): bigint {
  // d > 0
  return n >= 0n ? n / d : -((-n + d - 1n) / d);
}

/**
 * Round to an integer. `nearest` rounds halves away from zero, `up` is the ceiling (towards
 * +infinity), `down` is the floor (towards -infinity).
 */
export function roundToInteger(a: Rational, mode: RoundingMode): bigint {
  switch (mode) {
    case 'down':
      return floorDiv(a.n, a.d);
    case 'up':
      return -floorDiv(-a.n, a.d);
    case 'nearest': {
      const magnitude = floorDiv(2n * abs(a.n) + a.d, 2n * a.d);
      return a.n < 0n ? -magnitude : magnitude;
    }
  }
}

const DECIMAL = /^(-)?(\d+)(?:\.(\d+))?$/;

/** Parse an exact decimal string such as "12", "-0.75", "8.33". */
export function parseDecimal(text: string, maxIntDigits = 30, maxFractionDigits = 12): Rational {
  const m = DECIMAL.exec(text);
  const intPart = m?.[2];
  const frac = m?.[3] ?? '';
  if (
    !m ||
    intPart === undefined ||
    intPart.length > maxIntDigits ||
    frac.length > maxFractionDigits
  ) {
    throw new RulesError('INVALID_NUMBER', `"${text.slice(0, 40)}" is not a valid decimal.`);
  }
  const n = BigInt(intPart + frac);
  return rational(m[1] ? -n : n, 10n ** BigInt(frac.length));
}

/**
 * Decimal text with at most `places` fraction digits (halves away from zero), trailing zeros
 * trimmed down to `minPlaces`. `exact` is false when rounding was needed for display.
 */
export function toDecimal(
  a: Rational,
  places = 6,
  minPlaces = 0,
): { text: string; exact: boolean } {
  const scale = 10n ** BigInt(places);
  const scaled = mul(a, rational(scale));
  const exact = isInteger(scaled);
  const r = roundToInteger(scaled, 'nearest');
  const negative = r < 0n;
  const digits = abs(r)
    .toString()
    .padStart(places + 1, '0');
  const intPart = digits.slice(0, digits.length - places);
  let frac = digits.slice(digits.length - places);
  while (frac.length > minPlaces && frac.endsWith('0')) frac = frac.slice(0, -1);
  const text = `${negative ? '-' : ''}${intPart}${frac ? `.${frac}` : ''}`;
  return { text, exact };
}

/** Throws unless `paise` fits a signed 64-bit integer (the database column type). */
export function checkMoney(paise: bigint): bigint {
  if (paise > MAX_PAISE || paise < -MAX_PAISE) {
    throw new RulesError('MONEY_OUT_OF_RANGE', 'Money amount is outside the supported range.');
  }
  return paise;
}

/** Round an exact amount in paise to a whole multiple of `stepPaise`. */
export function roundMoney(amountPaise: Rational, stepPaise: bigint, mode: RoundingMode): bigint {
  if (stepPaise <= 0n) {
    throw new RulesError('INVALID_ARGUMENT', 'Rounding step must be greater than zero.');
  }
  const units = roundToInteger(div(amountPaise, rational(stepPaise)), mode);
  return checkMoney(units * stepPaise);
}

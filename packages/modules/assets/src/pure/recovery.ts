import {
  div,
  fromBigInt,
  mul,
  ONE,
  roundMoney,
  sub,
  type Rational,
  type RoundingMode,
} from '@solarhr/rules';
import type { ClearanceOutcome, DepreciationMethod, RecoveryBasis } from './constants';

/*
 * What is recovered for one thing at exit. Every number comes in as an argument (the services read
 * them from the `asset_policy` rule pack by date); the arithmetic is exact and rounded once, at the
 * end, by the pack's own rounding step and mode.
 */

export interface RecoveryPolicy {
  basis: RecoveryBasis;
  method: DepreciationMethod;
  /** Straight line: months over which the value falls to the salvage value. */
  usefulLifeMonths: bigint;
  /** Declining balance: share of the value lost in a year. */
  yearlyRate: Rational;
  /** The value never falls below this share of the purchase value. */
  salvageShare: Rational;
  damagedShare: Rational;
  notReturnedShare: Rational;
  roundingStepPaise: bigint;
  roundingMode: RoundingMode;
}

export interface RecoveryInput {
  /** What the thing cost (or the policy's replacement value times the quantity). */
  purchaseValuePaise: bigint;
  purchasedOn: string;
  asOf: string;
  outcome: ClearanceOutcome;
}

export interface Recovery {
  ageMonths: number;
  /** The depreciated value on `asOf`, before rounding to the rule's step. */
  bookValuePaise: bigint;
  /** The value the share is applied to (depreciated or purchase). */
  basisValuePaise: bigint;
  share: Rational;
  amountPaise: bigint;
}

/** Whole months completed between two ISO dates (never negative). */
export function completedMonths(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = to.split('-').map(Number) as [number, number, number];
  let months = (ty - fy) * 12 + (tm - fm);
  // A month is complete on the same day of the month, or on its last day when that is earlier.
  const lastDay = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
  if (td < Math.min(fd, lastDay)) months -= 1;
  return Math.max(0, months);
}

const greater = (a: Rational, b: Rational) => (a.n * b.d >= b.n * a.d ? a : b);

function bookValue(policy: RecoveryPolicy, cost: Rational, months: number): Rational {
  const salvage = mul(cost, policy.salvageShare);
  if (policy.method === 'none') return cost;
  if (policy.method === 'straight_line') {
    if (policy.usefulLifeMonths <= 0n) return cost;
    const used =
      BigInt(months) < policy.usefulLifeMonths ? BigInt(months) : policy.usefulLifeMonths;
    const lost = mul(
      sub(cost, salvage),
      div(fromBigInt(used), fromBigInt(policy.usefulLifeMonths)),
    );
    return sub(cost, lost);
  }
  // Declining balance: the yearly rate on what is left for each full year, pro rata by month after.
  let value = cost;
  const keep = sub(ONE, policy.yearlyRate);
  for (let year = 0; year < Math.floor(months / 12); year++) {
    value = mul(value, keep);
    if (greater(salvage, value) === salvage) return salvage;
  }
  const rest = BigInt(months % 12);
  value = mul(value, sub(ONE, mul(policy.yearlyRate, div(fromBigInt(rest), fromBigInt(12n)))));
  return greater(value, salvage);
}

export function computeRecovery(policy: RecoveryPolicy, input: RecoveryInput): Recovery {
  const ageMonths = completedMonths(input.purchasedOn, input.asOf);
  const cost = fromBigInt(input.purchaseValuePaise);
  const book = bookValue(policy, cost, ageMonths);
  const basis =
    policy.basis === 'none' ? fromBigInt(0n) : policy.basis === 'purchase_value' ? cost : book;
  const share =
    input.outcome === 'returned'
      ? fromBigInt(0n)
      : input.outcome === 'returned_damaged'
        ? policy.damagedShare
        : policy.notReturnedShare;
  const round = (v: Rational) => roundMoney(v, policy.roundingStepPaise, policy.roundingMode);
  return {
    ageMonths,
    bookValuePaise: round(book),
    basisValuePaise: round(basis),
    share,
    amountPaise: round(mul(basis, share)),
  };
}

/**
 * Whether a figure typed in place of the policy's may stand. It needs a reason, and it may not
 * exceed what the thing is worth on record unless the person typing it holds the higher right.
 */
export function recoveryProblem(input: {
  finalPaise: bigint;
  computedPaise: bigint;
  valuePaise: bigint;
  reason: string;
  mayExceed: boolean;
}): 'reasonRequired' | 'aboveValue' | null {
  if (input.finalPaise === input.computedPaise) return null;
  if (input.reason.trim().length < 5) return 'reasonRequired';
  if (input.finalPaise > input.valuePaise && !input.mayExceed) return 'aboveValue';
  return null;
}

/** The money facts of a recovery decision as the audit keeps them (never the reason text). */
export function recoveryFacts(input: { computedPaise: bigint; finalPaise: bigint }) {
  return {
    computedPaise: input.computedPaise.toString(),
    recoveryPaise: input.finalPaise.toString(),
    overridden: input.finalPaise !== input.computedPaise,
  };
}

import type { FlagCode } from '../constants';
import { daysBetween } from './money';

/*
 * Checking a bill against policy. Everything comes in as data (the policy the pack gave for the
 * person's grade and the bill's category on the bill's date); nothing here is a limit.
 */

export type OverLimitAction = 'block' | 'exception';

/** What the policy says for one grade and category on one date. A limit of 0 means no limit. */
export interface LinePolicy {
  allowed: boolean;
  perBill: bigint;
  perDay: bigint;
  perMonth: bigint;
  overLimitAction: OverLimitAction;
  /** A bill file is needed for any bill of at least this amount (0 = every bill). */
  fileRequiredOver: bigint;
  originalsRequired: boolean;
  taxable: boolean;
  versionIds: string[];
}

export interface WindowPolicy {
  /** Days after the bill date a claim may still be made (0 = no window). */
  days: number;
  action: OverLimitAction;
}

export interface ThresholdPolicy {
  /** A claim of at least this much needs finance's approval (0 = never). */
  financeAbove: bigint;
  /** A claim of at least this much needs a director's approval (0 = never). */
  directorAbove: bigint;
}

export interface BillFlag {
  code: FlagCode;
  action: OverLimitAction | 'info';
  limitPaise?: string;
  overPaise?: string;
}

export interface BillCheckInput {
  amount: bigint;
  billDate: string;
  today: string;
  emergency: boolean;
  hasFile: boolean;
  policy: LinePolicy | null;
  window: WindowPolicy;
  /** The person's other bills of this category on the bill's day / in the bill's month (claims in progress or decided). */
  sameDayOthers: bigint;
  sameMonthOthers: bigint;
}

/** The problems of one bill, as shown to the claimant before submitting and to everyone after. */
export function evaluateBill(input: BillCheckInput): BillFlag[] {
  const flags: BillFlag[] = [];
  const policy = input.policy;
  if (!policy || !policy.allowed) {
    flags.push({ code: 'not_allowed', action: 'block' });
    return flags;
  }
  const over = (code: FlagCode, total: bigint, limit: bigint) => {
    if (limit > 0n && total > limit) {
      flags.push({
        code,
        action: policy.overLimitAction,
        limitPaise: limit.toString(),
        overPaise: (total - limit).toString(),
      });
    }
  };
  over('over_bill_limit', input.amount, policy.perBill);
  over('over_day_limit', input.sameDayOthers + input.amount, policy.perDay);
  over('over_month_limit', input.sameMonthOthers + input.amount, policy.perMonth);
  if (input.window.days > 0 && daysBetween(input.billDate, input.today) > input.window.days) {
    flags.push({
      code: 'outside_window',
      action: input.window.action,
      limitPaise: String(input.window.days),
    });
  }
  if (!input.hasFile && input.amount >= policy.fileRequiredOver) {
    flags.push({ code: 'file_missing', action: input.emergency ? 'info' : 'block' });
  }
  return flags;
}

export const blocking = (flags: readonly BillFlag[]): BillFlag[] =>
  flags.filter((f) => f.action === 'block');
export const needsException = (flags: readonly BillFlag[]): boolean =>
  flags.some((f) => f.action === 'exception');

/** Which extra approvers a claim's amount adds (facts of the approval request). */
export function thresholdFacts(
  amount: bigint,
  policy: ThresholdPolicy,
): { needsFinance: boolean; needsDirector: boolean } {
  return {
    needsFinance: policy.financeAbove > 0n && amount >= policy.financeAbove,
    needsDirector: policy.directorAbove > 0n && amount >= policy.directorAbove,
  };
}

/** The taxable and the non-taxable part of what is paid, from the lines' accepted amounts. */
export function splitTaxable(lines: readonly { amount: bigint; taxable: boolean }[]): {
  taxable: bigint;
  nonTaxable: bigint;
} {
  let taxable = 0n;
  let nonTaxable = 0n;
  for (const line of lines) {
    if (line.taxable) taxable += line.amount;
    else nonTaxable += line.amount;
  }
  return { taxable, nonTaxable };
}

const LIMIT_CODES: readonly string[] = ['over_bill_limit', 'over_day_limit', 'over_month_limit'];

/** The bill is over a limit (per bill, day or month): not merely missing its file or outside the window. */
export const isOverLimit = (flags: readonly Pick<BillFlag, 'code'>[]): boolean =>
  flags.some((f) => LIMIT_CODES.includes(f.code));

/** The bill still needs its file (policy asks for one). */
export const needsFile = (flags: readonly Pick<BillFlag, 'code'>[]): boolean =>
  flags.some((f) => f.code === 'file_missing');

/** What a screen counts across a claim's lines: each line once, by what is wrong with it. */
export function countLines(lines: readonly (readonly BillFlag[])[]): {
  overLimit: number;
  needingFile: number;
  blocked: number;
  exception: number;
} {
  return {
    overLimit: lines.filter((flags) => isOverLimit(flags)).length,
    needingFile: lines.filter((flags) => needsFile(flags)).length,
    blocked: lines.filter((flags) => flags.some((f) => f.action === 'block')).length,
    exception: lines.filter((flags) => flags.some((f) => f.action === 'exception')).length,
  };
}

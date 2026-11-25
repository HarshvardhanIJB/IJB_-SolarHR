import { AGE_BUCKETS, type AgeBucket } from '../constants';
import { daysBetween } from './money';

export function ageBucket(days: number): AgeBucket {
  if (days <= 2) return '0-2';
  if (days <= 7) return '3-7';
  if (days <= 14) return '8-14';
  if (days <= 30) return '15-30';
  return '31+';
}

/** Whole days a claim has waited, from the day it was submitted to the organisation's today. */
export const waitedDays = (submittedOn: string, today: string): number =>
  Math.max(0, daysBetween(submittedOn, today));

export interface AgeingCell {
  stage: string;
  bucket: AgeBucket;
  count: number;
  amountPaise: bigint;
}

/** Pending claims by stage and age; every stage and bucket is present (zeros included). */
export function ageingGrid(
  stages: readonly string[],
  claims: readonly { stage: string; submittedOn: string; amountPaise: bigint }[],
  today: string,
): AgeingCell[] {
  const cells = new Map<string, AgeingCell>();
  for (const stage of stages) {
    for (const bucket of AGE_BUCKETS) {
      cells.set(`${stage}|${bucket}`, { stage, bucket, count: 0, amountPaise: 0n });
    }
  }
  for (const claim of claims) {
    const bucket = ageBucket(waitedDays(claim.submittedOn, today));
    const cell = cells.get(`${claim.stage}|${bucket}`);
    if (!cell) continue;
    cell.count += 1;
    cell.amountPaise += claim.amountPaise;
  }
  return [...cells.values()];
}

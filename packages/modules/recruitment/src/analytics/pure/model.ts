/*
 * The facts the hiring figures are counted from (REC-14). Pure: every date is already a day in the
 * organisation's time zone (`YYYY-MM-DD`), so the figures do not depend on where they are computed.
 * A requisition is one seat and one opening; an application is one person on one requisition.
 */

import type { OfferDecision } from './offers';

export interface Period {
  /** First and last day counted, both included. */
  from: string;
  to: string;
}

export interface HoldSpan {
  from: string;
  /** Null while the requisition is still on hold. */
  to: string | null;
}

export interface RequisitionFact {
  id: string;
  state: string;
  /** Null until it has been approved. */
  approvedOn: string | null;
  holds: readonly HoldSpan[];
}

export interface StageStep {
  /** The stage kind moved into (`new`, `screening`, …, `rejected`, `on_hold`). */
  kind: string;
  on: string;
  /** Orders the moves of one day. */
  at: number;
}

export interface OfferFact {
  state: string;
  /** The day it first went to the candidate; null if it never did. */
  sentOn: string | null;
  /** The day it was accepted, if it ever was (it may have been withdrawn since). */
  acceptedOn: string | null;
  /** Each decision on a version that was sent (see `offers.ts`). */
  decisions: readonly OfferDecision[];
  /** The newest sent version still waits for an answer. */
  open: boolean;
}

export interface ApplicationFact {
  id: string;
  requisitionId: string;
  sourceId: string;
  receivedOn: string;
  steps: readonly StageStep[];
  /** The day of the first interview that was not cancelled. */
  firstInterviewOn: string | null;
  offer: OfferFact | null;
  joining: { joinedOn: string | null; didNotJoin: boolean } | null;
}

export interface CostFact {
  requisitionId: string;
  kind: string;
  amountPaise: bigint;
}

export const inPeriod = (on: string | null, period: Period): on is string =>
  on !== null && on >= period.from && on <= period.to;

/** Whole calendar days from one day to another. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** The middle value (the mean of the two middle ones), to one decimal; null for no values. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return Math.round(value * 10) / 10;
}

/** Part of whole as a fraction, or null when there is nothing to divide by. */
export const share = (part: number, whole: number): number | null =>
  whole === 0 ? null : part / whole;

export function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}

import { addDays } from './dates';

/*
 * The two papers of a long sick leave. The medical certificate is asked with the request and holds its
 * approval; the fitness certificate is owed once the person is back and holds nothing. Both have a
 * number of days the company allows.
 */

export interface CertificateDue {
  /** The day it started to be owed. */
  since: string;
  /** The last day it is in time. */
  by: string;
  overdue: boolean;
}

/** What is owed on `today` of a paper owed from `since` with `withinDays` allowed; null before then. */
export function certificateDue(
  since: string,
  withinDays: number,
  today: string,
): CertificateDue | null {
  if (today < since) return null;
  const by = addDays(since, withinDays);
  return { since, by, overdue: today > by };
}

export interface AwayRequest {
  fromDate: string;
  /** The last day of the leave. */
  toDate: string;
  /** The first day back at work when nothing follows. */
  backOn: string;
}

/**
 * The day a person is back after a request, following any leave of the same kind that begins before
 * they would have returned (an extension), and the requests that make up that absence.
 */
export function backAfter<T extends AwayRequest>(
  first: T,
  later: readonly T[],
): { backOn: string; chain: T[] } {
  const chain = [first];
  let last = first;
  for (const next of [...later].sort((a, b) => a.fromDate.localeCompare(b.fromDate))) {
    if (next.fromDate > last.toDate && next.fromDate <= last.backOn) {
      chain.push(next);
      last = next;
    }
  }
  return { backOn: last.backOn, chain };
}

/** The first day after `date` that is not a day off. */
export function nextWorkingDay(date: string, isOff: (date: string) => boolean): string {
  let next = addDays(date, 1);
  for (let i = 0; i < 30 && isOff(next); i += 1) next = addDays(next, 1);
  return next;
}

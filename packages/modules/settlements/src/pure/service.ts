import { addDays } from '@solarhr/rules';

/*
 * Continuous service (review of WP-37). A person may hold several employment rows: a seat move
 * (WP-55: the earlier row ends the day before the next starts, later also linked) continues the
 * service; a rehire after a gap starts a new one. Service runs from the first row of the unbroken
 * chain that ends in the anchor employment; rows that never started by the date do not count. A
 * recorded date of joining inside the chain wins (it is the people module's own record); one before
 * the chain (copied from an earlier stint) is ignored.
 */

export interface EmploymentSpan {
  id: string;
  start: string;
  end: string | null;
  /** WP-55's link to the row that continues this one, when that column exists. */
  continuedBy?: string | null;
  /**
   * The row's own start (in this seat since), when `start` was taken back to the first seat of the
   * same employment by a seat move. A recorded date of joining is accepted up to it, as it was
   * before the seats were folded together; without a move it equals `start`.
   */
  seatStart?: string;
}

export interface ServiceStart {
  start: string;
  /** The employment rows the service is made of (anchor last). */
  chain: string[];
}

export function continuousServiceStart(
  rows: readonly EmploymentSpan[],
  anchorId: string,
  asOf: string,
  dateOfJoining: string | null,
): ServiceStart | null {
  const usable = rows.filter((r) => r.start <= asOf && (r.end === null || r.end >= r.start));
  const anchor = usable.find((r) => r.id === anchorId);
  if (!anchor) return null;
  const chain = [anchor];
  let head = anchor;
  for (;;) {
    const before = usable.find(
      (r) =>
        !chain.includes(r) &&
        (r.continuedBy === head.id || (r.end !== null && addDays(r.end, 1) === head.start)),
    );
    if (!before) break;
    chain.unshift(before);
    head = before;
  }
  const chainStart = head.start;
  // The date of joining's own bound: the anchor's seat start, not its (folded) service start.
  const upTo = anchor.seatStart ?? anchor.start;
  const start =
    dateOfJoining && dateOfJoining >= chainStart && dateOfJoining <= upTo
      ? dateOfJoining
      : chainStart;
  return { start, chain: chain.map((r) => r.id) };
}

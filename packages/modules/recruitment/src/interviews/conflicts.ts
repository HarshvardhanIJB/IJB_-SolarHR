/*
 * Panel conflicts: a person cannot sit in two interviews at once, and a candidate cannot attend
 * two. Pure; the service feeds it the other interviews around the proposed slot.
 */

export interface Slot {
  startsAt: Date;
  endsAt: Date;
}

/** Back-to-back slots (one ends when the next starts) do not overlap. */
export const overlaps = (a: Slot, b: Slot): boolean =>
  a.startsAt.getTime() < b.endsAt.getTime() && b.startsAt.getTime() < a.endsAt.getTime();

export interface BusyEntry extends Slot {
  interviewId: string;
  /** Panel member the entry is about; null for the candidate's own interviews. */
  userId: string | null;
}

export interface Conflict {
  interviewId: string;
  userId: string | null;
  startsAt: Date;
  endsAt: Date;
}

/** The entries that overlap the proposed slot, leaving out the interview being moved. */
export function findConflicts(
  proposed: Slot,
  busy: readonly BusyEntry[],
  options: { ignoreInterviewId?: string } = {},
): Conflict[] {
  return busy
    .filter((entry) => entry.interviewId !== options.ignoreInterviewId && overlaps(proposed, entry))
    .map(({ interviewId, userId, startsAt, endsAt }) => ({ interviewId, userId, startsAt, endsAt }))
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

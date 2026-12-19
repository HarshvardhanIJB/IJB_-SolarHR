export interface EndedEmployment {
  personId: string;
  /** The last day in the seat. */
  endDate: string;
  /** Set when the person moved to another seat and carried on: they did not leave. */
  continuedByEmploymentId: string | null;
}

/**
 * The person a replacement requisition replaces: the one who held the seat last. The date says when
 * they LEFT; a holder who moved to another seat has no leaving date (they are still with the
 * company), so a replacement never writes "left" for them.
 */
export function previousHolderOf(
  rows: readonly EndedEmployment[],
): { personId: string; leftOn: string | null } | null {
  const last = [...rows].sort((a, b) => b.endDate.localeCompare(a.endDate))[0];
  if (!last) return null;
  return { personId: last.personId, leftOn: last.continuedByEmploymentId ? null : last.endDate };
}

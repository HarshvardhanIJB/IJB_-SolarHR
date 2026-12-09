/**
 * Whether a seat is held for a move into it that takes effect on `from`. A move has no end date, so
 * the seat is held when anyone's time in it reaches `from` or later:
 * - the holder with no last day;
 * - someone whose last day there is `from` or after, a leaver or a mover alike (who moved out on
 *   1 June still sat there up to 31 May, so a move dated 20 May would seat two people);
 * - a joiner who starts later (whatever their start, the move would run into them).
 * It is free only when every stay in it ended before `from`. The database refuses the same overlap
 * (`employments_no_overlap`).
 */
export const seatHeldFrom = (stays: readonly { endDate: string | null }[], from: string): boolean =>
  stays.some((stay) => stay.endDate === null || stay.endDate >= from);

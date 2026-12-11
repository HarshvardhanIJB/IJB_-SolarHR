/*
 * The clearance checklist (OFF-03). The items come from the policy pack; the assets item is the
 * state of the asset register's own exit clearance for the person, never a tick box here.
 */

export type ItemStatus = 'pending' | 'cleared' | 'not_cleared';

export interface AssetsState {
  /** Items still held. */
  outstanding: number;
  /** The person's latest asset clearance, if any. */
  clearanceStatus: 'draft' | 'pending' | 'approved' | null;
}

/** Cleared when nothing is held any more (an approved clearance closes every holding). */
export const assetsCleared = (a: AssetsState): boolean =>
  a.outstanding === 0 && a.clearanceStatus !== 'pending';

export interface ClearanceState {
  complete: boolean;
  /** Items nobody has signed off yet (the assets item counted when not cleared). */
  pending: number;
  /** Items signed off as not cleared, with a note. */
  notCleared: number;
}

export function clearanceState(
  items: readonly { status: ItemStatus }[],
  assets: AssetsState,
): ClearanceState {
  const pending =
    items.filter((i) => i.status === 'pending').length + (assetsCleared(assets) ? 0 : 1);
  const notCleared = items.filter((i) => i.status === 'not_cleared').length;
  return { complete: pending === 0 && notCleared === 0, pending, notCleared };
}

/** The settlement waits on clearance while anything is open and nobody recorded an override. */
export const waitingOnClearance = (state: ClearanceState, overridden: boolean): boolean =>
  !state.complete && !overridden;

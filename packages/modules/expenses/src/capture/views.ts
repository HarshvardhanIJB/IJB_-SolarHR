import type { ScopedSession } from '@solarhr/core';
import { CLAIM_ENTITY, EMERGENCY_ENTITY } from '../constants';
import { corrections, type Correction, type Proposed } from '../pure/reading';
import { proposedOf, readsOf, type ReadRow } from '../reader/service';
import type { ClaimRow } from '../trail';
import { maySeeLocation } from './access';
import { capturesOf, locationView, type CaptureRow, type LocationView } from './capture';

/*
 * What a screen is shown of a bill's photo: what was read from it and what the person changed, and,
 * only to those allowed, where and when it was captured.
 */

export interface ReadingView {
  state: ReadRow['state'];
  errorCode: string | null;
  proposed: Proposed;
  confirmed: boolean;
  /** What the person changed from what was filled in, once confirmed. */
  corrections: Correction[];
}

export interface BillPhotoView {
  captureId: string;
  mediaType: string;
  reading: ReadingView | null;
  /** Null when the viewer may not see where the bill was captured. */
  location: LocationView | null;
}

export function readingView(read: ReadRow | undefined): ReadingView | null {
  if (!read) return null;
  const proposed = proposedOf(read);
  return {
    state: read.state,
    errorCode: read.errorCode,
    proposed,
    confirmed: read.confirmedAt !== null,
    corrections: read.confirmed ? corrections(proposed, read.confirmed) : [],
  };
}

export async function photoView(
  s: ScopedSession,
  claim: ClaimRow,
  capture: CaptureRow,
  read: ReadRow | undefined,
): Promise<BillPhotoView> {
  const allowed = await maySeeLocation(s, {
    capturedBy: capture.capturedBy,
    personId: capture.personId,
    claimantUserId: claim.claimantUserId,
    approvals: { entityTypes: [CLAIM_ENTITY, EMERGENCY_ENTITY], entityId: claim.id },
  });
  return {
    captureId: capture.id,
    mediaType: capture.mediaType,
    reading: readingView(read),
    location: allowed ? await locationView(s, capture, claim.tripId) : null,
  };
}

/** By bill id, for the bills of one claim that have a captured file. */
export async function photoViews(
  s: ScopedSession,
  claim: ClaimRow,
  billIds: readonly string[],
): Promise<Map<string, BillPhotoView>> {
  const captures = await capturesOf(s, billIds);
  const reads = await readsOf(
    s,
    [...captures.values()].map((c) => c.id),
  );
  const out = new Map<string, BillPhotoView>();
  for (const [billId, capture] of captures) {
    const read = capture.replaced ? undefined : reads.get(capture.id);
    out.set(billId, await photoView(s, claim, capture, read));
  }
  return out;
}

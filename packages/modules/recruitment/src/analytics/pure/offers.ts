import { inPeriod, share, type ApplicationFact, type OfferFact, type Period } from './model';

/*
 * Offer acceptance (REC-14): accepted ÷ (accepted + declined + lapsed), by the day of each decision.
 *
 * A decision belongs to a version that was sent, and is never taken back by what happens later: a
 * version that expired unanswered is a lapse even if the offer is then re-issued, or a new draft is
 * withdrawn unsent. So one offer can count a lapse on one day and an acceptance on a later one. A
 * version replaced by a newer sent one without a decision (the candidate asked for changes) counts
 * nothing. Only the newest sent version can still be open, or be withdrawn by the company before an
 * answer, which is shown and left out of the rate. Withdrawn after acceptance stays accepted, and
 * so does one whose person did not join: that is counted again, as its own outcome, on the day it
 * was recorded, and left out of the rate.
 */

export const OFFER_OUTCOMES = [
  'accepted',
  'declined',
  'lapsed',
  'withdrawn',
  'did_not_join',
] as const;
export type OfferOutcome = (typeof OFFER_OUTCOMES)[number];

export interface OfferDecision {
  outcome: OfferOutcome;
  on: string;
  /** The version it was made on (0 when no sent version is on record). */
  versionNo: number;
}

/** What the offer records say, days already in the organisation's time zone. */
export interface OfferRecords {
  state: string;
  acceptedVersionId: string | null;
  /** The day of the candidate's last answer (or of the expiry). */
  respondedOn: string | null;
  /** The day of the first send, whichever version. */
  sentOn: string | null;
  withdrawnOn: string | null;
  /** The day the person was recorded as not joining. */
  didNotJoinOn?: string | null;
  /** The versions that were sent. */
  versions: { id: string; versionNo: number; validUntil: string }[];
  /** Versions the offer history says expired. */
  expiredVersionIds: readonly string[];
}

export function offerFactOf(records: OfferRecords): OfferFact {
  const { state, acceptedVersionId, respondedOn } = records;
  const versions = [...records.versions].sort((a, b) => a.versionNo - b.versionNo);
  const newest = versions.at(-1);
  const decisions: OfferDecision[] = [];
  const decided = new Set<string>();
  for (const version of versions) {
    if (records.expiredVersionIds.includes(version.id)) {
      // An offer lapses the day its validity ends, however late the sweep notices.
      decisions.push({ outcome: 'lapsed', on: version.validUntil, versionNo: version.versionNo });
      decided.add(version.id);
    }
  }
  if (acceptedVersionId && respondedOn) {
    const version = versions.find((v) => v.id === acceptedVersionId);
    decisions.push({ outcome: 'accepted', on: respondedOn, versionNo: version?.versionNo ?? 0 });
    decided.add(acceptedVersionId);
  }
  if (state === 'did_not_join' && records.didNotJoinOn) {
    const version = versions.find((v) => v.id === acceptedVersionId);
    decisions.push({
      outcome: 'did_not_join',
      on: records.didNotJoinOn,
      versionNo: version?.versionNo ?? 0,
    });
  }
  // Nothing follows a decline, so it is the newest version's and the offer's last answer.
  if (state === 'declined' && respondedOn) {
    decisions.push({ outcome: 'declined', on: respondedOn, versionNo: newest?.versionNo ?? 0 });
    if (newest) decided.add(newest.id);
  }
  const unanswered = newest !== undefined && !decided.has(newest.id);
  if (unanswered && state === 'withdrawn' && records.withdrawnOn) {
    decisions.push({
      outcome: 'withdrawn',
      on: records.withdrawnOn,
      versionNo: newest.versionNo,
    });
  }
  decisions.sort((a, b) => a.versionNo - b.versionNo);
  return {
    state,
    sentOn: records.sentOn,
    acceptedOn: acceptedVersionId ? respondedOn : null,
    decisions,
    open: unanswered && state !== 'withdrawn',
  };
}

/** Where an offer stands: its newest sent version's outcome, or waiting; null if never sent. */
export function latestOutcome(offer: OfferFact): OfferOutcome | 'open' | null {
  if (offer.open) return 'open';
  return offer.decisions.at(-1)?.outcome ?? null;
}

export interface Decided {
  applicationId: string;
  on: string;
  versionNo: number;
}

export interface AcceptanceMeasure {
  rate: number | null;
  /** The decisions of the period, by outcome. */
  accepted: Decided[];
  declined: Decided[];
  lapsed: Decided[];
  withdrawn: Decided[];
  did_not_join: Decided[];
}

export function offerAcceptance(
  applications: readonly ApplicationFact[],
  period: Period,
): AcceptanceMeasure {
  const by: Record<OfferOutcome, Decided[]> = {
    accepted: [],
    declined: [],
    lapsed: [],
    withdrawn: [],
    did_not_join: [],
  };
  for (const application of applications) {
    for (const { outcome, on, versionNo } of application.offer?.decisions ?? []) {
      if (inPeriod(on, period)) {
        by[outcome].push({ applicationId: application.id, on, versionNo });
      }
    }
  }
  const byCandidate = by.accepted.length + by.declined.length + by.lapsed.length;
  return { rate: share(by.accepted.length, byCandidate), ...by };
}

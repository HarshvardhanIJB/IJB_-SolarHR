import { inPeriod, share, type ApplicationFact, type OfferFact, type Period } from './model';

/*
 * Offer acceptance (REC-14): accepted ÷ (accepted + declined + lapsed), by the day each offer was
 * decided. An offer withdrawn by the company before an answer is shown and left out of the rate;
 * one withdrawn after acceptance stays accepted, one withdrawn after it lapsed stays lapsed. An
 * offer with no answer yet is not counted.
 */

export const OFFER_OUTCOMES = ['accepted', 'declined', 'lapsed', 'withdrawn'] as const;
export type OfferOutcome = (typeof OFFER_OUTCOMES)[number];

export function outcomeOf(offer: OfferFact): { outcome: OfferOutcome; on: string } | null {
  if (offer.acceptedOn) return { outcome: 'accepted', on: offer.acceptedOn };
  if (offer.state === 'declined' && offer.declinedOn) {
    return { outcome: 'declined', on: offer.declinedOn };
  }
  // Still lapsed when the company withdraws it afterwards: the candidate never answered in time.
  if (offer.lapsedOn && (offer.state === 'expired' || offer.state === 'withdrawn')) {
    return { outcome: 'lapsed', on: offer.lapsedOn };
  }
  if (offer.state === 'withdrawn' && offer.sentOn && offer.withdrawnOn) {
    return { outcome: 'withdrawn', on: offer.withdrawnOn };
  }
  return null;
}

export interface AcceptanceMeasure {
  rate: number | null;
  /** Application ids by outcome. */
  accepted: string[];
  declined: string[];
  lapsed: string[];
  withdrawn: string[];
}

export function offerAcceptance(
  applications: readonly ApplicationFact[],
  period: Period,
): AcceptanceMeasure {
  const by: Record<OfferOutcome, string[]> = {
    accepted: [],
    declined: [],
    lapsed: [],
    withdrawn: [],
  };
  for (const application of applications) {
    const decided = application.offer ? outcomeOf(application.offer) : null;
    if (decided && inPeriod(decided.on, period)) by[decided.outcome].push(application.id);
  }
  const decidedByCandidate = by.accepted.length + by.declined.length + by.lapsed.length;
  return { rate: share(by.accepted.length, decidedByCandidate), ...by };
}

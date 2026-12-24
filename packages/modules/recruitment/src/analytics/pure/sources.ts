import { groupBy, inPeriod, type ApplicationFact, type Period } from './model';
import { offerAcceptance, type AcceptanceMeasure } from './offers';

/*
 * Source quality (REC-14). Each column is counted by its own event day: applications by the day
 * received, interviews by the first interview, offers by the day first sent, joiners by the joining
 * day, acceptance by the decision day. So a column can be larger than the one before it.
 */

export interface SourceMeasure {
  sourceId: string;
  applications: string[];
  interviews: string[];
  offers: string[];
  joiners: string[];
  acceptance: AcceptanceMeasure;
}

export function sourceQuality(
  applications: readonly ApplicationFact[],
  period: Period,
): SourceMeasure[] {
  const ids = (items: readonly ApplicationFact[], on: (a: ApplicationFact) => string | null) =>
    items.filter((a) => inPeriod(on(a), period)).map((a) => a.id);
  return [...groupBy(applications, (a) => a.sourceId)]
    .map(([sourceId, items]) => ({
      sourceId,
      applications: ids(items, (a) => a.receivedOn),
      interviews: ids(items, (a) => a.firstInterviewOn),
      offers: ids(items, (a) => a.offer?.sentOn ?? null),
      joiners: ids(items, (a) => a.joining?.joinedOn ?? null),
      acceptance: offerAcceptance(items, period),
    }))
    .filter(
      (m) =>
        m.applications.length +
          m.interviews.length +
          m.offers.length +
          m.joiners.length +
          m.acceptance.accepted.length +
          m.acceptance.declined.length +
          m.acceptance.lapsed.length +
          m.acceptance.withdrawn.length >
        0,
    )
    .sort(
      (a, b) =>
        b.applications.length - a.applications.length || a.sourceId.localeCompare(b.sourceId),
    );
}

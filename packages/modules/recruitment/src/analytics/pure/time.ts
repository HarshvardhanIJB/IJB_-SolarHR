import {
  daysBetween,
  groupBy,
  inPeriod,
  median,
  type ApplicationFact,
  type HoldSpan,
  type Period,
  type RequisitionFact,
} from './model';

/*
 * Time to fill and time to join (REC-14), per requisition (one seat, one opening).
 *
 * A requisition is filled by a person who joined, or else by the earliest accepted offer that still
 * stands: not withdrawn, and not marked "did not join". A cancelled or closed requisition is never
 * counted unless the person actually joined. There is no reopening: a seat hired again is a new
 * requisition; an acceptance that falls through leaves the first requisition's clock running.
 */

const ENDED_WITHOUT_HIRE = ['cancelled', 'closed'];

export interface Hire {
  requisitionId: string;
  applicationId: string;
  /** The day of the acceptance that filled the seat. */
  acceptedOn: string;
  joinedOn: string | null;
}

export function hireOf(
  requisition: RequisitionFact,
  applications: readonly ApplicationFact[],
): Hire | null {
  const hire = (a: ApplicationFact, acceptedOn: string): Hire => ({
    requisitionId: requisition.id,
    applicationId: a.id,
    acceptedOn,
    joinedOn: a.joining?.joinedOn ?? null,
  });
  const first = (days: { a: ApplicationFact; on: string }[]) =>
    days.sort((x, y) => x.on.localeCompare(y.on) || x.a.id.localeCompare(y.a.id))[0];

  const joined = first(
    applications.flatMap((a) => (a.joining?.joinedOn ? [{ a, on: a.joining.joinedOn }] : [])),
  );
  if (joined) return hire(joined.a, joined.a.offer?.acceptedOn ?? joined.on);

  if (ENDED_WITHOUT_HIRE.includes(requisition.state)) return null;
  const accepted = first(
    applications.flatMap((a) =>
      a.offer?.acceptedOn &&
      a.offer.state !== 'withdrawn' &&
      a.offer.state !== 'did_not_join' &&
      !a.joining?.didNotJoin
        ? [{ a, on: a.offer.acceptedOn }]
        : [],
    ),
  );
  return accepted ? hire(accepted.a, accepted.on) : null;
}

/** Days of the holds that fall between two days: the clock does not run while on hold. */
export function heldDays(holds: readonly HoldSpan[], from: string, to: string): number {
  return holds.reduce((total, hold) => {
    const start = hold.from > from ? hold.from : from;
    const end = hold.to !== null && hold.to < to ? hold.to : to;
    return total + Math.max(0, daysBetween(start, end));
  }, 0);
}

export interface TimeRow {
  requisitionId: string;
  applicationId: string;
  approvedOn: string;
  /** The acceptance (time to fill) or joining (time to join) day. */
  endedOn: string;
  heldDays: number;
  days: number;
}

export interface TimeMeasure {
  medianDays: number | null;
  rows: TimeRow[];
}

function measure(
  requisitions: readonly RequisitionFact[],
  applications: readonly ApplicationFact[],
  period: Period,
  endOf: (hire: Hire) => string | null,
): TimeMeasure {
  const byRequisition = groupBy(applications, (a) => a.requisitionId);
  const rows: TimeRow[] = [];
  for (const requisition of requisitions) {
    const { approvedOn } = requisition;
    if (approvedOn === null) continue;
    const hire = hireOf(requisition, byRequisition.get(requisition.id) ?? []);
    const endedOn = hire ? endOf(hire) : null;
    if (!hire || !inPeriod(endedOn, period)) continue;
    const held = heldDays(requisition.holds, approvedOn, endedOn);
    rows.push({
      requisitionId: requisition.id,
      applicationId: hire.applicationId,
      approvedOn,
      endedOn,
      heldDays: held,
      days: Math.max(0, daysBetween(approvedOn, endedOn) - held),
    });
  }
  rows.sort((a, b) => b.endedOn.localeCompare(a.endedOn));
  return { medianDays: median(rows.map((r) => r.days)), rows };
}

/** Approval to the accepted offer; the period is the acceptance day. */
export const timeToFill = (
  requisitions: readonly RequisitionFact[],
  applications: readonly ApplicationFact[],
  period: Period,
) => measure(requisitions, applications, period, (hire) => hire.acceptedOn);

/** Approval to the joining day; the period is the joining day. */
export const timeToJoin = (
  requisitions: readonly RequisitionFact[],
  applications: readonly ApplicationFact[],
  period: Period,
) => measure(requisitions, applications, period, (hire) => hire.joinedOn);

import { daysBetween, inPeriod, median, share, type ApplicationFact, type Period } from './model';

/*
 * Stage conversion and days in stage (REC-14), from the pipeline's stage history, by stage kind.
 *
 * An application "reaches" the furthest kind it was ever moved to; skipped kinds count as passed,
 * so moving someone back changes nothing, and a rejected application that is revived counts once.
 * It enters a kind on the day it first reached it or passed it. Days in a stage add up every visit;
 * the median is over applications that have left the stage. One person on two requisitions is two
 * applications.
 */

export const FUNNEL = ['new', 'screening', 'interview', 'offer', 'hired'] as const;
export type FunnelKind = (typeof FUNNEL)[number];

export interface Journey {
  applicationId: string;
  /** The furthest funnel position ever reached (index into FUNNEL). */
  furthest: number;
  /** The day each funnel position up to `furthest` was first reached. */
  reachedOn: string[];
  /** The kind the application is in now. */
  current: string;
  /** Days of the finished visits to each kind. */
  days: Map<string, number>;
}

export function journeyOf(application: ApplicationFact): Journey {
  const steps = [...application.steps].sort((a, b) => a.at - b.at);
  const reachedOn = [application.receivedOn];
  const days = new Map<string, number>();
  let current = 'new';
  let since = application.receivedOn;
  const reach = (kind: string, on: string) => {
    const position = (FUNNEL as readonly string[]).indexOf(kind);
    while (reachedOn.length <= position) reachedOn.push(on);
  };
  for (const step of steps) {
    reach(step.kind, step.on);
    if (step.kind === current) continue;
    days.set(current, (days.get(current) ?? 0) + Math.max(0, daysBetween(since, step.on)));
    current = step.kind;
    since = step.on;
  }
  // A person who joined was hired, whatever the board says.
  const joinedOn = application.joining?.joinedOn;
  if (joinedOn) reach('hired', joinedOn);
  return {
    applicationId: application.id,
    furthest: reachedOn.length - 1,
    reachedOn,
    current,
    days,
  };
}

export interface StageMeasure {
  kind: FunnelKind;
  /** Applications that entered this stage in the period. */
  entered: string[];
  /** Of those, the ones that went further (empty for the last stage). */
  advanced: string[];
  conversion: number | null;
  medianDays: number | null;
  /** The applications the median is over, with their days in this stage. */
  measured: { applicationId: string; days: number }[];
}

export function stageConversion(
  applications: readonly ApplicationFact[],
  period: Period,
): StageMeasure[] {
  const journeys = applications.map(journeyOf);
  return FUNNEL.map((kind, position) => {
    const last = position === FUNNEL.length - 1;
    const entered = journeys.filter((j) => inPeriod(j.reachedOn[position] ?? null, period));
    const advanced = last ? [] : entered.filter((j) => j.furthest > position);
    const measured = last
      ? []
      : entered
          .filter((j) => j.days.has(kind) && j.current !== kind)
          .map((j) => ({ applicationId: j.applicationId, days: j.days.get(kind)! }));
    return {
      kind,
      entered: entered.map((j) => j.applicationId),
      advanced: advanced.map((j) => j.applicationId),
      conversion: last ? null : share(advanced.length, entered.length),
      medianDays: median(measured.map((m) => m.days)),
      measured,
    };
  });
}

export interface HireShare {
  /** Applications received in the period. */
  received: string[];
  /** Of those, the ones that have reached Hired. */
  hired: string[];
  rate: number | null;
}

/** The overview's one figure: of the applications received in the period, how many were hired. */
export function applicationToHire(
  applications: readonly ApplicationFact[],
  period: Period,
): HireShare {
  const received = applications.filter((a) => inPeriod(a.receivedOn, period));
  const hired = received.filter((a) => journeyOf(a).furthest === FUNNEL.length - 1);
  return {
    received: received.map((a) => a.id),
    hired: hired.map((a) => a.id),
    rate: share(hired.length, received.length),
  };
}

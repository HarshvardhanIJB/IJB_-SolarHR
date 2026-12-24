import {
  applicationToHire,
  journeyOf,
  stageConversion,
  FUNNEL,
  type FunnelKind,
} from './conversion';
import { costPerHire } from './cost';
import type { ApplicationFact, CostFact, Period, RequisitionFact } from './model';
import { offerAcceptance, outcomeOf, type OfferOutcome } from './offers';
import { sourceQuality, type SourceMeasure } from './sources';
import { timeToFill, timeToJoin, type TimeMeasure } from './time';

/*
 * The whole screen, computed once from the facts a viewer may see: the figures, and for each one the
 * ids behind it. A list is only ever these ids, so it shows exactly the rows counted. JSON-safe
 * (money as strings of paise), with no phone number or e-mail anywhere.
 */

export interface RequisitionInfo {
  number: string;
  title: string;
  departmentId: string;
  department: string;
}

export interface ApplicationInfo {
  number: string;
  /** Null when the viewer may not read the application itself. */
  name: string | null;
  candidateId: string | null;
  requisitionId: string;
  source: string;
  receivedOn: string;
  /** The stage kind it is in now. */
  stage: string;
  offer: OfferOutcome | 'open' | null;
  joinedOn: string | null;
}

export interface ReportFacts {
  requisitions: (RequisitionFact & RequisitionInfo)[];
  applications: (ApplicationFact & {
    number: string;
    name: string | null;
    candidateId: string | null;
    source: string;
  })[];
  costs: CostFact[];
}

export interface HiringReport {
  period: Period;
  timeToFill: TimeMeasure;
  timeToJoin: TimeMeasure;
  toHire: ReturnType<typeof applicationToHire>;
  conversion: ReturnType<typeof stageConversion>;
  sources: (SourceMeasure & { name: string })[];
  acceptance: ReturnType<typeof offerAcceptance>;
  cost: {
    perHirePaise: string | null;
    totalPaise: string;
    withoutCost: number;
    byKind: { kind: string; totalPaise: string }[];
    rows: {
      requisitionId: string;
      applicationId: string;
      filledOn: string;
      costPaise: string;
      entries: number;
      byKind: Record<string, string>;
    }[];
  };
  requisitions: Record<string, RequisitionInfo>;
  applications: Record<string, ApplicationInfo>;
}

export function buildReport(facts: ReportFacts, period: Period): HiringReport {
  const { requisitions, applications, costs } = facts;
  const fill = timeToFill(requisitions, applications, period);
  const cost = costPerHire(fill.rows, costs);
  const sourceNames = new Map(applications.map((a) => [a.sourceId, a.source]));
  return {
    period,
    timeToFill: fill,
    timeToJoin: timeToJoin(requisitions, applications, period),
    toHire: applicationToHire(applications, period),
    conversion: stageConversion(applications, period),
    sources: sourceQuality(applications, period).map((s) => ({
      ...s,
      name: sourceNames.get(s.sourceId) ?? '',
    })),
    acceptance: offerAcceptance(applications, period),
    cost: {
      perHirePaise: cost.perHirePaise?.toString() ?? null,
      totalPaise: cost.totalPaise.toString(),
      withoutCost: cost.withoutCost,
      byKind: cost.byKind.map((k) => ({ kind: k.kind, totalPaise: k.totalPaise.toString() })),
      rows: cost.rows.map((r) => ({
        ...r,
        costPaise: r.costPaise.toString(),
        byKind: Object.fromEntries(Object.entries(r.byKind).map(([k, v]) => [k, v.toString()])),
      })),
    },
    requisitions: Object.fromEntries(
      requisitions.map((r) => [
        r.id,
        {
          number: r.number,
          title: r.title,
          departmentId: r.departmentId,
          department: r.department,
        },
      ]),
    ),
    applications: Object.fromEntries(
      applications.map((a) => [
        a.id,
        {
          number: a.number,
          name: a.name,
          candidateId: a.candidateId,
          requisitionId: a.requisitionId,
          source: a.source,
          receivedOn: a.receivedOn,
          stage: journeyOf(a).current,
          offer: a.offer ? (outcomeOf(a.offer)?.outcome ?? (a.offer.sentOn ? 'open' : null)) : null,
          joinedOn: a.joining?.joinedOn ?? null,
        },
      ]),
    ),
  };
}

// ------------------------------------------------------------------------------------------ lists

export type ListPick =
  | 'timeToFill'
  /** One department's part of the figure. */
  | `timeToFill:${string}`
  | 'timeToJoin'
  | 'hired:received'
  | 'hired:hired'
  | `stage:${FunnelKind}:${'entered' | 'advanced' | 'measured'}`
  | `source:${string}:${'applications' | 'interviews' | 'offers' | 'joiners' | 'accepted' | 'decided'}`
  | `acceptance:${OfferOutcome | 'decided'}`
  | 'cost'
  /** Hires with a cost of this kind, or `none` for those with no cost recorded. */
  | `cost:${string}`;

export type ReportList =
  | { type: 'requisitions'; rows: TimeMeasure['rows'] }
  | { type: 'applications'; rows: { applicationId: string; days: number | null }[] }
  | { type: 'costs'; rows: HiringReport['cost']['rows'] };

const STAGE_PARTS = ['entered', 'advanced', 'measured'] as const;

/** The rows behind one figure, or null when the pick names no figure of this report. */
export function listOf(report: HiringReport, pick: string): ReportList | null {
  const people = (ids: readonly string[]): ReportList => ({
    type: 'applications',
    rows: ids.map((applicationId) => ({ applicationId, days: null })),
  });
  const [head, second, third] = pick.split(':');
  if (head === 'timeToFill' || head === 'timeToJoin') {
    const rows = report[head].rows;
    return {
      type: 'requisitions',
      rows: second
        ? rows.filter((r) => report.requisitions[r.requisitionId]?.departmentId === second)
        : rows,
    };
  }
  if (head === 'cost') {
    if (!second) return { type: 'costs', rows: report.cost.rows };
    if (second === 'none') {
      return { type: 'costs', rows: report.cost.rows.filter((r) => r.entries === 0) };
    }
    // Each row carries this kind's amount only, so the list adds up to the figure.
    return {
      type: 'costs',
      rows: report.cost.rows.flatMap((r) => {
        const costPaise = r.byKind[second];
        return costPaise === undefined ? [] : [{ ...r, costPaise }];
      }),
    };
  }
  if (head === 'hired') {
    if (second === 'received') return people(report.toHire.received);
    return second === 'hired' ? people(report.toHire.hired) : null;
  }
  if (head === 'stage') {
    const stage = report.conversion.find((s) => s.kind === second);
    const part = STAGE_PARTS.find((p) => p === third);
    if (!stage || !part || !(FUNNEL as readonly string[]).includes(stage.kind)) return null;
    return part === 'measured'
      ? { type: 'applications', rows: stage.measured }
      : people(stage[part]);
  }
  const decided = (a: HiringReport['acceptance']) => [...a.accepted, ...a.declined, ...a.lapsed];
  if (head === 'acceptance') {
    if (second === 'decided') return people(decided(report.acceptance));
    if (
      second === 'accepted' ||
      second === 'declined' ||
      second === 'lapsed' ||
      second === 'withdrawn'
    ) {
      return people(report.acceptance[second]);
    }
    return null;
  }
  if (head === 'source') {
    const source = report.sources.find((s) => s.sourceId === second);
    if (!source) return null;
    if (third === 'accepted') return people(source.acceptance.accepted);
    if (third === 'decided') return people(decided(source.acceptance));
    if (
      third === 'applications' ||
      third === 'interviews' ||
      third === 'offers' ||
      third === 'joiners'
    ) {
      return people(source[third]);
    }
  }
  return null;
}

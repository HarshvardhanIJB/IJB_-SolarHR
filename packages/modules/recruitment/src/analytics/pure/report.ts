import {
  applicationToHire,
  journeyOf,
  stageConversion,
  FUNNEL,
  type FunnelKind,
} from './conversion';
import { costPerHire } from './cost';
import {
  median,
  type ApplicationFact,
  type CostFact,
  type Period,
  type RequisitionFact,
} from './model';
import { latestOutcome, offerAcceptance, type Decided, type OfferOutcome } from './offers';
import { sourceQuality, type SourceMeasure } from './sources';
import { timeToFill, timeToJoin, type TimeMeasure } from './time';

/*
 * The screen, computed once from the facts a viewer may see: each figure with the ids behind it.
 * The browser is sent the figures only (`summarize`); a list is asked for by the figure's name and
 * is those same ids (`listOf`), so it shows exactly the rows counted.
 */

export interface RequisitionInfo {
  number: string;
  title: string;
  departmentId: string;
  department: string;
}

export interface ApplicationInfo {
  number: string;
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
  applications: (ApplicationFact & { number: string; source: string })[];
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
          requisitionId: a.requisitionId,
          source: a.source,
          receivedOn: a.receivedOn,
          stage: journeyOf(a).current,
          offer: a.offer ? latestOutcome(a.offer) : null,
          joinedOn: a.joining?.joinedOn ?? null,
        },
      ]),
    ),
  };
}

// --------------------------------------------------------------------------------------- figures

/** Figures only: counts, medians and money. No record, no name; its size does not grow with rows. */
export interface HiringSummary {
  period: Period;
  timeToFill: {
    medianDays: number | null;
    count: number;
    byDepartment: { id: string; name: string; count: number; medianDays: number }[];
  };
  timeToJoin: { medianDays: number | null; count: number };
  toHire: { received: number; hired: number; rate: number | null };
  conversion: {
    kind: FunnelKind;
    entered: number;
    advanced: number;
    measured: number;
    conversion: number | null;
    medianDays: number | null;
  }[];
  sources: {
    sourceId: string;
    name: string;
    applications: number;
    interviews: number;
    offers: number;
    joiners: number;
    decided: number;
    rate: number | null;
  }[];
  acceptance: {
    rate: number | null;
    accepted: number;
    declined: number;
    lapsed: number;
    withdrawn: number;
    did_not_join: number;
  };
  cost: {
    perHirePaise: string | null;
    totalPaise: string;
    hires: number;
    withoutCost: number;
    byKind: { kind: string; totalPaise: string }[];
  };
}

const decidedByCandidate = (a: HiringReport['acceptance']): Decided[] => [
  ...a.accepted,
  ...a.declined,
  ...a.lapsed,
];

function byDepartment(report: HiringReport): HiringSummary['timeToFill']['byDepartment'] {
  const groups = new Map<string, { name: string; days: number[] }>();
  for (const row of report.timeToFill.rows) {
    const { departmentId, department } = report.requisitions[row.requisitionId]!;
    const group = groups.get(departmentId) ?? { name: department, days: [] };
    groups.set(departmentId, group);
    group.days.push(row.days);
  }
  return [...groups]
    .map(([id, g]) => ({ id, name: g.name, count: g.days.length, medianDays: median(g.days)! }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function summarize(report: HiringReport): HiringSummary {
  const { acceptance, cost, toHire } = report;
  return {
    period: report.period,
    timeToFill: {
      medianDays: report.timeToFill.medianDays,
      count: report.timeToFill.rows.length,
      byDepartment: byDepartment(report),
    },
    timeToJoin: {
      medianDays: report.timeToJoin.medianDays,
      count: report.timeToJoin.rows.length,
    },
    toHire: { received: toHire.received.length, hired: toHire.hired.length, rate: toHire.rate },
    conversion: report.conversion.map((s) => ({
      kind: s.kind,
      entered: s.entered.length,
      advanced: s.advanced.length,
      measured: s.measured.length,
      conversion: s.conversion,
      medianDays: s.medianDays,
    })),
    sources: report.sources.map((s) => ({
      sourceId: s.sourceId,
      name: s.name,
      applications: s.applications.length,
      interviews: s.interviews.length,
      offers: s.offers.length,
      joiners: s.joiners.length,
      decided: decidedByCandidate(s.acceptance).length,
      rate: s.acceptance.rate,
    })),
    acceptance: {
      rate: acceptance.rate,
      accepted: acceptance.accepted.length,
      declined: acceptance.declined.length,
      lapsed: acceptance.lapsed.length,
      withdrawn: acceptance.withdrawn.length,
      did_not_join: acceptance.did_not_join.length,
    },
    cost: {
      perHirePaise: cost.perHirePaise,
      totalPaise: cost.totalPaise,
      hires: cost.rows.length,
      withoutCost: cost.withoutCost,
      byKind: cost.byKind,
    },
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

export interface ApplicationPick {
  applicationId: string;
  /** Days in the stage, for a list of a median. */
  days: number | null;
  /** The decision counted, for a list of offers. */
  decision?: { outcome: OfferOutcome; on: string; versionNo: number };
}

export type ReportList =
  | { type: 'requisitions'; rows: TimeMeasure['rows'] }
  | { type: 'applications'; rows: ApplicationPick[] }
  | { type: 'costs'; rows: HiringReport['cost']['rows'] };

const STAGE_PARTS = ['entered', 'advanced', 'measured'] as const;

/** The rows behind one figure, or null when the pick names no figure of this report. */
export function listOf(report: HiringReport, pick: string): ReportList | null {
  const people = (ids: readonly string[]): ReportList => ({
    type: 'applications',
    rows: ids.map((applicationId) => ({ applicationId, days: null })),
  });
  const offers = (
    acceptance: HiringReport['acceptance'],
    outcomes: readonly OfferOutcome[],
  ): ReportList => ({
    type: 'applications',
    rows: outcomes.flatMap((outcome) =>
      acceptance[outcome].map(({ applicationId, on, versionNo }) => ({
        applicationId,
        days: null,
        decision: { outcome, on, versionNo },
      })),
    ),
  });
  const DECIDED = ['accepted', 'declined', 'lapsed'] as const;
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
  if (head === 'acceptance') {
    if (second === 'decided') return offers(report.acceptance, DECIDED);
    if (
      second === 'accepted' ||
      second === 'declined' ||
      second === 'lapsed' ||
      second === 'withdrawn' ||
      second === 'did_not_join'
    ) {
      return offers(report.acceptance, [second]);
    }
    return null;
  }
  if (head === 'source') {
    const source = report.sources.find((s) => s.sourceId === second);
    if (!source) return null;
    if (third === 'accepted') return offers(source.acceptance, ['accepted']);
    if (third === 'decided') return offers(source.acceptance, DECIDED);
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

// ------------------------------------------------------------------------------- a page of rows

/** How many rows one page of a list holds. */
export const LIST_PAGE_SIZE = 50;

export interface RequisitionListRow {
  requisitionId: string;
  number: string;
  title: string;
  approvedOn: string;
  endedOn: string;
  heldDays: number;
  days: number;
}

export interface ApplicationListRow {
  /** Unique in a list: an offer can be listed once for each decision. */
  key: string;
  applicationId: string;
  number: string;
  /** Null when the viewer may not read the application itself. */
  name: string | null;
  candidateId: string | null;
  requisition: string;
  source: string;
  receivedOn: string;
  stage: string;
  offer: OfferOutcome | 'open' | null;
  decidedOn: string | null;
  joinedOn: string | null;
  days: number | null;
}

export interface CostListRow {
  requisitionId: string;
  number: string;
  title: string;
  filledOn: string;
  costPaise: string;
}

export type ListRows =
  | { type: 'requisitions'; rows: RequisitionListRow[] }
  | { type: 'applications'; rows: ApplicationListRow[] }
  | { type: 'costs'; rows: CostListRow[] };

export type ListPage = ListRows & { total: number; page: number; pageSize: number };

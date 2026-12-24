import { AccessDeniedError, DomainError, hasPermission, type ScopedSession } from '@solarhr/core';
import { addDays, addMonths, monthStart } from './pure/dates';
import type { ColumnType } from './pure/format';
import { findReport, mayOpen } from './registry';
import { orgToday, runReport, type ReportResult, type RunOptions } from './run';

/*
 * Dashboards (RPT-02). One per role, each a list of numbers over registered reports: a tile is a
 * report, its filters and a count, a sum or one cell, and it links to that report with those
 * filters. So a number is always the size of a list its viewer can open, and a tile whose report
 * the viewer cannot open is not there at all.
 */

export const DASHBOARDS = ['hr', 'director', 'manager', 'payroll'] as const;
export type DashboardKey = (typeof DASHBOARDS)[number];

export const dashboardPermission = (key: DashboardKey) => `reports.dashboard.${key}`;

type Measure =
  | { kind: 'count' }
  | { kind: 'sum'; column: string }
  /** One cell of the row whose `match[0]` column equals `match[1]`. */
  | { kind: 'cell'; column: string; match: readonly [string, string] };

type Filters = (today: string) => Record<string, string>;

export interface TileDef {
  id: string;
  report: string;
  filters?: Filters;
  measure: Measure;
}

export interface ChartDef {
  id: string;
  report: string;
  filters?: Filters;
  /** The column whose values are the categories; `month` cuts a date column to its month. */
  by: string;
  month?: boolean;
  /** Summed column; rows are counted without one. */
  value?: string;
  /** A column whose values become separate series (joined, left). */
  series?: { column: string; values: readonly string[] };
  /** Categories left out (a report's own total row). */
  skip?: readonly string[];
}

export interface DashboardDef {
  tiles: readonly TileDef[];
  charts: readonly ChartDef[];
  /** A place held for a report another package brings; it shows only once registered. */
  slots: readonly { id: string; report: string }[];
}

const thisMonth: Filters = (today) => ({ from: monthStart(today), to: today });
const lastWeek: Filters = (today) => ({ from: addDays(today, -6), to: today });
const onDay: Filters = (today) => ({ from: today, to: today, status: 'approved' });
const lastYear: Filters = (today) => ({
  from: addMonths(monthStart(today), -11),
  to: today,
  by: 'department',
});
const sixMonths: Filters = (today) => ({ from: addMonths(monthStart(today), -5), to: today });
const around =
  (back: number, ahead: number, event: string): Filters =>
  (today) => ({ from: addDays(today, -back), to: addDays(today, ahead), event });

const headcount: TileDef = {
  id: 'headcount',
  report: 'people.headcount',
  measure: { kind: 'count' },
};
const vacancies: TileDef = { id: 'vacancies', report: 'org.vacancies', measure: { kind: 'count' } };
const onLeave: TileDef = {
  id: 'onLeave',
  report: 'leave.requests',
  filters: onDay,
  measure: { kind: 'count' },
};
const exceptions: TileDef = {
  id: 'exceptions',
  report: 'attendance.exceptions',
  filters: lastWeek,
  measure: { kind: 'count' },
};
const dueSoon: TileDef = {
  id: 'dueSoon',
  report: 'statutory.dues',
  filters: () => ({ window: '30' }),
  measure: { kind: 'count' },
};
const overdue: TileDef = {
  id: 'overdue',
  report: 'statutory.dues',
  filters: () => ({ window: 'overdue' }),
  measure: { kind: 'count' },
};
const blocking: TileDef = {
  id: 'blocking',
  report: 'people.records',
  filters: () => ({ show: 'blocking' }),
  measure: { kind: 'count' },
};
const waiting: TileDef = {
  id: 'waiting',
  report: 'approvals.waiting',
  measure: { kind: 'count' },
};
const byDepartment: ChartDef = { id: 'byDepartment', report: 'people.headcount', by: 'department' };
const movement: ChartDef = {
  id: 'movement',
  report: 'attrition.movement',
  filters: sixMonths,
  by: 'date',
  month: true,
  series: { column: 'event', values: ['Joined', 'Left'] },
};
const hiring = { id: 'hiringFunnel', report: 'hiring.funnel' };

export const DASHBOARD_DEFS: Record<DashboardKey, DashboardDef> = {
  hr: {
    tiles: [
      headcount,
      {
        id: 'joiners',
        report: 'attrition.movement',
        filters: (today) => ({ ...thisMonth(today), event: 'joined' }),
        measure: { kind: 'count' },
      },
      {
        id: 'leavers',
        report: 'attrition.movement',
        filters: (today) => ({ ...thisMonth(today), event: 'left' }),
        measure: { kind: 'count' },
      },
      {
        id: 'onNotice',
        report: 'people.headcount',
        filters: () => ({ status: 'on_notice' }),
        measure: { kind: 'count' },
      },
      vacancies,
      exceptions,
      onLeave,
      { id: 'pending', report: 'approvals.pending', measure: { kind: 'count' } },
      waiting,
      {
        id: 'expiring',
        report: 'people.documents_expiring',
        filters: () => ({ within: '60' }),
        measure: { kind: 'count' },
      },
      blocking,
    ],
    charts: [byDepartment, movement],
    slots: [hiring],
  },
  director: {
    tiles: [
      headcount,
      {
        id: 'payrollCost',
        report: 'payroll.cost',
        filters: () => ({ dimension: 'department' }),
        measure: { kind: 'cell', column: 'cost', match: ['group', 'Total'] },
      },
      {
        id: 'attritionRate',
        report: 'attrition.rates',
        filters: lastYear,
        measure: { kind: 'cell', column: 'rate', match: ['group', 'All'] },
      },
      {
        id: 'leaversYear',
        report: 'attrition.rates',
        filters: lastYear,
        measure: { kind: 'cell', column: 'leavers', match: ['group', 'All'] },
      },
      vacancies,
      dueSoon,
      overdue,
      waiting,
    ],
    charts: [
      byDepartment,
      {
        id: 'costByDepartment',
        report: 'payroll.cost',
        filters: () => ({ dimension: 'department' }),
        by: 'group',
        value: 'cost',
        skip: ['Total'],
      },
      {
        id: 'costByEntity',
        report: 'payroll.cost',
        filters: () => ({ dimension: 'entity' }),
        by: 'group',
        value: 'cost',
        skip: ['Total'],
      },
      movement,
    ],
    slots: [hiring],
  },
  manager: {
    tiles: [
      // The team's own list, the manager included.
      { ...headcount, id: 'teamSize' },
      onLeave,
      {
        id: 'leaveAsked',
        report: 'leave.requests',
        filters: () => ({ status: 'pending' }),
        measure: { kind: 'count' },
      },
      exceptions,
      waiting,
      {
        id: 'teamJoiners',
        report: 'attrition.movement',
        filters: around(90, 60, 'joined'),
        measure: { kind: 'count' },
      },
      {
        id: 'teamLeavers',
        report: 'attrition.movement',
        filters: around(90, 90, 'left'),
        measure: { kind: 'count' },
      },
    ],
    charts: [],
    slots: [],
  },
  payroll: {
    tiles: [
      {
        id: 'runsOpen',
        report: 'payroll.runs',
        filters: () => ({ show: 'open' }),
        measure: { kind: 'count' },
      },
      {
        id: 'peoplePaid',
        report: 'payroll.runs',
        filters: () => ({ show: 'latest' }),
        measure: { kind: 'sum', column: 'people' },
      },
      {
        id: 'netPay',
        report: 'payroll.runs',
        filters: () => ({ show: 'latest' }),
        measure: { kind: 'sum', column: 'net' },
      },
      {
        id: 'netChange',
        report: 'payroll.runs',
        filters: () => ({ show: 'latest' }),
        measure: { kind: 'sum', column: 'netChange' },
      },
      dueSoon,
      overdue,
      blocking,
      waiting,
    ],
    charts: [
      {
        id: 'netByMonth',
        report: 'payroll.runs',
        filters: () => ({ show: 'locked' }),
        by: 'periodFrom',
        month: true,
        value: 'net',
      },
    ],
    slots: [],
  },
};

export interface TileView {
  id: string;
  report: string;
  filters: Record<string, string>;
  type: ColumnType;
  /** Money as paise digits; null when the report has nothing to measure (no rate, no locked month). */
  value: string | number | null;
}

export interface ChartView {
  id: string;
  report: string;
  filters: Record<string, string>;
  /** `money` points are whole rupees, for drawing only: the report holds the exact figures. */
  type: 'money' | 'integer';
  series: string[];
  points: { label: string; values: number[] }[];
}

export interface DashboardView {
  key: DashboardKey;
  today: string;
  tiles: TileView[];
  charts: ChartView[];
  slots: { id: string; ready: boolean }[];
}

/** The dashboards the viewer may open. */
export const listDashboards = (s: ScopedSession): DashboardKey[] =>
  DASHBOARDS.filter((key) => hasPermission(s.actor, dashboardPermission(key)));

function measureOf(
  report: ReportResult,
  measure: Measure,
): Omit<TileView, 'id' | 'report' | 'filters'> | null {
  if (measure.kind === 'count') return { type: 'integer', value: report.rows.length };
  const column = report.columns.find((c) => c.key === measure.column);
  if (!column) return null;
  if (measure.kind === 'cell') {
    const row = report.rows.find((r) => r[measure.match[0]] === measure.match[1]);
    return { type: column.type, value: row?.[measure.column] ?? null };
  }
  const present = report.rows.filter((r) => r[measure.column] !== null);
  if (column.type === 'money') {
    if (present.length === 0) return { type: 'money', value: null };
    const total = present.reduce((sum, r) => sum + BigInt(String(r[measure.column])), 0n);
    return { type: 'money', value: total.toString() };
  }
  return {
    type: column.type,
    value: present.reduce((sum, r) => sum + Number(r[measure.column]), 0),
  };
}

function chartOf(
  report: ReportResult,
  chart: ChartDef,
): Pick<ChartView, 'type' | 'series' | 'points'> | null {
  const value = chart.value ? report.columns.find((c) => c.key === chart.value) : undefined;
  if (chart.value && !value) return null;
  const series = chart.series ? [...chart.series.values] : [chart.value ?? 'count'];
  const points = new Map<string, bigint[]>();
  for (const row of report.rows) {
    const raw = String(row[chart.by] ?? '');
    const label = chart.month ? raw.slice(0, 7) : raw;
    const at = chart.series ? chart.series.values.indexOf(String(row[chart.series.column])) : 0;
    if (at < 0 || chart.skip?.includes(label)) continue;
    const found = points.get(label) ?? series.map(() => 0n);
    points.set(label, found);
    found[at] = found[at]! + (chart.value ? BigInt(String(row[chart.value] ?? 0)) : 1n);
  }
  const money = value?.type === 'money';
  const ordered = [...points].sort(([a], [b]) => (chart.month ? a.localeCompare(b) : 0));
  return {
    type: money ? 'money' : 'integer',
    series,
    points: ordered.map(([label, values]) => ({
      label,
      values: values.map((v) => Number(money ? v / 100n : v)),
    })),
  };
}

/** The figures of one dashboard under the session's scope. Needs `reports.dashboard.<key>`. */
export async function loadDashboard(
  s: ScopedSession,
  input: { key: DashboardKey },
  options: RunOptions = {},
): Promise<DashboardView> {
  if (!DASHBOARDS.includes(input.key) || !hasPermission(s.actor, dashboardPermission(input.key)))
    throw new AccessDeniedError();
  const def = DASHBOARD_DEFS[input.key];
  const today = await orgToday(s, options.now);
  const made = new Map<string, ReportResult | null>();
  // One at a time: the session has one connection. A report behind several numbers runs once.
  const run = async (id: string, filters: Record<string, string>): Promise<ReportResult | null> => {
    const key = `${id}?${new URLSearchParams(filters).toString()}`;
    if (made.has(key)) return made.get(key)!;
    const definition = findReport(id);
    let result: ReportResult | null = null;
    if (definition && mayOpen(s.actor, definition)) {
      try {
        result = await runReport(s, { id, filters }, options);
      } catch (error) {
        // A part this viewer may not see, or that has nothing to show yet, is left out.
        if (!(error instanceof DomainError)) throw error;
      }
    }
    made.set(key, result);
    return result;
  };
  const tiles: TileView[] = [];
  for (const tile of def.tiles) {
    const filters = tile.filters?.(today) ?? {};
    const report = await run(tile.report, filters);
    if (!report) continue;
    const measured = measureOf(report, tile.measure);
    if (measured) tiles.push({ id: tile.id, report: tile.report, filters, ...measured });
  }
  const charts: ChartView[] = [];
  for (const chart of def.charts) {
    const filters = chart.filters?.(today) ?? {};
    const report = await run(chart.report, filters);
    if (!report) continue;
    const drawn = chartOf(report, chart);
    if (drawn && drawn.points.length > 0)
      charts.push({ id: chart.id, report: chart.report, filters, ...drawn });
  }
  return {
    key: input.key,
    today,
    tiles,
    charts,
    slots: def.slots.map((slot) => ({ id: slot.id, ready: findReport(slot.report) !== undefined })),
  };
}

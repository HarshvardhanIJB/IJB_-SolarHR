import { hasPermission, type Actor, type ScopedSession } from '@solarhr/core';
import type { Cell, ColumnType } from './pure/format';

/*
 * The report registry (RPT-01). A module describes a report once and registers it at import: what
 * opens it, what it can be filtered by, its typed columns and a function that returns the rows the
 * session may see. The screen, the dashboards and both file formats all run that same function, so
 * a file can never hold a row or a column its reader could not see on screen.
 *
 * This package holds no module's query. A report's `rows` lives in the module that owns the data
 * and uses that module's permission and scope rules.
 */

export type { Cell, ColumnType };
export type Row = Record<string, Cell>;

export interface Column {
  key: string;
  header: string;
  type: ColumnType;
  /**
   * Shown only to a holder of one of these permissions, at a scope wider than their own record. For
   * anyone else the column is absent from the screen, the Excel file and the PDF alike (pay, dates
   * of joining and leaving, identifiers).
   */
  anyOf?: readonly string[];
}

export interface Option {
  value: string;
  label: string;
}

export interface FilterContext {
  s: ScopedSession;
  /** The organisation's date (YYYY-MM-DD). */
  today: string;
}

export interface Filter {
  key: string;
  label: string;
  type: 'date' | 'month' | 'select';
  /** Offered only to a holder of one of these permissions, as for a column. */
  anyOf?: readonly string[];
  /** The value used when none is given; without one (or with '') the filter is off. */
  initial?: (today: string, ctx: { s: ScopedSession; options: readonly Option[] }) => string;
  /** The choices of a `select`, as the viewer may see them. A value not among them is refused. */
  options?: (ctx: FilterContext) => Promise<Option[]> | Option[];
}

export interface RunContext extends FilterContext {
  filters: Readonly<Record<string, string>>;
}

export const REPORT_GROUPS = [
  'people',
  'attrition',
  'time',
  'pay',
  'compliance',
  'approvals',
] as const;
export type ReportGroup = (typeof REPORT_GROUPS)[number];

/** A report whose source stops somewhere says so in `notice`: on the screen and in every file. */
export type ReportRows = Row[] | { rows: Row[]; notice: string | null };

export interface ReportDefinition {
  /** `module.name`, e.g. `people.headcount`. */
  id: string;
  title: string;
  /** What a row is and how its figures are worked out. Shown on the screen and in the PDF. */
  note: string;
  group: ReportGroup;
  /** Holding any one of these opens the report. */
  anyOf: readonly string[];
  /** All of these are needed as well. */
  allOf?: readonly string[];
  /** A grant that reaches only the person's own record does not open it (a list about others). */
  wide?: boolean;
  filters: readonly Filter[];
  columns: readonly Column[];
  rows: (ctx: RunContext) => Promise<ReportRows>;
  /**
   * What else, beyond the viewer's grants and team, decides which rows they see (delegations, say).
   * A stored file is handed out only while this and their rights are as they were when it was made.
   */
  rights?: (s: ScopedSession) => Promise<string>;
}

const registry = new Map<string, ReportDefinition>();

export function registerReport(definition: ReportDefinition): void {
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(definition.id)) {
    throw new Error(`Report id "${definition.id}" must look like module.name`);
  }
  const keys = definition.columns.map((c) => c.key);
  const headers = definition.columns.map((c) => c.header.toLowerCase());
  if (new Set(keys).size !== keys.length || new Set(headers).size !== headers.length) {
    throw new Error(`Report ${definition.id} has duplicate columns`);
  }
  // Two modules must not share an id: one would silently answer for the other.
  const existing = registry.get(definition.id);
  if (existing && existing !== definition) {
    throw new Error(`Report id "${definition.id}" is already registered`);
  }
  registry.set(definition.id, definition);
}

export const findReport = (id: string): ReportDefinition | undefined => registry.get(id);

export const registeredReports = (): ReportDefinition[] =>
  [...registry.values()].sort(
    (a, b) =>
      REPORT_GROUPS.indexOf(a.group) - REPORT_GROUPS.indexOf(b.group) ||
      a.title.localeCompare(b.title),
  );

/** Test helper. */
export const unregisterReport = (id: string): void => void registry.delete(id);

const holds = (actor: Actor, permission: string, wide: boolean): boolean =>
  wide
    ? actor.grants.some(
        (g) => g.scopeType !== 'self' && hasPermission({ ...actor, grants: [g] }, permission),
      )
    : hasPermission(actor, permission);

export function mayOpen(actor: Actor, definition: ReportDefinition): boolean {
  const wide = definition.wide ?? false;
  return (
    hasPermission(actor, 'reports.report.read') &&
    definition.anyOf.some((p) => holds(actor, p, wide)) &&
    (definition.allOf ?? []).every((p) => holds(actor, p, wide))
  );
}

const shown = (actor: Actor, part: { anyOf?: readonly string[] }): boolean =>
  !part.anyOf || part.anyOf.some((p) => holds(actor, p, true));

export function visibleColumns(actor: Actor, definition: ReportDefinition): Column[] {
  return definition.columns.filter((c) => shown(actor, c));
}

export function visibleFilters(actor: Actor, definition: ReportDefinition): Filter[] {
  return definition.filters.filter((f) => shown(actor, f));
}

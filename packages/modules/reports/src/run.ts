import { eq } from '@solarhr/db/orm';
import { orgs } from '@solarhr/db';
import {
  AccessDeniedError,
  businessDate,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { isDate, isMonth } from './pure/dates';
import {
  findReport,
  mayOpen,
  registeredReports,
  visibleColumns,
  visibleFilters,
  type Column,
  type Option,
  type ReportDefinition,
  type ReportGroup,
  type Row,
} from './registry';

export interface RunOptions {
  now?: Date;
}

export async function orgToday(s: ScopedSession, now: Date = new Date()): Promise<string> {
  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  return businessDate(org?.timezone ?? 'Asia/Kolkata', now);
}

export interface ReportSummary {
  id: string;
  title: string;
  note: string;
  group: ReportGroup;
}

const summary = (d: ReportDefinition): ReportSummary => ({
  id: d.id,
  title: d.title,
  note: d.note,
  group: d.group,
});

/** The reports the viewer may open. */
export function listReports(s: ScopedSession): ReportSummary[] {
  return registeredReports()
    .filter((d) => mayOpen(s.actor, d))
    .map(summary);
}

/** The report, refused unless the viewer may open it. */
export function openDefinition(s: ScopedSession, id: string): ReportDefinition {
  const definition = findReport(id);
  if (!definition) throw new NotFoundError();
  if (!mayOpen(s.actor, definition)) throw new AccessDeniedError();
  return definition;
}

export interface FilterView {
  key: string;
  label: string;
  type: 'date' | 'month' | 'select';
  /** Always has a value (there is no "all"). */
  required: boolean;
  options: Option[] | null;
}

export interface ReportResult extends ReportSummary {
  today: string;
  /** The values the rows were worked out with, defaults included. */
  filters: Record<string, string>;
  filterViews: FilterView[];
  columns: Column[];
  rows: Row[];
  /** What the report's source left out, in words; null when the list is whole. */
  notice: string | null;
}

/**
 * Runs one report for the session: filters checked, rows from the owning module under the session's
 * scope, and only the columns the viewer may see (nothing else leaves this function).
 */
export async function runReport(
  s: ScopedSession,
  input: { id: string; filters?: Readonly<Record<string, string>> | undefined },
  options: RunOptions = {},
): Promise<ReportResult> {
  const definition = openDefinition(s, input.id);
  const today = await orgToday(s, options.now);
  const offered = visibleFilters(s.actor, definition);
  const given = input.filters ?? {};
  for (const key of Object.keys(given)) {
    if (!offered.some((f) => f.key === key)) throw new ValidationError('errors.reports.filter');
  }
  const filters: Record<string, string> = {};
  const filterViews: FilterView[] = [];
  for (const filter of offered) {
    const choices = filter.options ? await filter.options({ s, today }) : null;
    const initial = filter.initial?.(today, { s, options: choices ?? [] }) ?? '';
    const value = given[filter.key] || initial;
    filterViews.push({
      key: filter.key,
      label: filter.label,
      type: filter.type,
      required: initial !== '',
      options: choices,
    });
    if (!value) continue;
    const good =
      filter.type === 'date'
        ? isDate(value)
        : filter.type === 'month'
          ? isMonth(value)
          : (choices ?? []).some((o) => o.value === value);
    if (!good) throw new ValidationError('errors.reports.filter');
    filters[filter.key] = value;
  }
  const columns = visibleColumns(s.actor, definition);
  const made = await definition.rows({ s, today, filters });
  const { rows: raw, notice } = Array.isArray(made) ? { rows: made, notice: null } : made;
  const rows = raw.map((row) =>
    Object.fromEntries(columns.map((c) => [c.key, row[c.key] ?? null])),
  );
  return { ...summary(definition), today, filters, filterViews, columns, rows, notice };
}

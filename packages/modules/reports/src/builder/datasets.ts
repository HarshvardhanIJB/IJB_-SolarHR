import { hasPermission, type Actor, type ScopedSession } from '@solarhr/core';
import type { DataRow, FieldDef, Range } from '../pure/query';
import type { ReportGroup } from '../registry';

/*
 * The datasets of the report builder (WP-61a, RPT-03). A module describes what its records hold and
 * registers it here; the builder offers nothing else. A person picking a report never names a table
 * and never writes a query: they pick columns of a dataset, and the module's own reads say which
 * rows they get, under their scope, every time.
 *
 * Import this from `@solarhr/module-reports/datasets`; it pulls in no other module.
 */

export { HIDDEN, type DataCell, type DataRow, type FieldType } from '../pure/query';
export { registerColleagueRule, type ColleagueRule } from './colleagues';

export interface DatasetField extends FieldDef {
  /**
   * Shown only to a holder of one of these permissions, at a scope wider than their own record. For
   * anyone else the column does not exist: not listed, not filtered, not grouped, not exported.
   */
  anyOf?: readonly string[];
  /** Read from a sealed column: every run that uses it is written down as a reveal. */
  sealed?: 'salary';
}

export interface LoadContext {
  s: ScopedSession;
  /** The organisation's date (YYYY-MM-DD). */
  today: string;
  /** The organisation's time zone, to give an instant its date. */
  timeZone: string;
  /** Set for a dataset that declares a period. */
  period: Range | null;
  /** Keys of the columns the report reads, so that nothing sealed is opened without need. */
  uses: ReadonlySet<string>;
  /** Stop reading at this many rows and say `truncated`. */
  limit: number;
  /** Throws once the run has taken too long; call it between passes of a long read. */
  check: () => void;
}

export interface Loaded {
  rows: DataRow[];
  truncated?: boolean;
  /** What the rows leave out, in words: shown with the result and written on a file's first line. */
  notes?: string[];
}

export interface Dataset {
  /** e.g. `people`, `pay_lines`. */
  id: string;
  title: string;
  /** What one row is. */
  note: string;
  group: ReportGroup;
  /** Holding any one of these at a scope wider than their own record opens it. */
  anyOf: readonly string[];
  /** All of these are needed as well. */
  allOf?: readonly string[];
  fields: readonly DatasetField[];
  /** The rows themselves come out of a sealed column: every run is written down, whatever it shows. */
  sealed?: 'salary';
  /** A dataset too big to read whole asks for a range of dates, at most `maxDays` long. */
  period?: { label: string; maxDays: number };
  /** As for a fixed report: what else decides which rows a person sees. */
  rights?: (s: ScopedSession) => Promise<string>;
  load: (ctx: LoadContext) => Promise<Loaded>;
}

const registry = new Map<string, Dataset>();

export function registerDataset(dataset: Dataset): void {
  if (!/^[a-z][a-z0-9_]*$/.test(dataset.id)) {
    throw new Error(`Dataset id "${dataset.id}" must be a plain name`);
  }
  const keys = dataset.fields.map((f) => f.key);
  if (
    new Set(keys).size !== keys.length ||
    keys.some((k) => k.startsWith('_') || /^sum_/.test(k))
  ) {
    throw new Error(`Dataset ${dataset.id} has a column name that cannot be used`);
  }
  const existing = registry.get(dataset.id);
  if (existing && existing !== dataset) {
    throw new Error(`Dataset id "${dataset.id}" is already registered`);
  }
  registry.set(dataset.id, dataset);
}

export const findDataset = (id: string): Dataset | undefined => registry.get(id);

export const registeredDatasets = (): Dataset[] =>
  [...registry.values()].sort((a, b) => a.title.localeCompare(b.title));

/** Held at a scope that reaches people other than the holder. */
export const holdsWide = (actor: Actor, permission: string): boolean =>
  actor.grants.some(
    (g) => g.scopeType !== 'self' && hasPermission({ ...actor, grants: [g] }, permission),
  );

export function mayUse(actor: Actor, dataset: Dataset): boolean {
  return (
    hasPermission(actor, 'reports.report.read') &&
    dataset.anyOf.some((p) => holdsWide(actor, p)) &&
    (dataset.allOf ?? []).every((p) => holdsWide(actor, p))
  );
}

export const visibleFields = (actor: Actor, dataset: Dataset): DatasetField[] =>
  dataset.fields.filter((f) => !f.anyOf || f.anyOf.some((p) => holdsWide(actor, p)));

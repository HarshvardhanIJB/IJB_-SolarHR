import { randomUUID } from 'node:crypto';
import { orgs } from '@solarhr/db';
import { eq, sql } from '@solarhr/db/orm';
import {
  AccessDeniedError,
  businessDate,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { daysBetween } from '../pure/dates';
import {
  choicesOf,
  fieldsUsed,
  planQuery,
  QueryError,
  resolveRange,
  runQuery,
  type FieldType,
  type OutColumn,
  type QueryDef,
  type Range,
} from '../pure/query';
import type { Cell } from '../pure/format';
import { findDataset, mayUse, registeredDatasets, visibleFields, type Dataset } from './datasets';

/*
 * Running a built report: always as the person in the session. Every preview, export and scheduled
 * delivery comes through `runDataset`, so what one can show, the others can and no more.
 */

/** A run that takes longer than this is stopped and says so. */
export const TIMEOUT_MS = 15_000;
/** The most rows one dataset is read to. */
export const SOURCE_MAX_ROWS = 100_000;
/** The most rows of a result on screen, and in a file. */
export const SCREEN_ROWS = 2000;
export const FILE_ROWS = 20_000;

export const REPORT_AUDIT = 'reports.report';

export class ReportTimeoutError extends ValidationError {
  constructor() {
    super('errors.reports.timeout');
  }
}

export interface RunInput {
  datasetId: string;
  query: QueryDef;
  /** Columns a filter is being built on, so their values are wanted though nothing reads them yet. */
  choicesFor?: readonly string[] | undefined;
}

export interface BuildOptions {
  now?: Date;
  /** Rows of the result kept; the screen's cap unless said. */
  rowLimit?: number;
  /** The saved report this is, for the record. */
  reportId?: string | undefined;
  timeoutMs?: number;
  sourceLimit?: number;
  /** For a chart over time: the latest groups come first, so a cut leaves out the oldest. */
  newestFirst?: boolean;
}

export interface BuiltResult {
  datasetId: string;
  today: string;
  period: Range | null;
  /** Every column the viewer may build with. */
  fields: { key: string; label: string; type: FieldType }[];
  /** The values of each choice column, among the rows the viewer sees. */
  choices: Record<string, string[]>;
  columns: OutColumn[];
  rows: Record<string, Cell>[];
  /** Rows of the whole result; `rows` holds at most the cap. */
  total: number;
  /** Something is missing: the result was cut at the cap, or the data was too long to read whole. */
  truncated: 'result' | 'source' | null;
  /** The query as it ran for this viewer. */
  query: QueryDef;
  /** A column the report shows, totals or sorts by was left out for this viewer. */
  dropped: boolean;
  /** A grouped report's count and totals over every group, those past the cap included. */
  totals: Record<string, Cell>;
  /** What the rows leave out, in words. */
  notes: string[];
}

export function openDataset(s: ScopedSession, id: string): Dataset {
  const dataset = findDataset(id);
  if (!dataset) throw new NotFoundError();
  if (!mayUse(s.actor, dataset)) throw new AccessDeniedError();
  return dataset;
}

/** Turns the engine's refusals into the words the screens know. */
export function planFor(s: ScopedSession, dataset: Dataset, query: QueryDef) {
  const visible = visibleFields(s.actor, dataset);
  try {
    return {
      visible,
      ...planQuery(dataset.fields, new Set(visible.map((f) => f.key)), query),
    };
  } catch (error) {
    if (!(error instanceof QueryError)) throw error;
    if (error.problem === 'hidden') throw new AccessDeniedError('errors.reports.hiddenColumn');
    throw new ValidationError(`errors.reports.${error.problem}`);
  }
}

/**
 * The dates a run covers, or a refusal: a range that runs backwards or is longer than the dataset
 * reads. Checked when a report is saved and scheduled as well as when it runs.
 */
export function periodOf(dataset: Dataset, query: QueryDef, today: string): Range | null {
  if (!dataset.period) return null;
  const asked = query.period ?? { preset: 'this_month' as const };
  const period = 'preset' in asked ? resolveRange(asked.preset, today) : asked;
  if (period.from > period.to || daysBetween(period.from, period.to) >= dataset.period.maxDays) {
    throw new ValidationError('errors.reports.period');
  }
  return period;
}

const unseenWords = (rows: number): string =>
  `${rows.toLocaleString('en-IN')} ${rows === 1 ? 'row is' : 'rows are'} left out: a value this report filters on is not shown to you.`;

const isCancelled = (error: unknown): boolean => {
  for (let e = error as { code?: string; cause?: unknown } | undefined; e; e = e.cause as never) {
    if (e.code === '57014') return true;
  }
  return false;
};

export async function orgZone(s: ScopedSession): Promise<string> {
  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  return org?.timezone ?? 'Asia/Kolkata';
}

export async function runDataset(
  s: ScopedSession,
  input: RunInput,
  options: BuildOptions = {},
): Promise<BuiltResult> {
  const dataset = openDataset(s, input.datasetId);
  const timeZone = await orgZone(s);
  const today = businessDate(timeZone, options.now ?? new Date());
  const planned = planFor(s, dataset, input.query);
  const { visible, dropped } = planned;
  let query = planned.query;
  if (options.newestFirst) {
    const time = query.groups.find(
      (g) => dataset.fields.find((f) => f.key === g.field)?.type === 'date',
    );
    if (time) query = { ...query, sort: [{ field: time.field, dir: 'desc' }] };
  }

  const period = periodOf(dataset, query, today);

  // Asking for a column's values is using it: it is read, and written down like any other use.
  const uses = fieldsUsed(query);
  for (const key of input.choicesFor ?? []) if (visible.some((f) => f.key === key)) uses.add(key);
  const budget = options.timeoutMs ?? TIMEOUT_MS;
  const started = Date.now();
  const check = () => {
    if (Date.now() - started >= budget) throw new ReportTimeoutError();
  };
  const limit = options.sourceLimit ?? SOURCE_MAX_ROWS;
  const before = await s.tx.execute<{ value: string }>(
    sql`select current_setting('statement_timeout') as value`,
  );
  let loaded;
  try {
    await s.tx.execute(sql`select set_config('statement_timeout', ${String(budget)}, true)`);
    loaded = await dataset.load({ s, today, timeZone, period, uses, limit, check });
    await s.tx.execute(sql`select set_config('statement_timeout', ${before.rows[0]!.value}, true)`);
  } catch (error) {
    // Postgres stopped a statement that ran too long; the transaction is over.
    if (isCancelled(error)) throw new ReportTimeoutError();
    throw error;
  }
  check();

  const shown = new Set(visible.map((f) => f.key));
  // The one place rows lose what the viewer may not see, before anything counts or compares them.
  const rows = loaded.rows
    .slice(0, limit)
    .map((row) => Object.fromEntries(Object.entries(row).filter(([name]) => shown.has(name))));
  const made = runQuery({ fields: visible, rows, query, today });
  const cap = options.rowLimit ?? SCREEN_ROWS;
  const sourceCut = loaded.truncated === true || loaded.rows.length > limit;
  const result: BuiltResult = {
    datasetId: dataset.id,
    today,
    period,
    fields: visible.map((f) => ({ key: f.key, label: f.label, type: f.type })),
    // What a sealed column holds is listed only when the run uses that column.
    choices: choicesOf(
      visible.filter((f) => !f.sealed || uses.has(f.key)),
      rows,
    ),
    columns: made.columns,
    rows: made.rows.slice(0, cap),
    total: made.rows.length,
    truncated: sourceCut ? 'source' : made.rows.length > cap ? 'result' : null,
    query,
    dropped,
    totals: made.totals,
    notes: [...(loaded.notes ?? []), ...(made.excluded > 0 ? [unseenWords(made.excluded)] : [])],
  };

  // Pay figures that were shown, filtered on, totalled or sorted by: one entry for the run.
  const sealed = visible.filter((f) => f.sealed && uses.has(f.key));
  if (dataset.sealed || sealed.length > 0) {
    await s.audit({
      action: 'reveal',
      entityType: REPORT_AUDIT,
      entityId: options.reportId ?? randomUUID(),
      metadata: {
        kind: 'salary',
        dataset: dataset.id,
        columns: sealed.map((f) => f.key),
        rows: result.total,
      },
    });
  }
  return result;
}

export interface DatasetSummary {
  id: string;
  title: string;
  note: string;
  group: Dataset['group'];
  period: { label: string; maxDays: number } | null;
  fields: { key: string; label: string; type: FieldType; initial: boolean }[];
}

/** The datasets the viewer may build from, each with only the columns they may see. */
export function listDatasets(s: ScopedSession): DatasetSummary[] {
  return registeredDatasets()
    .filter((d) => mayUse(s.actor, d))
    .map((d) => ({
      id: d.id,
      title: d.title,
      note: d.note,
      group: d.group,
      period: d.period ?? null,
      fields: visibleFields(s.actor, d).map((f) => ({
        key: f.key,
        label: f.label,
        type: f.type,
        initial: f.initial !== false,
      })),
    }));
}

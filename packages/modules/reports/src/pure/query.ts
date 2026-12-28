import { z } from 'zod';
import { addDays, addMonths, isDate, monthEnd, monthStart } from './dates';
import { formatCell, type Cell } from './format';

/*
 * The report builder's engine (WP-61a, RPT-03): typed filters, grouping with counts and totals, and
 * sorting, over rows already loaded under the viewer's scope. It is the one path every preview,
 * export and scheduled delivery takes, and it works only on what the viewer may see: `planQuery`
 * takes the hidden columns out of a definition before `runQuery` ever looks at a row, and a single
 * cell the viewer may not see (`HIDDEN`) matches no filter, joins no total and sorts last.
 */

/** A cell this viewer may not see, in a column they see on other rows. */
export const HIDDEN: unique symbol = Symbol.for('solarhr.reports.hidden') as never;
export const HIDDEN_WORDS = 'Not shown to you';

export type DataCell = Cell | typeof HIDDEN;
export type DataRow = Record<string, DataCell>;

export const FIELD_TYPES = [
  'text',
  'choice',
  'date',
  'integer',
  'decimal',
  'money',
  'masked',
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  /** Ticked in a new report. */
  initial?: boolean;
}

const TEXT_OPS = ['is', 'is_not', 'contains', 'starts_with', 'is_empty', 'is_not_empty'] as const;
const NUMBER_OPS = [
  'eq',
  'ne',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'is_empty',
  'is_not_empty',
] as const;

export const OPERATORS = {
  text: TEXT_OPS,
  masked: TEXT_OPS,
  choice: ['in', 'not_in', 'is_empty', 'is_not_empty'],
  date: ['on', 'before', 'after', 'between', 'within', 'is_empty', 'is_not_empty'],
  integer: NUMBER_OPS,
  decimal: NUMBER_OPS,
  money: NUMBER_OPS,
} as const satisfies Record<FieldType, readonly string[]>;
export type Operator = (typeof OPERATORS)[FieldType][number];

export const ALL_OPERATORS = [...new Set(Object.values(OPERATORS).flat())] as [
  Operator,
  ...Operator[],
];

export const RELATIVE_RANGES = [
  'today',
  'yesterday',
  'this_week',
  'last_week',
  'this_month',
  'last_month',
  'this_quarter',
  'last_quarter',
  'this_financial_year',
  'last_financial_year',
  'last_7_days',
  'last_30_days',
  'last_90_days',
  'next_30_days',
  'next_90_days',
] as const;
export type RelativeRange = (typeof RELATIVE_RANGES)[number];

export interface Range {
  from: string;
  to: string;
}

/** The financial year runs April to March. */
const financialYearStart = (today: string): string => {
  const year = Number(today.slice(0, 4));
  return `${Number(today.slice(5, 7)) >= 4 ? year : year - 1}-04-01`;
};

/** A relative range as dates, both ends included. `today` is the organisation's date. */
export function resolveRange(preset: RelativeRange, today: string): Range {
  // 0 is Monday. UTC is only a neutral calendar here.
  const weekday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  const monday = addDays(today, -weekday);
  const month = monthStart(today);
  const quarterFirst = Math.floor((Number(today.slice(5, 7)) - 1) / 3) * 3 + 1;
  const quarter = `${today.slice(0, 4)}-${String(quarterFirst).padStart(2, '0')}-01`;
  const year = financialYearStart(today);
  switch (preset) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday':
      return { from: addDays(today, -1), to: addDays(today, -1) };
    case 'this_week':
      return { from: monday, to: addDays(monday, 6) };
    case 'last_week':
      return { from: addDays(monday, -7), to: addDays(monday, -1) };
    case 'this_month':
      return { from: month, to: monthEnd(month) };
    case 'last_month':
      return { from: addMonths(month, -1), to: addDays(month, -1) };
    case 'this_quarter':
      return { from: quarter, to: addDays(addMonths(quarter, 3), -1) };
    case 'last_quarter':
      return { from: addMonths(quarter, -3), to: addDays(quarter, -1) };
    case 'this_financial_year':
      return { from: year, to: addDays(addMonths(year, 12), -1) };
    case 'last_financial_year':
      return { from: addMonths(year, -12), to: addDays(year, -1) };
    case 'last_7_days':
      return { from: addDays(today, -6), to: today };
    case 'last_30_days':
      return { from: addDays(today, -29), to: today };
    case 'last_90_days':
      return { from: addDays(today, -89), to: today };
    case 'next_30_days':
      return { from: today, to: addDays(today, 29) };
    case 'next_90_days':
      return { from: today, to: addDays(today, 89) };
  }
}

const key = z.string().min(1).max(60);

export const periodSchema = z.union([
  z.object({ preset: z.enum(RELATIVE_RANGES) }),
  z.object({ from: z.iso.date(), to: z.iso.date() }),
]);
export type PeriodDef = z.infer<typeof periodSchema>;

export const queryDefSchema = z.object({
  columns: z.array(key).max(40).default([]),
  filters: z
    .array(
      z.object({
        field: key,
        op: z.enum(ALL_OPERATORS),
        values: z.array(z.string().max(120)).max(50).default([]),
      }),
    )
    .max(15)
    .default([]),
  groups: z
    .array(z.object({ field: key, by: z.enum(['month', 'year']).optional() }))
    .max(2)
    .default([]),
  sums: z.array(key).max(6).default([]),
  sort: z
    .array(z.object({ field: key, dir: z.enum(['asc', 'desc']) }))
    .max(2)
    .default([]),
  period: periodSchema.optional(),
});
export type QueryDef = z.infer<typeof queryDefSchema>;
export type FilterDef = QueryDef['filters'][number];
export type GroupDef = QueryDef['groups'][number];

export const emptyQuery = (): QueryDef => ({
  columns: [],
  filters: [],
  groups: [],
  sums: [],
  sort: [],
});

export const COUNT_KEY = '_count';
export const sumKey = (field: string): string => `sum_${field}`;
export const isSummable = (type: FieldType): boolean =>
  type === 'integer' || type === 'decimal' || type === 'money';

export type QueryProblem = 'unknownColumn' | 'hidden' | 'filter';

export class QueryError extends Error {
  constructor(readonly problem: QueryProblem) {
    super(`errors.reports.${problem}`);
  }
}

const wholeNumber = /^-?\d{1,18}$/;
const decimalNumber = /^-?\d{1,15}(\.\d{1,4})?$/;

function goodValue(type: FieldType, value: string): boolean {
  if (type === 'date') return isDate(value);
  // Money is compared as integer paise.
  if (type === 'money' || type === 'integer') return wholeNumber.test(value);
  if (type === 'decimal') return decimalNumber.test(value);
  return value.length > 0;
}

function checkFilter(field: FieldDef, filter: FilterDef): void {
  if (!(OPERATORS[field.type] as readonly string[]).includes(filter.op)) {
    throw new QueryError('filter');
  }
  const values = filter.values;
  const good =
    filter.op === 'is_empty' || filter.op === 'is_not_empty'
      ? values.length === 0
      : filter.op === 'within'
        ? values.length === 1 && (RELATIVE_RANGES as readonly string[]).includes(values[0]!)
        : filter.op === 'between'
          ? values.length === 2 && values.every((v) => goodValue(field.type, v))
          : filter.op === 'in' || filter.op === 'not_in'
            ? values.length > 0
            : values.length === 1 && goodValue(field.type, values[0]!);
  if (!good) throw new QueryError('filter');
}

export interface Plan {
  /** The definition with every column this viewer may not see taken out. */
  query: QueryDef;
  /** Something shown, totalled or sorted was taken out. */
  dropped: boolean;
}

/**
 * The definition as this viewer may run it. A filter or a grouping on a hidden column refuses the
 * whole report (leaving it out would answer a different question, and applying it would tell what
 * the column holds). A hidden column that is only shown, totalled or sorted by is left out.
 */
export function planQuery(
  fields: readonly FieldDef[],
  visible: ReadonlySet<string>,
  def: QueryDef,
): Plan {
  const known = new Map(fields.map((f) => [f.key, f]));
  const field = (name: string): FieldDef => {
    const found = known.get(name);
    if (!found) throw new QueryError('unknownColumn');
    return found;
  };
  let dropped = false;
  const seen = (name: string): boolean => {
    field(name);
    if (visible.has(name)) return true;
    dropped = true;
    return false;
  };

  for (const filter of def.filters) {
    const on = field(filter.field);
    if (!visible.has(on.key)) throw new QueryError('hidden');
    checkFilter(on, filter);
  }
  for (const group of def.groups) {
    const on = field(group.field);
    if (!visible.has(on.key)) throw new QueryError('hidden');
    if (group.by && on.type !== 'date') throw new QueryError('filter');
  }
  const groups = def.groups.filter(
    (g, i) => def.groups.findIndex((o) => o.field === g.field) === i,
  );
  const grouped = groups.length > 0;

  // A grouped report shows its groups, a count and totals: its list of columns plays no part.
  let columns = grouped ? [] : [...new Set(def.columns)].filter(seen);
  if (!grouped && columns.length === 0) {
    columns = fields.filter((f) => f.initial !== false && visible.has(f.key)).map((f) => f.key);
  }
  const sums = grouped
    ? [...new Set(def.sums)].filter((name) => {
        if (!isSummable(field(name).type)) throw new QueryError('filter');
        return seen(name);
      })
    : [];
  const outputs = new Set(
    grouped ? [...groups.map((g) => g.field), COUNT_KEY, ...sums.map(sumKey)] : [],
  );
  const sort = def.sort.filter((entry) => {
    if (entry.field === COUNT_KEY) return grouped;
    const source = entry.field.startsWith('sum_') ? entry.field.slice(4) : entry.field;
    if (!seen(source)) return false;
    return grouped ? outputs.has(entry.field) : entry.field === source;
  });
  return {
    query: {
      columns,
      filters: def.filters,
      groups,
      sums,
      sort,
      ...(def.period ? { period: def.period } : {}),
    },
    dropped,
  };
}

/** Every column a planned query reads. */
export function fieldsUsed(query: QueryDef): Set<string> {
  return new Set([
    ...query.columns,
    ...query.filters.map((f) => f.field),
    ...query.groups.map((g) => g.field),
    ...query.sums,
    ...query.sort.flatMap((s) =>
      s.field === COUNT_KEY ? [] : [s.field.startsWith('sum_') ? s.field.slice(4) : s.field],
    ),
  ]);
}

const isEmpty = (cell: DataCell): boolean => cell === null || cell === '';

function matches(type: FieldType, cell: DataCell, filter: FilterDef, today: string): boolean {
  if (typeof cell === 'symbol') return false;
  if (filter.op === 'is_empty') return isEmpty(cell);
  if (filter.op === 'is_not_empty') return !isEmpty(cell);
  // Nothing is "not X" and not one of a list; it is not above, below or equal to anything.
  if (isEmpty(cell)) return filter.op === 'is_not' || filter.op === 'ne' || filter.op === 'not_in';
  const [first = '', second = ''] = filter.values;
  if (type === 'text' || type === 'masked') {
    const text = String(cell).toLocaleLowerCase('en-IN');
    const wanted = first.toLocaleLowerCase('en-IN');
    if (filter.op === 'is') return text === wanted;
    if (filter.op === 'is_not') return text !== wanted;
    if (filter.op === 'contains') return text.includes(wanted);
    return text.startsWith(wanted);
  }
  if (type === 'choice') {
    const listed = filter.values.includes(String(cell));
    return filter.op === 'in' ? listed : !listed;
  }
  if (type === 'date') {
    const day = String(cell);
    if (filter.op === 'on') return day === first;
    if (filter.op === 'before') return day < first;
    if (filter.op === 'after') return day > first;
    const range =
      filter.op === 'within'
        ? resolveRange(first as RelativeRange, today)
        : { from: first, to: second };
    return day >= range.from && day <= range.to;
  }
  const read = (value: string | number) => (type === 'money' ? BigInt(value) : Number(value));
  // Empty cells were answered above.
  const value = read(cell as string | number);
  const a = read(first);
  switch (filter.op) {
    case 'eq':
      return value === a;
    case 'ne':
      return value !== a;
    case 'gt':
      return value > a;
    case 'gte':
      return value >= a;
    case 'lt':
      return value < a;
    case 'lte':
      return value <= a;
    default:
      return value >= a && value <= read(second);
  }
}

/** Ascending order of two cells; empty ones and hidden ones come last whichever way it is sorted. */
function compare(type: FieldType, a: DataCell, b: DataCell, dir: 1 | -1): number {
  const rank = (cell: DataCell) => (typeof cell === 'symbol' ? 2 : isEmpty(cell) ? 1 : 0);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (rank(a) !== 0) return 0;
  if (type === 'money') {
    const x = BigInt(a as string);
    const y = BigInt(b as string);
    return dir * (x < y ? -1 : x > y ? 1 : 0);
  }
  if (type === 'integer' || type === 'decimal') return dir * (Number(a) - Number(b));
  return dir * String(a).localeCompare(String(b), 'en-IN', { numeric: true });
}

export interface OutColumn {
  key: string;
  label: string;
  type: FieldType;
}

export interface QueryOutput {
  columns: OutColumn[];
  /** Cells are ready to show: a hidden one reads "Not shown to you". */
  rows: Record<string, Cell>[];
  /**
   * Of a grouped report, the count and each total over every group, however few are shown. A total
   * of nothing is empty, never zero.
   */
  totals: Record<string, Cell>;
  /** Rows left out only because a cell a filter reads is not shown to this viewer. */
  excluded: number;
}

function total(type: FieldType, cells: DataCell[]): DataCell {
  if (cells.some((c) => typeof c === 'symbol')) return HIDDEN;
  const values = cells.filter((c) => !isEmpty(c)) as (string | number)[];
  if (values.length === 0) return null;
  if (type === 'money') return values.reduce<bigint>((sum, v) => sum + BigInt(v), 0n).toString();
  const sum = values.reduce<number>((n, v) => n + Number(v), 0);
  return Math.round(sum * 10_000) / 10_000;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function bucket(cell: DataCell, by: GroupDef['by']): DataCell {
  if (typeof cell === 'symbol' || isEmpty(cell)) return cell === '' ? null : cell;
  if (by === 'month') return String(cell).slice(0, 7);
  if (by === 'year') return String(cell).slice(0, 4);
  return cell;
}

const bucketWords = (cell: DataCell, by: GroupDef['by']): DataCell =>
  by === 'month' && typeof cell === 'string'
    ? `${MONTHS[Number(cell.slice(5, 7)) - 1]} ${cell.slice(0, 4)}`
    : cell;

const out = (rows: DataRow[]): Record<string, Cell>[] =>
  rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([name, cell]) => [
        name,
        typeof cell === 'symbol' ? HIDDEN_WORDS : cell,
      ]),
    ),
  );

/**
 * Filters, groups, totals and sorts. `fields` are the columns the viewer sees and `query` is the
 * planned one, so nothing here can reach a hidden column. The order the rows came in is kept where
 * the report asks for none.
 */
export function runQuery(input: {
  fields: readonly FieldDef[];
  rows: readonly DataRow[];
  query: QueryDef;
  today: string;
}): QueryOutput {
  const { query, today } = input;
  const known = new Map(input.fields.map((f) => [f.key, f]));
  const field = (name: string): FieldDef => {
    const found = known.get(name);
    if (!found) throw new QueryError('hidden');
    return found;
  };
  let excluded = 0;
  const kept = input.rows.filter((row) => {
    let unseen = false;
    for (const filter of query.filters) {
      const cell = row[filter.field] ?? null;
      if (typeof cell === 'symbol') unseen = true;
      else if (!matches(field(filter.field).type, cell, filter, today)) return false;
    }
    // It passed every filter that could be read: say that it is missing, do not just drop it.
    if (unseen) excluded += 1;
    return !unseen;
  });

  let columns: OutColumn[];
  let rows: DataRow[];
  if (query.groups.length === 0) {
    columns = query.columns.map((name) => {
      const f = field(name);
      return { key: f.key, label: f.label, type: f.type };
    });
    rows = [...kept];
  } else {
    const groups = new Map<string, { first: DataCell[]; rows: DataRow[] }>();
    for (const row of kept) {
      const cells = query.groups.map((g) => bucket(row[g.field] ?? null, g.by));
      const id = JSON.stringify(cells.map((c) => (typeof c === 'symbol' ? { hidden: true } : c)));
      const found = groups.get(id);
      if (found) found.rows.push(row);
      else groups.set(id, { first: cells, rows: [row] });
    }
    columns = [
      ...query.groups.map((g): OutColumn => {
        const f = field(g.field);
        return g.by
          ? { key: f.key, label: `${f.label} (${g.by})`, type: 'text' }
          : { key: f.key, label: f.label, type: f.type };
      }),
      { key: COUNT_KEY, label: 'Count', type: 'integer' },
      ...query.sums.map((name): OutColumn => {
        const f = field(name);
        return { key: sumKey(name), label: `Total ${f.label.toLowerCase()}`, type: f.type };
      }),
    ];
    rows = [...groups.values()].map((group) => ({
      ...Object.fromEntries(query.groups.map((g, i) => [g.field, group.first[i]!])),
      [COUNT_KEY]: group.rows.length,
      ...Object.fromEntries(
        query.sums.map((name) => [
          sumKey(name),
          total(
            field(name).type,
            group.rows.map((r) => r[name] ?? null),
          ),
        ]),
      ),
    }));
    // Groups come in the order of their own values.
    rows.sort((a, b) => {
      for (const g of query.groups) {
        const type = g.by ? 'text' : field(g.field).type;
        const order = compare(type, a[g.field] ?? null, b[g.field] ?? null, 1);
        if (order !== 0) return order;
      }
      return 0;
    });
  }

  if (query.sort.length > 0) {
    // Months are still "2026-04" here, so they sort as time does.
    const typeOf = (name: string): FieldType => {
      if (query.groups.some((g) => g.field === name && g.by)) return 'text';
      return columns.find((c) => c.key === name)?.type ?? field(name).type;
    };
    rows.sort((a, b) => {
      for (const entry of query.sort) {
        const order = compare(
          typeOf(entry.field),
          a[entry.field] ?? null,
          b[entry.field] ?? null,
          entry.dir === 'desc' ? -1 : 1,
        );
        if (order !== 0) return order;
      }
      return 0;
    });
  }

  const shown = rows.map((row) =>
    Object.fromEntries(
      columns.map((c) => {
        const by = query.groups.find((g) => g.field === c.key)?.by;
        return [c.key, bucketWords(row[c.key] ?? null, by)];
      }),
    ),
  ) as DataRow[];
  const totals: DataRow =
    query.groups.length === 0
      ? {}
      : {
          [COUNT_KEY]: kept.length,
          ...Object.fromEntries(
            query.sums.map((name) => [
              sumKey(name),
              total(
                field(name).type,
                kept.map((r) => r[name] ?? null),
              ),
            ]),
          ),
        };
  return { columns, rows: out(shown), totals: out([totals])[0]!, excluded };
}

/** Whether a filter has all it needs: one half filled in is never run or saved as if it were not there. */
export function isComplete(filter: FilterDef): boolean {
  if (filter.op === 'is_empty' || filter.op === 'is_not_empty') return true;
  const wanted = filter.op === 'between' ? 2 : 1;
  return filter.values.length >= wanted && filter.values.every((v) => v !== '');
}

export const isPeriodComplete = (period: PeriodDef | undefined): boolean =>
  !period || 'preset' in period || (period.from !== '' && period.to !== '');

export interface ChartPoints {
  points: { label: string; value: string }[];
  /** Groups with a figure that are not drawn. */
  more: number;
  /** Groups left off because this viewer may not see their figure, and groups with none at all. */
  withheld: number;
  empty: number;
}

/**
 * The first groups of a grouped result as points, with everything left off counted. A point is
 * named by every column it is grouped by, so two groups never read as one.
 */
export function chartPoints(
  result: { rows: Record<string, Cell>[]; total: number },
  labels: readonly string[],
  measure: string,
  most: number,
): ChartPoints {
  let withheld = 0;
  let empty = 0;
  const points: ChartPoints['points'] = [];
  for (const row of result.rows) {
    const value = row[measure];
    if (value === HIDDEN_WORDS) withheld += 1;
    else if (value === null || value === undefined || value === '') empty += 1;
    else {
      points.push({
        label: labels.map((key) => String(row[key] ?? '—')).join(' · '),
        value: String(value),
      });
    }
  }
  return {
    points: points.slice(0, most),
    // Groups past the screen's cap are not in `rows` at all.
    more: Math.max(0, points.length - most) + (result.total - result.rows.length),
    withheld,
    empty,
  };
}

/** The values a `choice` column holds in the rows the viewer sees, for the filter's list. */
export function choicesOf(
  fields: readonly FieldDef[],
  rows: readonly DataRow[],
): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  for (const field of fields) {
    if (field.type !== 'choice') continue;
    const values = new Set<string>();
    for (const row of rows) {
      const cell = row[field.key];
      if (typeof cell === 'string' && cell !== '') values.add(cell);
    }
    found[field.key] = [...values].sort((a, b) => a.localeCompare(b, 'en-IN')).slice(0, 200);
  }
  return found;
}

/** A cell of a built report as it is written on the screen. */
export function showCell(type: FieldType, value: Cell | undefined): string {
  if (value === HIDDEN_WORDS) return HIDDEN_WORDS;
  return formatCell(type === 'choice' ? 'text' : type, value);
}

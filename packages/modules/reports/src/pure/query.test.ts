import { describe, expect, it } from 'vitest';
import {
  choicesOf,
  emptyQuery,
  HIDDEN,
  HIDDEN_WORDS,
  planQuery,
  QueryError,
  resolveRange,
  runQuery,
  type DataRow,
  type FieldDef,
  type QueryDef,
} from './query';

const FIELDS: FieldDef[] = [
  { key: 'name', label: 'Name', type: 'text' },
  { key: 'department', label: 'Department', type: 'choice' },
  { key: 'joined', label: 'Joined on', type: 'date' },
  { key: 'days', label: 'Days', type: 'decimal' },
  { key: 'pay', label: 'Pay', type: 'money' },
];
const ALL = new Set(FIELDS.map((f) => f.key));
const NO_PAY = new Set(['name', 'department', 'joined', 'days']);
const TODAY = '2026-12-15';

const ROWS: DataRow[] = [
  { name: 'Asha', department: 'Sales', joined: '2026-11-02', days: 1.5, pay: '5000000' },
  { name: 'Bala', department: 'Sales', joined: '2026-12-01', days: 0.1, pay: '7000050' },
  { name: 'Chetan', department: 'Sites', joined: '2025-04-01', days: 0.2, pay: HIDDEN },
  { name: 'Dev', department: null, joined: null, days: null, pay: null },
];

const query = (part: Partial<QueryDef>): QueryDef => ({ ...emptyQuery(), ...part });
const run = (def: QueryDef, visible = ALL) => {
  const fields = FIELDS.filter((f) => visible.has(f.key));
  const rows = ROWS.map((row) =>
    Object.fromEntries(Object.entries(row).filter(([key]) => visible.has(key))),
  );
  return runQuery({ fields, rows, query: planQuery(FIELDS, visible, def).query, today: TODAY });
};
const names = (def: QueryDef) => run(def).rows.map((r) => r.name);
const where = (field: string, op: QueryDef['filters'][number]['op'], ...values: string[]) =>
  query({ columns: ['name'], filters: [{ field, op, values }] });

describe('filters', () => {
  it('compare by the type of the column', () => {
    expect(names(where('name', 'contains', 'a'))).toEqual(['Asha', 'Bala', 'Chetan']);
    expect(names(where('department', 'in', 'Sites'))).toEqual(['Chetan']);
    expect(names(where('department', 'not_in', 'Sales'))).toEqual(['Chetan', 'Dev']);
    expect(names(where('joined', 'within', 'this_month'))).toEqual(['Bala']);
    expect(names(where('joined', 'between', '2025-01-01', '2026-11-30'))).toEqual([
      'Asha',
      'Chetan',
    ]);
    expect(names(where('days', 'gte', '0.2'))).toEqual(['Asha', 'Chetan']);
    // Paise, compared as whole numbers.
    expect(names(where('pay', 'gt', '7000049'))).toEqual(['Bala']);
    expect(names(where('joined', 'is_empty'))).toEqual(['Dev']);
  });

  it('never match a cell the viewer may not see, emptiness included', () => {
    for (const def of [
      where('pay', 'is_empty'),
      where('pay', 'ne', '1'),
      where('pay', 'is_not_empty'),
    ])
      expect(names(def)).not.toContain('Chetan');
  });
});

describe('a hidden column', () => {
  it('refuses a filter or a grouping', () => {
    for (const def of [where('pay', 'gt', '1'), query({ groups: [{ field: 'pay' }] })]) {
      expect(() => planQuery(FIELDS, NO_PAY, def)).toThrow(QueryError);
    }
  });

  it('is left out where it is only shown, totalled or sorted by', () => {
    const plan = planQuery(
      FIELDS,
      NO_PAY,
      query({ columns: ['name', 'pay'], sort: [{ field: 'pay', dir: 'desc' }] }),
    );
    expect(plan).toMatchObject({ dropped: true, query: { columns: ['name'], sort: [] } });
  });

  it('gives the same grouped count whether the definition holds a pay total or not', () => {
    const grouped = (sums: string[]) =>
      query({
        columns: ['name', 'pay'],
        groups: [{ field: 'department' }],
        sums,
        sort: sums.length > 0 ? [{ field: 'sum_pay', dir: 'desc' }] : [],
      });
    const withPay = run(grouped(['pay']), NO_PAY);
    expect(withPay).toEqual(run(grouped([]), NO_PAY));
    expect(withPay.columns.map((c) => c.key)).toEqual(['department', '_count']);
    expect(planQuery(FIELDS, NO_PAY, grouped(['pay'])).query).toEqual(
      planQuery(FIELDS, NO_PAY, grouped([])).query,
    );
  });
});

describe('grouping', () => {
  it('counts and totals, with money exact and a hidden total said so', () => {
    const made = run(query({ groups: [{ field: 'department' }], sums: ['days', 'pay'] }));
    expect(made.rows).toEqual([
      { department: 'Sales', _count: 2, sum_days: 1.6, sum_pay: '12000050' },
      { department: 'Sites', _count: 1, sum_days: 0.2, sum_pay: HIDDEN_WORDS },
      { department: null, _count: 1, sum_days: null, sum_pay: null },
    ]);
  });

  it('can group a date by month, in the order of time', () => {
    const made = run(query({ groups: [{ field: 'joined', by: 'month' }] }));
    expect(made.rows.map((r) => r.joined)).toEqual(['Apr 2025', 'Nov 2026', 'Dec 2026', null]);
  });

  it('keeps empty and hidden cells last whichever way it sorts', () => {
    const order = (dir: 'asc' | 'desc') =>
      names(query({ columns: ['name'], sort: [{ field: 'pay', dir }] }));
    expect(order('asc')).toEqual(['Asha', 'Bala', 'Dev', 'Chetan']);
    expect(order('desc')).toEqual(['Bala', 'Asha', 'Dev', 'Chetan']);
  });

  it('lists the choices of the rows seen', () => {
    expect(choicesOf(FIELDS, ROWS)).toEqual({ department: ['Sales', 'Sites'] });
  });
});

describe('definitions', () => {
  it('refuses a column that is not there and a value of the wrong kind', () => {
    for (const def of [
      where('aadhaar', 'is', 'x'),
      where('pay', 'gt', '12.50'),
      where('joined', 'on', '31/12/2026'),
      where('name', 'gt', '1'),
      query({ groups: [{ field: 'department' }], sums: ['name'] }),
    ])
      expect(() => planQuery(FIELDS, ALL, def)).toThrow(QueryError);
  });
});

describe('relative dates', () => {
  it('are worked out from the organisation’s today, with the year from April', () => {
    const range = (preset: Parameters<typeof resolveRange>[0], today = TODAY) =>
      resolveRange(preset, today);
    expect(range('this_week')).toEqual({ from: '2026-12-14', to: '2026-12-20' });
    expect(range('last_month', '2027-01-10')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(range('this_quarter')).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(range('last_quarter', '2027-02-01')).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(range('this_financial_year', '2027-03-31')).toEqual({
      from: '2026-04-01',
      to: '2027-03-31',
    });
    expect(range('last_financial_year')).toEqual({ from: '2025-04-01', to: '2026-03-31' });
  });
});

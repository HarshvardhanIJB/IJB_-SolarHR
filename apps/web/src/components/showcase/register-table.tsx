'use client';

import { Badge, DataTable, Money, createDataTableColumns } from '@solarhr/ui';
import {
  foundationText,
  registerRows,
  registerTotal,
  type RegisterAmount,
  type RegisterRow,
} from './data/foundation';

const text = foundationText.register;
const helper = createDataTableColumns<RegisterRow>();
const amounts: RegisterAmount[] = [
  'basic',
  'hra',
  'special',
  'gross',
  'pf',
  'tax',
  'deductions',
  'net',
];

const columns = [
  helper.accessor('name', {
    header: text.cols.name,
    meta: { label: text.cols.name, primary: true },
    cell: (c) => <span className="font-medium">{c.getValue()}</span>,
    enableHiding: false,
  }),
  helper.accessor('code', {
    header: text.cols.code,
    meta: { label: text.cols.code },
    cell: (c) => <span className="code text-text-2">{c.getValue()}</span>,
  }),
  helper.accessor('days', {
    header: text.cols.days,
    meta: { label: text.cols.days, align: 'right' },
  }),
  ...amounts.map((key) =>
    helper.accessor((row) => row[key], {
      id: key,
      header: text.cols[key],
      meta: { label: text.cols[key], align: 'right' },
      sortFn: 'basic',
      cell: (c) => <Money value={c.getValue()} />,
    }),
  ),
  helper.accessor('state', {
    header: text.cols.state,
    meta: { label: text.cols.state },
    cell: (c) => (
      <Badge tone={c.getValue() === 'hold' ? 'warning' : 'neutral'}>
        {text.states[c.getValue()]}
      </Badge>
    ),
  }),
];

const totals = Object.fromEntries(
  amounts.map((key) => [key, <Money key={key} value={registerTotal(key)} />]),
);

/** A wide money table: pinned names, heads and totals in view, one money format. */
export function RegisterTable() {
  return (
    <DataTable
      label={text.label}
      data={registerRows}
      columns={columns}
      getRowId={(row) => row.id}
      searchPlaceholder={text.search}
      maxHeight="440px"
      totals={totals}
      totalsLabel={text.totals}
      mobileValue={(row) => <Money value={row.net} />}
    />
  );
}

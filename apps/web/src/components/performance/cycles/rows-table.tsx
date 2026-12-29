'use client';

import {
  EmptyState,
  SearchField,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@solarhr/ui';
import { useState, type ReactNode } from 'react';

export interface RowColumn<T> {
  id: string;
  header: string;
  cell: (row: T) => ReactNode;
  align?: 'right';
}

/**
 * A list of people with buttons in each row: a table from medium screens up, a stack of cards on a
 * phone. (The shared data table makes a whole phone row one button, which cannot hold buttons.)
 * `text` is what the search box looks in.
 */
export function RowsTable<T>({
  rows,
  columns,
  getRowId,
  label,
  card,
  text,
  searchPlaceholder,
  emptyTitle,
  testId,
}: {
  rows: T[];
  columns: RowColumn<T>[];
  getRowId: (row: T) => string;
  label: string;
  /** The row as a card on a phone. */
  card: (row: T) => ReactNode;
  text: (row: T) => string;
  searchPlaceholder: string;
  emptyTitle: string;
  testId: string;
}) {
  const [q, setQ] = useState('');
  const term = q.trim().toLowerCase();
  const shown = term ? rows.filter((row) => text(row).toLowerCase().includes(term)) : rows;
  return (
    <div className="flex flex-col gap-3" data-testid={testId}>
      <SearchField
        value={q}
        onValueChange={setQ}
        placeholder={searchPlaceholder}
        aria-label={searchPlaceholder}
        boxClassName="w-full sm:w-64"
      />
      {shown.length === 0 ? (
        <div className="rounded-card border border-border bg-surface">
          <EmptyState compact illustration="search" title={emptyTitle} />
        </div>
      ) : (
        <>
          <ul className="flex flex-col gap-3 md:hidden" aria-label={label}>
            {shown.map((row) => (
              <li
                key={getRowId(row)}
                className="rounded-card border border-border bg-surface p-4 shadow-card"
                data-testid={`${testId}-row`}
                data-id={getRowId(row)}
              >
                {card(row)}
              </li>
            ))}
          </ul>
          <div className="hidden min-w-0 md:block">
            <Table label={label} pinFirstColumn>
              <TableHead>
                <TableRow>
                  {columns.map((column) => (
                    <TableHeaderCell key={column.id} align={column.align}>
                      {column.header}
                    </TableHeaderCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {shown.map((row) => (
                  <TableRow
                    key={getRowId(row)}
                    data-testid={`${testId}-row`}
                    data-id={getRowId(row)}
                  >
                    {columns.map((column) => (
                      <TableCell key={column.id} align={column.align} className="whitespace-normal">
                        {column.cell(row)}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      )}
    </div>
  );
}

'use client';

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  useIsPhone,
} from '@solarhr/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

export interface LinkRow {
  id: string;
  href: string;
  name: string;
  /** One per column after the name. */
  cells: string[];
}

/** Things to open, by name: a table, and on a phone a list whose rows are the links. */
export function LinkTable({
  label,
  columns,
  rows,
  testId,
}: {
  label: string;
  /** The name's heading first. */
  columns: string[];
  rows: LinkRow[];
  testId: string;
}) {
  const phone = useIsPhone();
  const router = useRouter();
  if (phone)
    return (
      <ul
        aria-label={label}
        className="divide-y divide-border rounded-card border border-border bg-surface"
        data-testid={testId}
      >
        {rows.map((row) => (
          <li key={row.id} className="first:rounded-t-card last:rounded-b-card active:bg-hover">
            <Link
              href={row.href}
              className="flex flex-col gap-1 rounded-control px-4 py-3 focus-visible:-outline-offset-2"
            >
              <span className="text-body font-medium">{row.name}</span>
              <span className="text-callout text-text-2">{row.cells.join(' · ')}</span>
            </Link>
          </li>
        ))}
      </ul>
    );
  return (
    <div data-testid={testId}>
      <Table label={label} maxHeight="none">
        <TableHead>
          <TableRow>
            {columns.map((column) => (
              <TableHeaderCell key={column}>{column}</TableHeaderCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => (
            <TableRow
              key={row.id}
              className="cursor-pointer"
              // The link in the first cell is the way in; a click elsewhere in the row follows it too.
              onClick={(e) => {
                if ((e.target as HTMLElement).closest('a')) return;
                if (e.metaKey || e.ctrlKey || e.shiftKey)
                  window.open(row.href, '_blank', 'noopener');
                else router.push(row.href);
              }}
            >
              <TableCell header>
                <Link
                  href={row.href}
                  className="rounded-xs font-medium hover:underline focus-visible:outline-offset-2"
                >
                  {row.name}
                </Link>
              </TableCell>
              {row.cells.map((cell, i) => (
                <TableCell key={i} className="text-text-2">
                  {cell}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

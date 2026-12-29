'use client';

import { cn } from '@solarhr/ui';
import type { KeyboardEvent, ReactNode, Ref } from 'react';

export interface ListColumn {
  id: string;
  label: ReactNode;
  align?: 'right';
  /** A column of controls: its head is read out, not drawn. */
  hidden?: boolean;
  className?: string;
}

/**
 * The look of the shared data table for lists it cannot draw: only some rows can be ticked, or a row
 * has its own button. The heads stay in view while the rows scroll, and a narrow window scrolls the
 * table sideways, never the page.
 */
export function ListTable({
  label,
  columns,
  children,
  bodyRef,
  onKeyDown,
  testId,
}: {
  label: string;
  columns: ListColumn[];
  children: ReactNode;
  bodyRef?: Ref<HTMLTableSectionElement>;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  testId?: string;
}) {
  return (
    <div className="max-h-[calc(100dvh-72px)] scroll-pt-[40px] overflow-auto rounded-card border border-border bg-surface">
      <table
        aria-label={label}
        className="w-full min-w-[720px] border-separate border-spacing-0 text-left"
      >
        <thead className="sticky top-0 z-10">
          <tr className="bg-surface-2">
            {columns.map((column) => (
              <th
                key={column.id}
                scope="col"
                className={cn(
                  'h-[32px] whitespace-nowrap border-b border-border px-3 text-caption font-medium text-text-2 first:pl-4 last:pr-4',
                  column.align === 'right' && 'text-right',
                  column.className,
                )}
              >
                {column.hidden ? <span className="sr-only">{column.label}</span> : column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody
          ref={bodyRef}
          onKeyDown={onKeyDown}
          data-testid={testId}
          className="[&>tr:last-child>td]:border-b-0"
        >
          {children}
        </tbody>
      </table>
    </div>
  );
}

/** One cell: 40 px rows, 32 px in the compact density. */
export function ListCell({
  align,
  className,
  children,
}: {
  align?: 'right';
  className?: string;
  children?: ReactNode;
}) {
  return (
    <td
      className={cn(
        'h-[40px] border-b border-border px-3 py-1.5 text-callout first:pl-4 last:pr-4 compact:h-[32px] compact:py-1',
        align === 'right' && 'num whitespace-nowrap text-right',
        className,
      )}
    >
      {children}
    </td>
  );
}

'use client';

import { createContext, useContext, type ComponentPropsWithRef, type CSSProperties } from 'react';
import { cn } from '../lib/cn';
import { clearPinnedColumns, useOverflows } from '../lib/table-box';
import { BODY_CELL, FOOT_CELL, HEAD_CELL, NUMBER_CELL } from './table-classes';

/**
 * Plain table parts with the look of `DataTable`, for static tables, matrices and grids of inputs.
 * A collection people search, sort or select from is a `DataTable`.
 */

export type TableDensity = 'comfortable' | 'compact' | 'auto';
export type TableAlign = 'left' | 'right';

const TableContext = createContext<{ pinFirstColumn: boolean; density: TableDensity }>({
  pinFirstColumn: false,
  density: 'auto',
});
const SectionContext = createContext<'head' | 'body' | 'foot'>('body');

/** The first cell of a row, kept in view sideways. Its background is the row's own. */
const PINNED_FIRST =
  'first:sticky first:left-0 first:z-10 first:bg-inherit ' +
  'first:after:pointer-events-none first:after:absolute first:after:inset-y-0 first:after:right-0 first:after:w-px first:after:bg-border-strong first:after:opacity-0 group-data-[scrolled=true]/table:first:after:opacity-100';

/**
 * A pinned row header takes the width of its text up to this share of the screen, then wraps, so it never
 * takes over the box. 28 px is the first cell's own padding.
 */
const PINNED_NAME =
  'w-max max-w-[calc(min(40vw,18rem)-28px)] whitespace-normal [overflow-wrap:anywhere]';

export interface TableProps extends Omit<ComponentPropsWithRef<'table'>, 'aria-label'> {
  /** Accessible name of the table. */
  label: string;
  /**
   * Tallest the table's box may be, as a CSS length; the heads and totals then stay in view while the
   * rows scroll. Default `none`: full height, scrolling with the page.
   */
  maxHeight?: string | undefined;
  /** Keep the first column in view while the table scrolls sideways. Default false. */
  pinFirstColumn?: boolean | undefined;
  /** `auto` (default) follows the person's own setting, as `DataTable` does. */
  density?: TableDensity | undefined;
  /** The hairline frame. Default true; false for a table already inside a card. */
  bordered?: boolean | undefined;
  /** Classes of the scrolling box. Every other attribute goes to the `<table>` itself. */
  className?: string | undefined;
}

export function Table({
  label,
  maxHeight = 'none',
  pinFirstColumn = false,
  density = 'auto',
  bordered = true,
  className,
  children,
  ...props
}: TableProps) {
  const { ref: box, scrolls } = useOverflows();
  return (
    <TableContext value={{ pinFirstColumn, density }}>
      <div
        ref={box}
        // Something to scroll: the arrow keys must reach it. Nothing to scroll: no extra Tab stop.
        {...(scrolls ? { tabIndex: 0, role: 'group', 'aria-label': label } : {})}
        onScroll={(e) => {
          const box = e.currentTarget;
          box.dataset.scrolled = String(box.scrollLeft > 0);
        }}
        onFocus={pinFirstColumn ? clearPinnedColumns : undefined}
        style={{ '--table-max-height': maxHeight } as CSSProperties}
        className={cn(
          'group/table relative isolate focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus max-h-(--table-max-height) min-w-0 max-w-full scroll-pt-[40px] overflow-auto has-[tfoot]:scroll-pb-[48px] print:max-h-none print:overflow-visible',
          bordered && 'rounded-card border border-border bg-surface',
          className,
        )}
      >
        <table
          {...props}
          aria-label={label}
          className="w-full border-separate border-spacing-0 text-left"
        >
          {children}
        </table>
      </div>
    </TableContext>
  );
}

export function TableHead({ className, ...props }: ComponentPropsWithRef<'thead'>) {
  return (
    <SectionContext value="head">
      <thead {...props} className={cn('sticky top-0 z-20 print:static', className)} />
    </SectionContext>
  );
}

export function TableBody({ className, ...props }: ComponentPropsWithRef<'tbody'>) {
  return (
    <SectionContext value="body">
      <tbody {...props} className={cn('[&:last-of-type>tr:last-child>*]:border-b-0', className)} />
    </SectionContext>
  );
}

/** Totals: weight 600, at the bottom of the box while the rows scroll. */
export function TableFoot({ className, ...props }: ComponentPropsWithRef<'tfoot'>) {
  return (
    <SectionContext value="foot">
      <tfoot {...props} className={cn('sticky bottom-0 z-20 print:static', className)} />
    </SectionContext>
  );
}

export interface TableRowProps extends ComponentPropsWithRef<'tr'> {
  /** The row in hand: neutral tint and the amber marker. */
  selected?: boolean | undefined;
}

export function TableRow({ selected = false, className, ...props }: TableRowProps) {
  const section = useContext(SectionContext);
  return (
    <tr
      aria-current={selected || undefined}
      {...props}
      className={cn(
        // Opaque in every state: a pinned cell takes this background.
        section === 'head' && 'bg-surface-2',
        section === 'foot' && 'bg-surface',
        section === 'body' && (selected ? 'bg-selected' : 'bg-surface hover:bg-row-hover'),
        selected &&
          '[&>:first-child]:before:absolute [&>:first-child]:before:inset-y-0 [&>:first-child]:before:left-0 [&>:first-child]:before:w-[3px] [&>:first-child]:before:bg-signal',
        className,
      )}
    />
  );
}

function useCellClass(align: TableAlign, pinned: boolean) {
  const { pinFirstColumn, density } = useContext(TableContext);
  const section = useContext(SectionContext);
  return cn(
    section === 'head' ? HEAD_CELL : section === 'foot' ? FOOT_CELL : BODY_CELL,
    // Room for a 28 to 32 px control and its focus ring; a row of text keeps its height.
    section !== 'head' && 'py-[4px]',
    section !== 'head' && density === 'compact' && 'h-[32px]',
    section !== 'head' && density === 'comfortable' && 'compact:h-[40px]',
    align === 'right' ? NUMBER_CELL : 'text-left',
    pinFirstColumn && pinned ? PINNED_FIRST : 'first:relative',
  );
}

interface CellOptions {
  /** `right` for numbers, money and dates (tabular figures). Default left. */
  align?: TableAlign | undefined;
  /**
   * With `pinFirstColumn`, the first cell of each row is pinned. Pass false on a first cell that is
   * not in the first column (a second row of heads, under a head with `rowSpan`). Default true.
   */
  pinned?: boolean | undefined;
}

export interface TableHeaderCellProps
  extends Omit<ComponentPropsWithRef<'th'>, 'align' | 'width'>, CellOptions {
  /** Fixed width (CSS), e.g. "120px" or "20%". */
  width?: string | undefined;
}

export function TableHeaderCell({
  align = 'left',
  pinned = true,
  scope = 'col',
  width,
  style,
  className,
  ...props
}: TableHeaderCellProps) {
  const cell = useCellClass(align, pinned);
  return (
    <th
      {...props}
      scope={scope}
      style={width ? { width, ...style } : style}
      className={cn(cell, className)}
    />
  );
}

export interface TableCellProps
  extends Omit<ComponentPropsWithRef<'td'>, 'align' | 'width'>, CellOptions {
  /**
   * The cell names its row: a `<th scope="row">`. Default false. In a pinned first column its content
   * wraps at 18rem or 40% of the screen, whichever is less.
   */
  header?: boolean | undefined;
}

export function TableCell({
  align = 'left',
  pinned = true,
  header = false,
  className,
  children,
  ...props
}: TableCellProps) {
  const { pinFirstColumn } = useContext(TableContext);
  const section = useContext(SectionContext);
  const cell = useCellClass(align, pinned);
  return header ? (
    <th scope="row" {...props} className={cn(cell, section === 'body' && 'font-normal', className)}>
      {pinFirstColumn && pinned && (props.colSpan ?? 1) === 1 ? (
        <div className={PINNED_NAME}>{children}</div>
      ) : (
        children
      )}
    </th>
  ) : (
    <td {...props} className={cn(cell, className)}>
      {children}
    </td>
  );
}

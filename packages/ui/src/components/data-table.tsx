'use client';

import {
  columnFilteringFeature,
  columnVisibilityFeature,
  createColumnHelper,
  createFilteredRowModel,
  createSortedRowModel,
  filterFn_arrIncludesSome,
  filterFn_equals,
  filterFn_includesString,
  globalFilteringFeature,
  metaHelper,
  rowSelectionFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_basic,
  sortFn_datetime,
  sortFn_text,
  tableFeatures,
  useTable,
  type Cell,
  type ColumnDef,
  type ColumnFiltersState,
  type Row,
  type SortingState,
  type ColumnVisibilityState,
  type RowSelectionState,
  type RowData,
} from '@tanstack/react-table';
import {
  ArrowDown,
  ArrowUp,
  ChevronsUpDown,
  Columns3,
  Download,
  ListFilter,
  Rows3,
  Rows4,
  Save,
  X,
} from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { cn } from '../lib/cn';
import { newTabHref } from '../lib/row-link';
import { staggerDelay } from '../motion/presets';
import { usePreset } from '../motion/provider';
import { useThemeOptional } from '../theme/theme-provider';
import { useUiT } from '../i18n/use-ui-t';
import { Button, IconButton } from './button';
import { Chip } from './chip';
import { EmptyState } from './empty-state';
import { SearchField } from './input';
import { Menu, MenuCheckboxItem, MenuContent, MenuLabel, MenuSeparator, MenuTrigger } from './menu';
import { Popover, PopoverContent, PopoverTrigger } from './popover';
import { Checkbox } from './selection';
import { SkeletonRow } from './skeleton';
import { SwipeRow, type SwipeAction } from './swipe-row';

/* ------------------------------------------------------------------------------------------------
 * Features & column helper
 * ---------------------------------------------------------------------------------------------- */

export interface DataTableColumnMeta {
  /** Name in the column chooser, filter chips and CSV header. */
  label?: string;
  align?: 'left' | 'right';
  /** Fixed width (CSS), e.g. "120px" or "20%". */
  width?: string;
  /** Show as a filter chip with these options (multi-select). */
  filter?: { options: { value: string; label: string }[] };
  /** Inline edit. Commit returns nothing; the caller updates data optimistically. */
  editable?: {
    kind: 'text' | 'select';
    options?: { value: string; label: string }[];
    onCommit: (rowId: string, value: string) => void;
  };
  /** Value used for CSV export (defaults to the cell value). */
  exportValue?: (row: unknown) => string;
  /** Primary column: used as the title in phone cards. */
  primary?: boolean;
}

/**
 * Set membership for filter chips: keeps rows whose cell value is one of the selected options.
 * Use `filterFn: 'inSet'` on columns that declare `meta.filter`.
 */
function filterFn_inSet(
  row: { getValue: (id: string) => unknown },
  columnId: string,
  filterValue: unknown,
): boolean {
  if (!Array.isArray(filterValue) || filterValue.length === 0) return true;
  return filterValue.includes(String(row.getValue(columnId) ?? ''));
}
filterFn_inSet.autoRemove = (v: unknown) => !Array.isArray(v) || v.length === 0;

export const dataTableFeatures = tableFeatures({
  rowSortingFeature,
  columnFilteringFeature,
  globalFilteringFeature,
  rowSelectionFeature,
  columnVisibilityFeature,
  sortedRowModel: createSortedRowModel(),
  filteredRowModel: createFilteredRowModel(),
  sortFns: {
    alphanumeric: sortFn_alphanumeric,
    text: sortFn_text,
    datetime: sortFn_datetime,
    basic: sortFn_basic,
  },
  filterFns: {
    includesString: filterFn_includesString,
    arrIncludesSome: filterFn_arrIncludesSome,
    inSet: filterFn_inSet,
    equals: filterFn_equals,
  },
  columnMeta: metaHelper<DataTableColumnMeta>(),
});

export type DataTableFeatures = typeof dataTableFeatures;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- column value types vary per column
export type DataTableColumn<T extends RowData> = ColumnDef<DataTableFeatures, T, any>;

/** Column helper bound to the data-table feature set. */
export function createDataTableColumns<T extends RowData>() {
  return createColumnHelper<DataTableFeatures, T>();
}

/* ------------------------------------------------------------------------------------------------
 * Saved views
 * ---------------------------------------------------------------------------------------------- */
export interface DataTableViewState {
  sorting?: SortingState;
  columnFilters?: ColumnFiltersState;
  globalFilter?: string;
  columnVisibility?: ColumnVisibilityState;
}

export interface DataTableView {
  id: string;
  name: string;
  state: DataTableViewState;
}

/* ------------------------------------------------------------------------------------------------
 * Component
 * ---------------------------------------------------------------------------------------------- */
export interface DataTableProps<T extends RowData> {
  data: T[];
  columns: DataTableColumn<T>[];
  getRowId: (row: T) => string;
  /** Accessible name of the table. */
  label: string;
  views?: DataTableView[];
  defaultViewId?: string;
  onSaveView?: (view: DataTableView) => void;
  /** Rendered in the bulk bar when rows are selected. */
  bulkActions?: (selectedIds: string[], clear: () => void) => ReactNode;
  /** Open a row (Enter / click). Usually opens the inspector. */
  onRowOpen?: (row: T) => void;
  /**
   * The page a row stands for: Cmd, Ctrl, Shift or the middle button then open it in a new tab, as
   * on a link. A plain click and Enter still go to `onRowOpen`.
   */
  rowHref?: (row: T) => string | null;
  activeRowId?: string | null;
  searchPlaceholder?: string;
  /** File name for CSV export (without extension). Omit to hide export. */
  exportFileName?: string;
  empty?: ReactNode;
  loading?: boolean;
  /** Phone: custom card for a row. */
  renderMobileRow?: (row: T) => ReactNode;
  /** Phone: swipe actions for a row. */
  mobileActions?: (row: T) => SwipeAction[];
  /** Extra toolbar controls (right side). */
  toolbar?: ReactNode;
  className?: string | undefined;
  /** Hide selection checkboxes. */
  selectable?: boolean;
}

const openInNewTab = (href: string) => void window.open(href, '_blank', 'noopener');

export function DataTable<T extends RowData>({
  data,
  columns,
  getRowId,
  label,
  views,
  defaultViewId,
  onSaveView,
  bulkActions,
  onRowOpen,
  rowHref,
  activeRowId,
  searchPlaceholder,
  exportFileName,
  empty,
  loading,
  renderMobileRow,
  mobileActions,
  toolbar,
  className,
  selectable = true,
}: DataTableProps<T>) {
  const t = useUiT();
  const theme = useThemeOptional();
  const spring = usePreset('smooth');

  const initialView = views?.find((v) => v.id === defaultViewId) ?? views?.[0];
  const [viewId, setViewId] = useState<string | null>(initialView?.id ?? null);
  const [sorting, setSorting] = useState<SortingState>(initialView?.state.sorting ?? []);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>(
    initialView?.state.columnFilters ?? [],
  );
  const [globalFilter, setGlobalFilter] = useState<string>(initialView?.state.globalFilter ?? '');
  const [columnVisibility, setColumnVisibility] = useState<ColumnVisibilityState>(
    initialView?.state.columnVisibility ?? {},
  );
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [focusIndex, setFocusIndex] = useState(0);
  const uid = useId();
  const bodyRef = useRef<HTMLTableSectionElement>(null);

  const applyView = useCallback((v: DataTableView) => {
    setViewId(v.id);
    setSorting(v.state.sorting ?? []);
    setColumnFilters(v.state.columnFilters ?? []);
    setGlobalFilter(v.state.globalFilter ?? '');
    setColumnVisibility(v.state.columnVisibility ?? {});
  }, []);

  const table = useTable({
    features: dataTableFeatures,
    columns,
    data,
    getRowId: (row: T) => getRowId(row),
    state: { sorting, columnFilters, globalFilter, columnVisibility, rowSelection },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onGlobalFilterChange: setGlobalFilter,
    onColumnVisibilityChange: setColumnVisibility,
    onRowSelectionChange: setRowSelection,
    globalFilterFn: 'includesString',
    enableRowSelection: selectable,
  });

  const rows = table.getRowModel().rows;
  const selectedIds = Object.keys(rowSelection).filter((k) => rowSelection[k]);
  const clearSelection = useCallback(() => setRowSelection({}), []);

  // Has the current state drifted from the active saved view?
  const activeView = views?.find((v) => v.id === viewId);
  const dirty =
    !!activeView &&
    JSON.stringify({ s: sorting, f: columnFilters, g: globalFilter, c: columnVisibility }) !==
      JSON.stringify({
        s: activeView.state.sorting ?? [],
        f: activeView.state.columnFilters ?? [],
        g: activeView.state.globalFilter ?? '',
        c: activeView.state.columnVisibility ?? {},
      });

  const filterColumns = table.getAllLeafColumns().filter((c) => c.columnDef.meta?.filter);

  useEffect(() => {
    if (focusIndex >= rows.length) setFocusIndex(Math.max(0, rows.length - 1));
  }, [rows.length, focusIndex]);

  const focusRow = (i: number) => {
    const next = Math.max(0, Math.min(rows.length - 1, i));
    setFocusIndex(next);
    bodyRef.current?.querySelectorAll<HTMLTableRowElement>('tr[data-row]')[next]?.focus();
  };

  const onRowKeyDown = (
    e: KeyboardEvent<HTMLTableRowElement>,
    row: Row<DataTableFeatures, T>,
    i: number,
  ) => {
    if (e.target !== e.currentTarget) return; // inside an inline editor or control
    switch (e.key) {
      case 'ArrowDown':
      case 'j':
        e.preventDefault();
        focusRow(i + 1);
        break;
      case 'ArrowUp':
      case 'k':
        e.preventDefault();
        focusRow(i - 1);
        break;
      case 'Home':
        e.preventDefault();
        focusRow(0);
        break;
      case 'End':
        e.preventDefault();
        focusRow(rows.length - 1);
        break;
      case 'Enter': {
        e.preventDefault();
        const href = newTabHref({ ...e, button: 0 }, rowHref?.(row.original));
        if (href) openInNewTab(href);
        else onRowOpen?.(row.original);
        break;
      }
      case ' ':
      case 'x':
        if (!selectable) break;
        e.preventDefault();
        row.toggleSelected();
        break;
      case 'Escape':
        if (selectedIds.length) {
          e.preventDefault();
          clearSelection();
        }
        break;
    }
  };

  const exportCsv = () => {
    const cols = table.getVisibleLeafColumns();
    const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const header = cols.map((c) => esc(c.columnDef.meta?.label ?? c.id)).join(',');
    const lines = rows.map((r) =>
      cols
        .map((c) => {
          const meta = c.columnDef.meta;
          const v = meta?.exportValue
            ? meta.exportValue(r.original)
            : String(r.getValue(c.id) ?? '');
          return esc(v);
        })
        .join(','),
    );
    const blob = new Blob(['﻿' + [header, ...lines].join('\n')], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${exportFileName ?? 'export'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const compact = theme?.density === 'compact';

  /* ----------------------------------------------------------------- toolbar */
  const toolbarEl = (
    <div className="flex flex-col gap-3">
      {views && views.length > 0 && (
        <div className="flex min-w-0 items-center gap-1">
          <div
            role="tablist"
            aria-label={t('table.views')}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
              const tabs = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
              const i = tabs.indexOf(document.activeElement as HTMLButtonElement);
              if (i < 0) return;
              e.preventDefault();
              tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]?.focus();
            }}
            className="scrollbar-none -mx-1 flex min-w-0 items-center gap-1 overflow-x-auto px-1"
          >
            {views.map((v) => (
              <button
                key={v.id}
                role="tab"
                aria-selected={v.id === viewId}
                tabIndex={v.id === viewId ? 0 : -1}
                onClick={() => applyView(v)}
                className={cn(
                  'h-8 shrink-0 whitespace-nowrap rounded-full px-3 text-callout font-medium transition-colors duration-150',
                  v.id === viewId
                    ? 'bg-text text-bg'
                    : 'text-text-2 hover:bg-hover hover:text-text',
                )}
              >
                {v.name}
              </button>
            ))}
          </div>
          <AnimatePresence>
            {dirty && onSaveView && (
              <m.span
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.9 }}
                transition={spring}
              >
                <SaveViewButton
                  onSave={(name) => {
                    const v: DataTableView = {
                      id: `view-${Date.now()}`,
                      name,
                      state: { sorting, columnFilters, globalFilter, columnVisibility },
                    };
                    onSaveView(v);
                    setViewId(v.id);
                  }}
                />
              </m.span>
            )}
          </AnimatePresence>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <SearchField
          value={globalFilter}
          onValueChange={(v) => setGlobalFilter(v)}
          placeholder={searchPlaceholder ?? t('search')}
          aria-label={searchPlaceholder ?? t('search')}
          boxClassName="w-full sm:w-64"
        />
        {filterColumns.map((col) => {
          const meta = col.columnDef.meta!;
          const value = (col.getFilterValue() as string[] | undefined) ?? [];
          const name = meta.label ?? col.id;
          return (
            <FilterChip
              key={col.id}
              label={name}
              options={meta.filter!.options}
              counts={countBy(data, (r) => String((r as Record<string, unknown>)[col.id] ?? ''))}
              value={value}
              onChange={(v) => col.setFilterValue(v.length ? v : undefined)}
            />
          );
        })}
        {columnFilters.length > 0 && (
          <Button variant="ghost" size="sm" onClick={() => setColumnFilters([])}>
            {t('table.clearFilters')}
          </Button>
        )}
        <div className="ml-auto flex items-center gap-1">
          {toolbar}
          {theme && (
            <IconButton
              size="sm"
              className="hidden md:inline-flex"
              label={compact ? t('table.comfortable') : t('table.compact')}
              icon={compact ? <Rows3 /> : <Rows4 />}
              onClick={() => theme.setDensity(compact ? 'comfortable' : 'compact')}
            />
          )}
          <Menu>
            <MenuTrigger asChild>
              <IconButton
                size="sm"
                label={t('table.columns')}
                icon={<Columns3 />}
                className="hidden md:inline-flex"
              />
            </MenuTrigger>
            <MenuContent>
              <MenuLabel>{t('table.showColumns')}</MenuLabel>
              <MenuSeparator />
              {table
                .getAllLeafColumns()
                .filter((c) => c.getCanHide())
                .map((c) => (
                  <MenuCheckboxItem
                    key={c.id}
                    checked={c.getIsVisible()}
                    onCheckedChange={(v) => c.toggleVisibility(!!v)}
                    onSelect={(e) => e.preventDefault()}
                  >
                    {c.columnDef.meta?.label ?? c.id}
                  </MenuCheckboxItem>
                ))}
            </MenuContent>
          </Menu>
          {exportFileName && (
            <IconButton
              size="sm"
              label={t('table.export')}
              icon={<Download />}
              onClick={exportCsv}
            />
          )}
        </div>
      </div>
    </div>
  );

  /* ----------------------------------------------------------------- body */
  const body = loading ? (
    <div className="px-4">
      {Array.from({ length: 8 }, (_, i) => (
        <SkeletonRow key={i} className="border-b border-border last:border-0" />
      ))}
    </div>
  ) : rows.length === 0 ? (
    (empty ?? (
      <EmptyState
        illustration="search"
        title={t('table.noMatches')}
        description={t('table.noMatchesHint')}
        compact
      />
    ))
  ) : (
    <>
      <ul className="divide-y divide-border md:hidden" aria-label={label}>
        {rows.map((row, i) => {
          const content = (
            <button
              type="button"
              onClick={() => onRowOpen?.(row.original)}
              className="block w-full px-4 py-3 text-left active:bg-hover"
            >
              {renderMobileRow ? (
                renderMobileRow(row.original)
              ) : (
                <DefaultMobileRow
                  row={row}
                  renderCell={(cell) => <table.FlexRender cell={cell} />}
                />
              )}
            </button>
          );
          return (
            <m.li
              key={row.id}
              data-row-enter
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ ...spring, delay: staggerDelay(i) }}
            >
              {mobileActions ? (
                <SwipeRow actions={mobileActions(row.original)} label={rowName(row)}>
                  {content}
                </SwipeRow>
              ) : (
                content
              )}
            </m.li>
          );
        })}
      </ul>
      <div className="hidden overflow-x-auto md:block">
        <table
          aria-label={label}
          aria-rowcount={rows.length}
          className="w-full border-separate border-spacing-0 text-left"
        >
          <thead className="sticky top-0 z-10">
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {selectable && (
                  <th
                    scope="col"
                    className="w-10 border-b border-border bg-surface-2 pl-4 first:rounded-tl-card"
                  >
                    <Checkbox
                      aria-label={t('table.selectAll')}
                      checked={
                        table.getIsAllRowsSelected()
                          ? true
                          : table.getIsSomeRowsSelected()
                            ? 'indeterminate'
                            : false
                      }
                      onCheckedChange={() => table.toggleAllRowsSelected()}
                    />
                  </th>
                )}
                {hg.headers.map((header) => {
                  const meta = header.column.columnDef.meta;
                  const sorted = header.column.getIsSorted();
                  const canSort = header.column.getCanSort();
                  return (
                    <th
                      key={header.id}
                      scope="col"
                      aria-sort={
                        sorted === 'asc'
                          ? 'ascending'
                          : sorted === 'desc'
                            ? 'descending'
                            : undefined
                      }
                      style={meta?.width ? { width: meta.width } : undefined}
                      className={cn(
                        'h-9 whitespace-nowrap border-b border-border bg-surface-2 px-3 text-caption font-medium text-text-2 first:pl-4 last:pr-4 first:rounded-tl-card last:rounded-tr-card',
                        meta?.align === 'right' && 'text-right',
                      )}
                    >
                      {header.isPlaceholder ? null : canSort ? (
                        <button
                          type="button"
                          onClick={header.column.getToggleSortingHandler()}
                          className={cn(
                            'group inline-flex items-center gap-1 rounded-xs hover:text-text',
                            meta?.align === 'right' && 'flex-row-reverse',
                            sorted && 'text-text',
                          )}
                        >
                          <table.FlexRender header={header} />
                          <span className="[&_svg]:size-3">
                            {sorted === 'asc' ? (
                              <ArrowUp aria-hidden="true" />
                            ) : sorted === 'desc' ? (
                              <ArrowDown aria-hidden="true" />
                            ) : (
                              <ChevronsUpDown
                                aria-hidden="true"
                                // Faint at rest: a sortable header must show itself without a hover.
                                className="opacity-40 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                              />
                            )}
                          </span>
                        </button>
                      ) : (
                        <table.FlexRender header={header} />
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody ref={bodyRef}>
            {rows.map((row, i) => {
              const selected = row.getIsSelected();
              const active = activeRowId === row.id;
              return (
                <m.tr
                  key={row.id}
                  data-row
                  data-row-enter
                  tabIndex={i === focusIndex ? 0 : -1}
                  aria-selected={selectable ? selected : undefined}
                  onFocus={() => setFocusIndex(i)}
                  onKeyDown={(e) => onRowKeyDown(e, row, i)}
                  onClick={(e) => {
                    const href = newTabHref(e, rowHref?.(row.original));
                    if (href) openInNewTab(href);
                    else onRowOpen?.(row.original);
                  }}
                  onAuxClick={(e) => {
                    const href = e.button === 1 && newTabHref(e, rowHref?.(row.original));
                    if (href) openInNewTab(href);
                  }}
                  // The middle button would start the browser's scroll mode instead of clicking.
                  onMouseDown={(e) => {
                    if (e.button === 1 && newTabHref(e, rowHref?.(row.original)))
                      e.preventDefault();
                  }}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ ...spring, delay: staggerDelay(i) }}
                  className={cn(
                    'group/row outline-none transition-colors duration-100',
                    onRowOpen && 'cursor-pointer',
                    selected ? 'bg-selected' : active ? 'bg-hover' : 'hover:bg-hover',
                    'focus-visible:bg-hover focus-visible:[&>td:first-child]:shadow-[inset_2px_0_0_var(--sh-accent)]',
                  )}
                >
                  {selectable && (
                    <td
                      className="w-10 border-b border-border pl-4"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Checkbox
                        aria-label={t('table.selectRow')}
                        // The name stays short; the row's primary cell says which row it is.
                        aria-describedby={`${uid}-row-${i}`}
                        checked={selected}
                        tabIndex={-1}
                        onClick={row.getToggleSelectedHandler()}
                      />
                    </td>
                  )}
                  {row.getVisibleCells().map((cell) => {
                    const meta = cell.column.columnDef.meta;
                    return (
                      <td
                        key={cell.id}
                        id={cell === primaryCell(row) ? `${uid}-row-${i}` : undefined}
                        className={cn(
                          'whitespace-nowrap border-b border-border px-3 text-body first:pl-4 last:pr-4',
                          compact ? 'h-10' : 'h-14',
                          meta?.align === 'right' && 'num text-right',
                        )}
                      >
                        {meta?.editable ? (
                          <EditableCell
                            value={String(cell.getValue() ?? '')}
                            editable={meta.editable}
                            rowId={row.id}
                            label={meta.label ?? cell.column.id}
                            display={<table.FlexRender cell={cell} />}
                          />
                        ) : (
                          <table.FlexRender cell={cell} />
                        )}
                      </td>
                    );
                  })}
                </m.tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );

  return (
    <div className={cn('flex flex-col gap-4', className)}>
      {toolbarEl}
      <div className="rounded-card border border-border bg-surface shadow-card">{body}</div>
      <p className="sr-only" aria-live="polite">
        {t('table.rowCount', { count: rows.length })}
      </p>
      {bulkActions && (
        <>
          {/* Room under the table so the floating bar never covers the last rows. */}
          {selectedIds.length > 0 && <div aria-hidden="true" className="h-16" />}
          <BulkBar count={selectedIds.length} onClear={clearSelection}>
            {bulkActions(selectedIds, clearSelection)}
          </BulkBar>
        </>
      )}
    </div>
  );
}

function primaryCell<T extends RowData>(row: Row<DataTableFeatures, T>) {
  const cells = row.getVisibleCells();
  return cells.find((c) => c.column.columnDef.meta?.primary) ?? cells[0];
}

/** The row's name for screen readers, when its primary value is plain text. */
function rowName<T extends RowData>(row: Row<DataTableFeatures, T>): string | undefined {
  const value = primaryCell(row)?.getValue();
  return typeof value === 'string' && value ? value : undefined;
}

function countBy<T>(data: T[], key: (r: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of data) {
    const k = key(r);
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

/**
 * The card shows each value the way the table cell does (labels, names, badges), never the raw value;
 * an empty value is left out. The whole card is one button, so a table with controls in these cells
 * gives its own `renderMobileRow`.
 */
function DefaultMobileRow<T extends RowData>({
  row,
  renderCell,
}: {
  row: Row<DataTableFeatures, T>;
  renderCell: (cell: Cell<DataTableFeatures, T, unknown>) => ReactNode;
}) {
  const cells = row.getVisibleCells();
  const primary = primaryCell(row);
  const rest = cells.filter((c) => c !== primary).slice(0, 2);
  const show = (c: Cell<DataTableFeatures, T, unknown>) => {
    const value = c.getValue();
    return value === null || value === undefined || value === '' ? null : renderCell(c);
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="text-body font-medium">{primary ? show(primary) : null}</div>
      <div className="flex flex-wrap gap-x-3 text-callout text-text-2">
        {rest.map((c) => (
          <span key={c.id}>{show(c)}</span>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Filter chip with options popover
 * ---------------------------------------------------------------------------------------------- */
function FilterChip({
  label,
  options,
  counts,
  value,
  onChange,
}: {
  label: string;
  options: { value: string; label: string }[];
  counts: Record<string, number>;
  value: string[];
  onChange: (v: string[]) => void;
}) {
  const t = useUiT();
  const summary =
    value.length === 0
      ? label
      : value.length === 1
        ? `${label}: ${options.find((o) => o.value === value[0])?.label ?? value[0]}`
        : `${label}: ${value.length}`;
  return (
    <Popover>
      <Chip
        selected={value.length > 0}
        icon={<ListFilter aria-hidden="true" />}
        wrapButton={(b) => <PopoverTrigger asChild>{b}</PopoverTrigger>}
        {...(value.length > 0 ? { onRemove: () => onChange([]) } : {})}
      >
        {summary}
      </Chip>
      <PopoverContent className="w-64 p-1.5" aria-label={t('table.filterBy', { column: label })}>
        <div role="group" aria-label={label} className="flex max-h-72 flex-col overflow-y-auto">
          {options.map((o) => {
            const checked = value.includes(o.value);
            return (
              <label
                key={o.value}
                className="flex h-9 cursor-pointer items-center gap-2.5 rounded-control px-2 hover:bg-hover"
              >
                <Checkbox
                  checked={checked}
                  onCheckedChange={() =>
                    onChange(checked ? value.filter((v) => v !== o.value) : [...value, o.value])
                  }
                />
                <span className="flex-1 truncate text-body">{o.label}</span>
                <span className="num text-callout text-text-2">{counts[o.value] ?? 0}</span>
              </label>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Inline edit
 * ---------------------------------------------------------------------------------------------- */
function EditableCell({
  value,
  editable,
  rowId,
  label,
  display,
}: {
  value: string;
  editable: NonNullable<DataTableColumnMeta['editable']>;
  rowId: string;
  label: string;
  display: ReactNode;
}) {
  const t = useUiT();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const ref = useRef<HTMLInputElement & HTMLSelectElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  // Blur is the only thing that saves. Escape marks the edit dropped before the field goes away.
  const cancelled = useRef(false);
  const refocus = useRef(false);

  useEffect(() => {
    if (editing) {
      cancelled.current = false;
      setDraft(value);
      requestAnimationFrame(() => ref.current?.focus());
    } else if (refocus.current) {
      refocus.current = false;
      button.current?.focus();
    }
  }, [editing, value]);

  const commit = () => {
    setEditing(false);
    if (cancelled.current) return;
    if (draft !== value) editable.onCommit(rowId, draft);
  };

  if (!editing) {
    return (
      <button
        ref={button}
        type="button"
        aria-label={t('table.editCell', { column: label, value })}
        onClick={(e) => {
          e.stopPropagation();
          setEditing(true);
        }}
        onKeyDown={(e) => e.stopPropagation()}
        className="-mx-1.5 rounded-control px-1.5 py-1 text-left underline decoration-border-strong decoration-dashed underline-offset-4 hover:bg-surface-2 hover:decoration-text-3 focus-visible:decoration-text-3"
      >
        {display}
      </button>
    );
  }

  const common = {
    onClick: (e: React.MouseEvent) => e.stopPropagation(),
    onBlur: commit,
    onKeyDown: (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
        e.preventDefault();
        refocus.current = true;
        ref.current?.blur();
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelled.current = true;
        refocus.current = true;
        setEditing(false);
      }
    },
    'aria-label': label,
    className:
      'h-8 w-full min-w-24 rounded-control border border-accent bg-surface px-2 text-body outline-none ring-3 ring-accent-soft',
  };

  return editable.kind === 'select' ? (
    <select ref={ref} value={draft} onChange={(e) => setDraft(e.target.value)} {...common}>
      {editable.options?.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  ) : (
    <input ref={ref} value={draft} onChange={(e) => setDraft(e.target.value)} {...common} />
  );
}

/* ------------------------------------------------------------------------------------------------
 * Bulk bar: rises from the bottom when rows are selected
 * ---------------------------------------------------------------------------------------------- */
export function BulkBar({
  count,
  onClear,
  children,
}: {
  count: number;
  onClear: () => void;
  children: ReactNode;
}) {
  const t = useUiT();
  const spring = usePreset('smooth');
  return (
    <AnimatePresence>
      {count > 0 && (
        <m.div
          role="toolbar"
          aria-label={t('table.bulkActions')}
          initial={{ y: 96, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: 96, opacity: 0 }}
          transition={spring}
          className="material fixed inset-x-3 bottom-[calc(76px+env(safe-area-inset-bottom))] z-30 mx-auto flex max-w-xl items-center gap-2 rounded-sheet border border-border px-3 py-2 shadow-modal md:bottom-6"
        >
          <span className="num whitespace-nowrap px-2 text-body font-medium">
            {t('table.selected', { count })}
          </span>
          <div className="flex flex-1 items-center justify-end gap-1.5 overflow-x-auto">
            {children}
          </div>
          <IconButton
            size="sm"
            label={t('table.clearSelection')}
            shortcut="esc"
            icon={<X />}
            onClick={onClear}
          />
        </m.div>
      )}
    </AnimatePresence>
  );
}

function SaveViewButton({ onSave }: { onSave: (name: string) => void }) {
  const t = useUiT();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost" leading={<Save />} className="text-accent-ink">
          {t('table.saveView')}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            onSave(name.trim());
            setName('');
            setOpen(false);
          }}
          className="flex flex-col gap-3"
        >
          <label className="flex flex-col gap-1.5 text-callout font-medium">
            {t('table.viewName')}
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="h-9 rounded-control border border-border bg-surface px-3 text-body font-normal outline-none focus:border-accent focus:ring-3 focus:ring-accent-soft"
            />
          </label>
          <Button type="submit" variant="primary" size="sm">
            {t('table.saveView')}
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

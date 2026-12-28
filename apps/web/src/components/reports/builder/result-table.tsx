'use client';

import { isNumeric, showCell, type FieldType } from '@solarhr/module-reports/client';
import {
  Banner,
  createDataTableColumns,
  DataTable,
  EmptyState,
  type DataTableColumn,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import type { BuiltData } from './types';

type ResultRow = BuiltData['rows'][number] & { rowKey: string };

const numeric = (type: FieldType) => type !== 'choice' && isNumeric(type);

/** The rows of a built report, with what was left out said above them. */
export function ResultTable({
  data,
  label,
  shared = false,
}: {
  data: BuiltData;
  label: string;
  /** Someone else's definition: it always reads by the viewer's own access. */
  shared?: boolean;
}) {
  const t = useTranslations('reports.builder');
  const columns = useMemo(() => {
    const helper = createDataTableColumns<ResultRow>();
    const primary = data.columns.find((c) => c.key === 'name') ?? data.columns[0];
    return data.columns.map((column): DataTableColumn<ResultRow> =>
      helper.accessor(
        (row) => {
          const value = row[column.key];
          if (value === null || value === undefined) return '';
          return column.type === 'money' && /^-?\d+$/.test(String(value)) ? Number(value) : value;
        },
        {
          id: column.key,
          header: column.label,
          cell: (info) => (
            <span className={numeric(column.type) ? 'num' : undefined}>
              {showCell(column.type, info.row.original[column.key])}
            </span>
          ),
          meta: {
            label: column.label,
            primary: column.key === primary?.key,
            ...(numeric(column.type) ? { align: 'right' as const } : {}),
          },
        },
      ),
    );
  }, [data.columns]);
  const rows = useMemo(
    () => data.rows.map((row, i): ResultRow => ({ ...row, rowKey: String(i) })),
    [data.rows],
  );
  return (
    <div className="flex flex-col gap-3">
      {data.truncated && (
        <Banner tone="warning" title={t(data.truncated === 'result' ? 'cutResult' : 'cutSource')} />
      )}
      {data.notes.map((note) => (
        <Banner key={note} tone="warning" title={note} />
      ))}
      {shared && <Banner tone="info" title={t('ownAccess')} />}
      {!shared && data.dropped && <Banner tone="info" title={t('dropped')} />}
      <p className="text-callout text-text-2" data-testid="builder-count">
        {data.total > data.rows.length
          ? t('capped', { shown: data.rows.length, total: data.total })
          : t('rows', { count: data.total })}
      </p>
      {data.total === 0 ? (
        <EmptyState illustration="search" title={t('noRows')} description={t('noRowsHint')} />
      ) : (
        <div data-testid="builder-table">
          <DataTable
            data={rows}
            columns={columns}
            getRowId={(row) => row.rowKey}
            label={label}
            selectable={false}
            renderMobileRow={(row) => (
              <span className="flex flex-col gap-0.5">
                {data.columns.map((column) => (
                  <span key={column.key} className="flex justify-between gap-3">
                    <span className="text-callout text-text-2">{column.label}</span>
                    <span className="min-w-0 break-words text-right text-callout">
                      {showCell(column.type, row[column.key])}
                    </span>
                  </span>
                ))}
              </span>
            )}
          />
        </div>
      )}
    </div>
  );
}

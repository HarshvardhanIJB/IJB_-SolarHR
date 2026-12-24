'use client';

import { formatCell, isNumeric } from '@solarhr/module-reports/client';
import {
  Button,
  Card,
  createDataTableColumns,
  DataTable,
  DatePicker,
  type DataTableColumn,
  Field,
  MonthPicker,
  Page,
  PageHeader,
  Select,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { FileSpreadsheet, FileText } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { saveBase64 } from '../payroll-outputs/hooks';
import { FilesPanel } from './files-panel';
import { useErrorText, type ReportColumn, type ReportData } from './hooks';

const ALL = '__all';
type ReportRow = ReportData['rows'][number] & { key: string };

/** A sortable value: money as whole paise would overflow nothing a report holds. */
const sortValue = (column: ReportColumn, row: ReportRow) => {
  const value = row[column.key];
  if (value === null || value === undefined) return '';
  return column.type === 'money' ? Number(value) : value;
};

/** One report: its filters (kept in the address), the rows, and the two ways to take them away. */
export function ReportPage({ id }: { id: string }) {
  const t = useTranslations('reports');
  const errorText = useErrorText();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const utils = trpc.useUtils();
  const filters = useMemo(() => Object.fromEntries(search.entries()), [search]);
  const report = trpc.reports.run.useQuery(
    { id, filters },
    { retry: false, placeholderData: (previous) => previous },
  );
  const exporter = trpc.reports.export.useMutation({
    onSuccess: (out) => {
      if (out.kind === 'file') {
        saveBase64(out.base64, out.fileName, out.mediaType);
        toast({ title: t('downloaded', { count: out.rows }), tone: 'positive' });
      } else {
        toast({ title: t('queued', { count: out.rows }) });
        void utils.reports.exports.invalidate();
      }
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const data = report.data;

  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(search.toString());
    if (value && value !== ALL) next.set(key, value);
    else next.delete(key);
    router.replace(next.size > 0 ? `${pathname}?${next.toString()}` : pathname, { scroll: false });
  };

  const columns = useMemo(() => {
    const helper = createDataTableColumns<ReportRow>();
    const primary = data?.columns.find((c) => c.key === 'name') ?? data?.columns[0];
    return (data?.columns ?? []).map((column): DataTableColumn<ReportRow> =>
      helper.accessor((row) => sortValue(column, row), {
        id: column.key,
        header: column.header,
        cell: (info) => (
          <span className={isNumeric(column.type) ? 'num' : undefined}>
            {formatCell(column.type, info.row.original[column.key])}
          </span>
        ),
        meta: {
          label: column.header,
          primary: column.key === primary?.key,
          ...(isNumeric(column.type) ? { align: 'right' as const } : {}),
        },
      }),
    );
  }, [data?.columns]);
  const rows = useMemo(
    () => (data?.rows ?? []).map((row, i): ReportRow => ({ ...row, key: String(i) })),
    [data?.rows],
  );
  const applied = data?.filters ?? {};

  return (
    <Page>
      <PageHeader
        title={data?.title ?? t('title')}
        subtitle={data?.note}
        back={{ href: '/staff/reports', label: t('title') }}
        actions={
          data && data.total > 0 ? (
            <>
              <Button
                variant="secondary"
                leading={<FileText />}
                loading={exporter.isPending && exporter.variables?.format === 'pdf'}
                onClick={() => exporter.mutate({ id, filters, format: 'pdf' })}
                data-testid="export-pdf"
              >
                {t('pdf')}
              </Button>
              <Button
                leading={<FileSpreadsheet />}
                loading={exporter.isPending && exporter.variables?.format === 'xlsx'}
                onClick={() => exporter.mutate({ id, filters, format: 'xlsx' })}
                data-testid="export-excel"
              >
                {t('excel')}
              </Button>
            </>
          ) : undefined
        }
      />
      <div className="flex flex-col gap-6">
        {data && data.filterViews.length > 0 && (
          <Card padding="md">
            <div className="flex flex-wrap items-end gap-4">
              {data.filterViews.map((filter) => (
                <Field key={filter.key} label={filter.label}>
                  {filter.type === 'date' ? (
                    <DatePicker
                      aria-label={filter.label}
                      clearable={!filter.required}
                      value={applied[filter.key] ?? null}
                      onValueChange={(d) => setFilter(filter.key, d ?? '')}
                      today={data.today}
                    />
                  ) : filter.type === 'month' ? (
                    <MonthPicker
                      aria-label={filter.label}
                      clearable={!filter.required}
                      value={applied[filter.key] ?? null}
                      onValueChange={(m) => setFilter(filter.key, m ?? '')}
                      today={data.today}
                    />
                  ) : (
                    <Select
                      aria-label={filter.label}
                      className="w-56 max-w-full"
                      value={applied[filter.key] ?? ALL}
                      onValueChange={(v) => setFilter(filter.key, v)}
                      options={[
                        ...(filter.required ? [] : [{ value: ALL, label: t('all') }]),
                        ...(filter.options ?? []),
                      ]}
                    />
                  )}
                </Field>
              ))}
            </div>
          </Card>
        )}
        {report.isLoading && <Skeleton className="h-64" rounded="card" />}
        {report.isError && <LoadError query={report} title={errorText(report.error)} />}
        {data && (
          <>
            <p className="text-callout text-text-2" data-testid="report-count">
              {data.total > data.rows.length
                ? t('capped', { shown: data.rows.length, total: data.total })
                : t('rows', { count: data.total })}
            </p>
            {data.total > 0 && (
              <div data-testid="report-table">
                <DataTable
                  data={rows}
                  columns={columns}
                  getRowId={(row) => row.key}
                  label={data.title}
                  selectable={false}
                  renderMobileRow={(row) => (
                    <span className="flex flex-col gap-0.5">
                      {data.columns.map((column) => (
                        <span key={column.key} className="flex justify-between gap-3">
                          <span className="text-callout text-text-2">{column.header}</span>
                          <span className="min-w-0 break-words text-right text-callout">
                            {formatCell(column.type, row[column.key])}
                          </span>
                        </span>
                      ))}
                    </span>
                  )}
                />
              </div>
            )}
          </>
        )}
        <FilesPanel />
      </div>
    </Page>
  );
}

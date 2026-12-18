'use client';

import {
  Button,
  Card,
  CardHeader,
  DatePicker,
  Page,
  PageHeader,
  Skeleton,
  StatTile,
  formatDate,
  Tile,
  TileGrid,
} from '@solarhr/ui';
import { BarChart, seriesColor } from '@solarhr/ui/charts';
import type { HeadcountData } from '@solarhr/module-org';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { LoadError } from '../load-error';
import { useErrorText } from '../org/hooks';
import { NoAccess } from '../org/no-access';
import { OrgSectionNav } from '../org/section-nav';

type Figure = 'approved' | 'filled' | 'open' | 'frozen';
const figures: Figure[] = ['approved', 'filled', 'open', 'frozen'];

/** Link to the positions behind a figure (own page: department, grade and which figure). */
export function seatsHref(
  show: Figure,
  filter: { department?: string; grade?: string },
  asOf: string,
): string {
  const params = new URLSearchParams({ show });
  if (filter.department) params.set('department', filter.department);
  if (filter.grade) params.set('grade', filter.grade);
  if (asOf) params.set('asOf', asOf);
  return `/staff/organisation/headcount/seats?${params.toString()}`;
}

/** Organisation → Headcount: approved, filled and open seats by department and by grade. */
export function HeadcountPage() {
  const today = useOrgToday();
  const t = useTranslations('org.headcount');
  const locale = useLocale();
  const errorText = useErrorText();
  const [asOf, setAsOf] = useState('');
  useEffect(() => {
    setAsOf(new URLSearchParams(window.location.search).get('asOf') ?? '');
  }, []);
  const changeAsOf = (next: string) => {
    setAsOf(next);
    const url = new URL(window.location.href);
    if (next && next !== today) url.searchParams.set('asOf', next);
    else url.searchParams.delete('asOf');
    window.history.replaceState(window.history.state, '', url);
  };
  const query = trpc.org.headcount.get.useQuery(asOf ? { asOf } : undefined, { retry: false });
  const data = query.data;

  if (query.isError && query.error.data?.code === 'FORBIDDEN') {
    return (
      <Page>
        <OrgSectionNav />
        <NoAccess />
      </Page>
    );
  }
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-44">
              <DatePicker
                clearable={false}
                aria-label={`${t('asOf')}: ${formatDate(asOf || today, locale)}`}
                value={asOf || today}
                onValueChange={(v) => changeAsOf(v ?? today)}
              />
            </div>
            {asOf && asOf !== today && (
              <Button size="sm" onClick={() => changeAsOf(today)}>
                {t('today')}
              </Button>
            )}
          </div>
        }
      />
      <OrgSectionNav />
      {query.isError && (
        <LoadError query={query} title={t('loadFailed')}>
          {errorText(query.error)}
        </LoadError>
      )}
      {query.isLoadingError ? null : !data ? (
        <Skeleton className="h-96 w-full" rounded="card" />
      ) : (
        <Plan data={data} asOf={asOf} />
      )}
    </Page>
  );
}

function Plan({ data, asOf }: { data: HeadcountData; asOf: string }) {
  const t = useTranslations('org.headcount');
  const { plan } = data;
  const deptName = useMemo(() => new Map(data.departments.map((d) => [d.id, d.name])), [data]);
  const gradeCode = useMemo(() => new Map(data.grades.map((g) => [g.id, g.code])), [data]);
  const deptRows = plan.byDepartment.filter((r) => deptName.has(r.id));
  const gradeRows = plan.byGrade.filter((r) => r.approved + r.frozen > 0);

  return (
    <div className="flex flex-col gap-6" data-testid="headcount-plan">
      <TileGrid>
        {figures.map((figure) => (
          <StatTile
            key={figure}
            label={t(`figures.${figure}`)}
            value={plan.total[figure]}
            hint={t(`hints.${figure}`)}
            href={seatsHref(figure, {}, asOf)}
            linkComponent={Link}
          />
        ))}
      </TileGrid>
      <TileGrid>
        <Tile span={2}>
          <Card>
            <CardHeader title={t('chart.byDepartment')} />
            <DepartmentBars
              rows={deptRows.map((r) => ({
                key: r.id,
                name: deptName.get(r.id) ?? '',
                filled: r.filled,
                open: r.open,
              }))}
              labels={{ filled: t('figures.filled'), open: t('figures.open') }}
            />
          </Card>
        </Tile>
        <Tile span={2}>
          <BarChart
            title={t('chart.byGrade')}
            data={gradeRows.map((r) => ({
              name: gradeCode.get(r.id) ?? '',
              filled: r.filled,
              open: r.open,
            }))}
            x="name"
            series={[
              { key: 'filled', label: t('figures.filled') },
              { key: 'open', label: t('figures.open') },
            ]}
            // Counts are whole numbers: the axis labels no fractions.
            format={(n) => (Number.isInteger(n) ? String(n) : '')}
            height={260}
          />
        </Tile>
      </TileGrid>
      <PlanTable
        title={t('byDepartment')}
        label={t('cols.department')}
        rows={deptRows.map((r) => ({
          key: r.id,
          name: deptName.get(r.id) ?? '',
          row: r,
          filter: { department: r.id },
        }))}
        total={plan.total}
        asOf={asOf}
        testId="table-departments"
      />
      <PlanTable
        title={t('byGrade')}
        label={t('cols.grade')}
        rows={gradeRows.map((r) => ({
          key: r.id,
          name: gradeCode.get(r.id) ?? '',
          row: r,
          filter: { grade: r.id },
        }))}
        total={plan.total}
        asOf={asOf}
        testId="table-grades"
      />
      <p className="text-callout text-text-2">{t('definition')}</p>
    </div>
  );
}

interface PlanRow {
  key: string;
  name: string;
  row: { approved: number; filled: number; open: number; frozen: number; planned: number };
  filter: { department?: string; grade?: string };
}

function PlanTable({
  title,
  label,
  rows,
  total,
  asOf,
  testId,
}: {
  title: string;
  label: string;
  rows: PlanRow[];
  total: PlanRow['row'];
  asOf: string;
  testId: string;
}) {
  const t = useTranslations('org.headcount');
  const cell = (value: number, figure: Figure, filter: PlanRow['filter'], name: string) =>
    value === 0 ? (
      <span className="num text-text-2">0</span>
    ) : (
      <Link
        href={seatsHref(figure, filter, asOf)}
        aria-label={t('open', { figure: t(`figures.${figure}`), name, count: value })}
        className="num rounded-control px-1 font-medium text-accent-ink underline-offset-2 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-accent-soft"
      >
        {value}
      </Link>
    );
  return (
    <Card>
      <CardHeader title={title} />
      <div className="overflow-x-auto">
        <table className="w-full min-w-[480px] text-left text-body" data-testid={testId}>
          <caption className="sr-only">{title}</caption>
          <thead>
            <tr className="border-b border-border text-callout text-text-2">
              <th scope="col" className="py-2 pr-4 font-medium">
                {label}
              </th>
              {figures.map((f) => (
                <th key={f} scope="col" className="px-2 py-2 text-right font-medium">
                  {t(`figures.${f}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ key, name, row, filter }) => (
              <tr key={key} className="border-b border-border last:border-0">
                <th scope="row" className="py-2 pr-4 font-normal">
                  {name}
                </th>
                {figures.map((f) => (
                  <td key={f} className="px-2 py-2 text-right">
                    {cell(row[f], f, filter, name)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-border-strong font-semibold">
              <th scope="row" className="py-2 pr-4">
                {t('total')}
              </th>
              {figures.map((f) => (
                <td key={f} className="px-2 py-2 text-right">
                  {cell(total[f], f, {}, t('total'))}
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
    </Card>
  );
}

/**
 * Filled and open seats per department as horizontal bars with every department named. The chart
 * component in `@solarhr/ui/charts` cannot do this yet: its value axis gives no whole-number
 * ticks and its category axis drops labels that do not fit (no angle, wrap or horizontal layout).
 */
function DepartmentBars({
  rows,
  labels,
}: {
  rows: { key: string; name: string; filled: number; open: number }[];
  labels: { filled: string; open: string };
}) {
  const max = Math.max(1, ...rows.map((r) => r.filled + r.open));
  return (
    <ul className="mt-4 flex flex-col gap-2" data-testid="department-bars">
      <li className="flex items-center gap-4 text-caption text-text-2" aria-hidden="true">
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-full" style={{ background: seriesColor(0) }} />
          {labels.filled}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-full" style={{ background: seriesColor(1) }} />
          {labels.open}
        </span>
      </li>
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3">
          <span className="truncate text-callout" title={r.name}>
            {r.name}
          </span>
          <span className="flex h-3 overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
            <span style={{ width: `${(r.filled / max) * 100}%`, background: seriesColor(0) }} />
            <span style={{ width: `${(r.open / max) * 100}%`, background: seriesColor(1) }} />
          </span>
          <span className="num text-callout text-text-2">
            {r.filled} / {r.open}
            <span className="sr-only">
              {' '}
              {labels.filled} / {labels.open}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

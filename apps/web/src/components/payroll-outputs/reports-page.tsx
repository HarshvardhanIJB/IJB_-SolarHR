'use client';

import { financialYear } from '@solarhr/module-statutory/client';
import {
  Banner,
  Button,
  Card,
  EmptyState,
  Field,
  MonthPicker,
  Page,
  PageHeader,
  SegmentedControl,
  Select,
  Skeleton,
  Tile,
  TileGrid,
  toast,
} from '@solarhr/ui';
import { BarChart } from '@solarhr/ui/charts';
import { FileSpreadsheet } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { useRunTitle } from '../payroll-run/hooks';
import { PayrollSectionNav } from '../payroll-run/section-nav';
import { LoadError } from '../load-error';
import { saveBase64, useErrorText, useMoney, useOutputsAccess } from './hooks';

const DIMENSIONS = ['department', 'grade', 'entity', 'location'] as const;
type Dimension = (typeof DIMENSIONS)[number];

/** Cost to company, gross, the employer's contributions and headcount by department, grade, entity or location. Aggregates only. */
export function ReportsPage() {
  const t = useTranslations('payrollOutputs.reports');
  const errorText = useErrorText();
  const money = useMoney();
  const access = useOutputsAccess();
  const today = useOrgToday();
  const title = useRunTitle();
  const [dimension, setDimension] = useState<Dimension>('department');
  const [mode, setMode] = useState<'run' | 'range'>('range');
  const [runId, setRunId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const runs = trpc.payrollRun.runs.list.useQuery(
    { includeCancelled: false },
    { retry: false, enabled: access.cost },
  );
  const locked = useMemo(
    () => (runs.data ?? []).filter((r) => r.status === 'locked' || r.status === 'paid'),
    [runs.data],
  );
  // April of the financial year today is in, so January to March still reach back to last April.
  const fromValue = from || financialYear(today).from.slice(0, 7);
  const toValue = to || today.slice(0, 7);
  const run = runId || locked[0]?.id || '';
  const input =
    mode === 'run'
      ? run
        ? { dimension, runId: run }
        : null
      : { dimension, from: `${fromValue}-01`, to: `${toValue}-01` };
  const report = trpc.payrollOutputs.cost.report.useQuery(input ?? { dimension }, {
    retry: false,
    enabled: access.cost && input !== null,
  });
  const exporter = trpc.payrollOutputs.cost.export.useMutation({
    onSuccess: (file) =>
      saveBase64(
        file.base64,
        file.fileName,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const data = report.data;
  // Whole rupees, for the chart's axis only; the tables show the exact paise.
  const chart = (data?.groups ?? []).map((g) => ({
    group: g.label,
    cost: Number(BigInt(g.cost) / 100n),
    gross: Number(BigInt(g.gross) / 100n),
  }));
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          access.cost && input ? (
            <Button
              leading={<FileSpreadsheet />}
              loading={exporter.isPending}
              onClick={() => exporter.mutate(input)}
              data-testid="cost-export"
            >
              {t('export')}
            </Button>
          ) : undefined
        }
      />
      <PayrollSectionNav />
      {access.ready && !access.cost && <Banner tone="info" title={t('noRight')} />}
      {access.cost && (
        <div className="flex flex-col gap-6">
          <Card padding="md">
            <div className="flex flex-wrap items-end gap-4">
              <SegmentedControl
                aria-label={t('dimension')}
                value={dimension}
                onValueChange={setDimension}
                options={DIMENSIONS.map((d) => ({ value: d, label: t(`dim.${d}`) }))}
              />
              <SegmentedControl
                aria-label={t('scope')}
                value={mode}
                onValueChange={setMode}
                options={[
                  { value: 'range', label: t('range') },
                  { value: 'run', label: t('oneRun') },
                ]}
              />
              {mode === 'range' ? (
                <>
                  <Field label={t('from')}>
                    <MonthPicker
                      clearable={false}
                      value={fromValue || null}
                      onValueChange={(m) => setFrom(m ?? '')}
                      today={today}
                    />
                  </Field>
                  <Field label={t('to')}>
                    <MonthPicker
                      clearable={false}
                      value={toValue || null}
                      onValueChange={(m) => setTo(m ?? '')}
                      today={today}
                    />
                  </Field>
                </>
              ) : (
                <Field label={t('run')}>
                  <Select
                    aria-label={t('run')}
                    className="w-64"
                    value={run}
                    onValueChange={setRunId}
                    options={locked.map((r) => ({ value: r.id, label: title(r) }))}
                  />
                </Field>
              )}
            </div>
          </Card>
          {report.isLoading && <Skeleton className="h-64" rounded="card" />}
          {report.isError && <LoadError query={report} title={errorText(report.error)} />}
          {data && data.groups.length === 0 && (
            <EmptyState
              illustration="documents"
              title={t('emptyTitle')}
              description={t('emptyText')}
            />
          )}
          {data && data.groups.length > 0 && (
            <>
              <TileGrid>
                <Tile span={2}>
                  <Card padding="md" data-testid="cost-chart">
                    <BarChart
                      title={t('chartTitle', { dimension: t(`dim.${dimension}`) })}
                      data={chart}
                      x="group"
                      series={[{ key: 'cost', label: t('cost') }]}
                      format={(n) => (n >= 100000 ? `${Math.round(n / 1000) / 100}L` : String(n))}
                      height={260}
                    />
                  </Card>
                </Tile>
              </TileGrid>
              <div className="overflow-x-auto rounded-card border border-border bg-surface shadow-card">
                <table
                  className="w-full min-w-[40rem] border-collapse text-callout"
                  aria-label={t('tableLabel')}
                  data-testid="cost-table"
                >
                  <thead>
                    <tr className="bg-surface-2 text-left text-caption text-text-2">
                      <th scope="col" className="px-4 py-2">
                        {t(`dim.${dimension}`)}
                      </th>
                      <th scope="col" className="px-3 py-2 text-right">
                        {t('headcount')}
                      </th>
                      <th scope="col" className="px-3 py-2 text-right">
                        {t('gross')}
                      </th>
                      <th scope="col" className="px-3 py-2 text-right">
                        {t('employer')}
                      </th>
                      <th scope="col" className="px-3 py-2 text-right">
                        {t('cost')}
                      </th>
                      <th scope="col" className="px-3 py-2 text-right">
                        {t('change')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.groups.map((g) => (
                      <tr key={g.key} className="border-t border-border" data-testid="cost-row">
                        <td className="px-4 py-2">{g.label}</td>
                        <td className="num px-3 py-2 text-right">{g.headcount}</td>
                        <td className="num px-3 py-2 text-right">{money(g.gross)}</td>
                        <td className="num px-3 py-2 text-right">
                          {money(g.employerContributions)}
                        </td>
                        <td className="num px-3 py-2 text-right font-semibold">{money(g.cost)}</td>
                        <td className="num px-3 py-2 text-right text-text-2">
                          {g.change === null
                            ? t('noEarlier')
                            : `${money(g.change)}${g.percent === null ? '' : ` (${g.percent}%)`}`}
                        </td>
                      </tr>
                    ))}
                    <tr
                      className="border-t border-border-strong font-semibold"
                      data-testid="cost-total"
                    >
                      <td className="px-4 py-2">{t('total')}</td>
                      <td className="num px-3 py-2 text-right">{data.totals.headcount}</td>
                      <td className="num px-3 py-2 text-right">{money(data.totals.gross)}</td>
                      <td className="num px-3 py-2 text-right">
                        {money(data.totals.employerContributions)}
                      </td>
                      <td className="num px-3 py-2 text-right">{money(data.totals.cost)}</td>
                      <td />
                    </tr>
                  </tbody>
                </table>
              </div>
              {data.minGroup > 1 && (
                <p className="text-callout text-text-2">
                  {t('minGroup', { count: data.minGroup })}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </Page>
  );
}

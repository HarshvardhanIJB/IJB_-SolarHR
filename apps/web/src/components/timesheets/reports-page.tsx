'use client';

import {
  Button,
  Card,
  DatePicker,
  EmptyState,
  Field,
  Page,
  PageHeader,
  Skeleton,
  StatTile,
} from '@solarhr/ui';
import { formatHours } from '@solarhr/module-timesheets/pure';
import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { trpc } from '../../trpc/client';
import { downloadBase64 } from '../imports/import-wizard';
import { LoadError } from '../load-error';
import { useDayLabel, useErrorText, type Productivity } from './hooks';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const percent = (value: number | null) => (value === null ? '—' : `${value}%`);

/** Hours by project, team and person, utilisation and attendance trends, for the reader's scope. */
export function ReportsPage() {
  const t = useTranslations('timesheets.reports');
  const errorText = useErrorText();
  const [range, setRange] = useState<{ from?: string; to?: string }>({});
  const report = trpc.timesheets.reports.productivity.useQuery(range, {
    retry: false,
    placeholderData: (previous) => previous,
  });
  const exporting = trpc.timesheets.reports.export.useMutation({
    onSuccess: (r) => downloadBase64(r.fileName, r.base64, XLSX),
  });
  const data = report.data;
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <Button
            leading={<Download />}
            loading={exporting.isPending}
            disabled={!data}
            onClick={() => exporting.mutate({ from: data!.from, to: data!.to })}
          >
            {t('export')}
          </Button>
        }
      />
      <div className="mt-6 flex flex-col gap-4">
        {exporting.isError && (
          <p className="text-callout text-negative-ink">{errorText(exporting.error)}</p>
        )}
        {report.isError && <LoadError query={report} title={errorText(report.error)} />}
        {report.isLoadingError ? null : !data ? (
          <Skeleton className="h-72" rounded="card" />
        ) : (
          <>
            <div className="flex flex-wrap gap-3">
              <Field label={t('from')}>
                <DatePicker
                  clearable={false}
                  value={data.from}
                  today={data.today}
                  max={data.to}
                  onValueChange={(from) => from && setRange({ from, to: data.to })}
                />
              </Field>
              <Field label={t('to')}>
                <DatePicker
                  clearable={false}
                  value={data.to}
                  today={data.today}
                  min={data.from}
                  onValueChange={(to) => to && setRange({ from: data.from, to })}
                />
              </Field>
            </div>
            <Figures data={data} />
          </>
        )}
      </div>
    </Page>
  );
}

function Figures({ data }: { data: Productivity }) {
  const t = useTranslations('timesheets.reports');
  const day = useDayLabel();
  const hours = (n: number | bigint) => formatHours(Number(n));
  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatTile label={t('logged')} value={data.total.loggedMinutes} format={hours} />
        <StatTile label={t('available')} value={data.total.availableMinutes} format={hours} />
        <StatTile
          label={t('utilisation')}
          value={data.total.utilisation ?? 0}
          format={(n) => percent(data.total.utilisation === null ? null : Number(n))}
        />
        <StatTile label={t('waiting')} value={data.waitingMinutes} format={hours} />
      </div>
      {data.projects.length === 0 ? (
        <EmptyState illustration="chart" title={t('emptyTitle')} description={t('emptyText')} />
      ) : (
        <>
          <Table
            title={t('byProject')}
            testId="by-project"
            head={[t('project'), t('hours'), t('people')]}
            rows={data.projects.map((r) => [r.name, formatHours(r.minutes), r.people])}
          />
          <Table
            title={t('byTeam')}
            testId="by-team"
            head={[t('team'), t('hours'), t('available'), t('utilisation')]}
            rows={data.teams.map((r) => [
              r.name || t('noManager'),
              formatHours(r.loggedMinutes),
              formatHours(r.availableMinutes),
              percent(r.utilisation),
            ])}
          />
          <Table
            title={t('byPerson')}
            testId="by-person"
            head={[t('person'), t('hours'), t('available'), t('utilisation')]}
            rows={data.persons.map((r) => [
              r.name,
              formatHours(r.loggedMinutes),
              formatHours(r.availableMinutes),
              percent(r.utilisation),
            ])}
          />
        </>
      )}
      {data.notSubmitted.length > 0 ? (
        <Table
          title={t('notSubmitted')}
          testId="not-submitted"
          head={[t('person'), t('week'), t('typed')]}
          rows={data.notSubmitted.map((r) => [
            r.name,
            day.date(r.weekFrom),
            formatHours(r.typedMinutes),
          ])}
        />
      ) : null}
      {data.trends.length > 0 ? (
        <Table
          title={t('trends')}
          testId="trends"
          head={[
            t('team'),
            t('week'),
            t('present'),
            t('leave'),
            t('absent'),
            t('late'),
            t('average'),
          ]}
          rows={data.trends.map((r) => [
            r.teamName || t('noManager'),
            day.date(r.weekFrom),
            r.presentDays,
            r.leaveDays,
            r.absentDays,
            r.lateDays,
            r.averageWorkedMinutes === null ? '—' : formatHours(r.averageWorkedMinutes),
          ])}
        />
      ) : null}
    </>
  );
}

function Table({
  title,
  testId,
  head,
  rows,
}: {
  title: string;
  testId: string;
  head: string[];
  rows: ReactNode[][];
}) {
  return (
    <Card padding="md" className="flex flex-col gap-2">
      <h2 className="text-headline">{title}</h2>
      {/* Wide tables scroll inside their card; the focus stop lets the keyboard scroll them. */}
      <div className="overflow-x-auto" tabIndex={0} role="group" aria-label={title}>
        <table className="w-full border-collapse text-callout" data-testid={testId}>
          <thead>
            <tr className="border-b border-border">
              {head.map((label, i) => (
                <th
                  key={label}
                  scope="col"
                  className={`p-2 text-caption text-text-2 ${i === 0 ? 'text-left' : 'text-right'}`}
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r} className="border-b border-border last:border-0">
                {row.map((cell, i) =>
                  i === 0 ? (
                    <th key={i} scope="row" className="p-2 text-left font-normal">
                      {cell}
                    </th>
                  ) : (
                    <td key={i} className="p-2 text-right tabular-nums">
                      {cell}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

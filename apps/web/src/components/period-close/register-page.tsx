'use client';

import { Badge, Banner, EmptyState, Page, PageHeader, Select, Skeleton } from '@solarhr/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useOvertimeUsed } from '../attendance/hooks';
import { AttendanceSectionNav } from '../attendance/section-nav';
import { LoadError } from '../load-error';
import { dayText, formatDay, useErrorText, usePeriodLabel, type PayableRow } from './hooks';
import { PeriodNav } from './period-nav';
import { PeriodStatusBadge } from './period-picker';

/** The payable days payroll reads: per person, exact days, loss of pay, overtime and what came late. */
export function RegisterPage({ periodId }: { periodId: string }) {
  const t = useTranslations('periodClose.register');
  const label = usePeriodLabel();
  const errorText = useErrorText();
  const versions = trpc.periodClose.register.versions.useQuery({ periodId }, { retry: false });
  const [version, setVersion] = useState<string>('latest');
  const closed = (versions.data?.length ?? 0) > 0;
  // Always ask for a version by number: a reopened period has versions but is not "closed" for the register's default.
  const wanted = version === 'latest' ? (versions.data?.[0]?.version ?? 1) : Number(version);
  const live = trpc.periodClose.register.get.useQuery(
    { periodId, version: wanted },
    { enabled: versions.isSuccess && closed, retry: false },
  );
  const preview = trpc.periodClose.register.preview.useQuery(
    { periodId },
    { enabled: versions.isSuccess && !closed, retry: false },
  );
  const data = closed ? live.data : preview.data;
  const error = live.error ?? preview.error ?? versions.error;
  const failedQuery = [live, preview, versions].find((q) => q.isError);
  const stillClosed = live.data?.period.status === 'closed';
  return (
    <Page width="full">
      <PageHeader
        back={{ href: '/staff/attendance/periods', label: t('back') }}
        title={data ? label(data.period.from, data.period.to) : t('title')}
        subtitle={t('subtitle')}
        meta={data ? <PeriodStatusBadge status={data.period.status} /> : undefined}
      />
      <AttendanceSectionNav />
      <PeriodNav periodId={periodId} />
      {(versions.isLoading || (!data && !error)) && <Skeleton className="h-64" rounded="card" />}
      {failedQuery && <LoadError query={failedQuery} title={errorText(failedQuery.error)} />}
      {data && (
        <div className="flex flex-col gap-4">
          {!closed ? (
            <Banner tone="info" title={t('previewTitle')}>
              {t('previewText')}
            </Banner>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <Select
                className="w-48"
                aria-label={t('version')}
                value={version}
                onValueChange={setVersion}
                options={[
                  { value: 'latest', label: t('latest') },
                  ...(versions.data ?? []).map((v) => ({
                    value: String(v.version),
                    label: t('versionN', { n: v.version }),
                  })),
                ]}
              />
              {live.data && (
                <Badge tone={live.data.usedBy.length > 0 ? 'accent' : 'neutral'} icon={false}>
                  {live.data.usedBy.length > 0
                    ? t('usedBy', { count: live.data.usedBy.length })
                    : t('notUsed')}
                </Badge>
              )}
              {!stillClosed && live.data && <Badge tone="warning">{t('reopenedNow')}</Badge>}
            </div>
          )}
          {data.people.length === 0 ? (
            <EmptyState
              illustration="documents"
              title={t('emptyTitle')}
              description={t('emptyText')}
            />
          ) : (
            <RegisterTable rows={data.people} />
          )}
        </div>
      )}
    </Page>
  );
}

function RegisterTable({ rows }: { rows: PayableRow[] }) {
  const t = useTranslations('periodClose.register');
  const locale = useLocale();
  const hours = (minutes: number) =>
    `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
  // A company that has switched overtime off has no overtime column; a period from before the
  // switch keeps the hours it was paid on.
  const used = useOvertimeUsed();
  const overtime = used === true || rows.some((r) => r.overtimeMinutes > 0);
  return (
    <div
      role="region"
      aria-label={t('tableLabel')}
      tabIndex={0}
      className="overflow-x-auto rounded-card border border-border bg-surface shadow-card outline-none focus-visible:ring-3 focus-visible:ring-accent"
    >
      <table
        className="w-max min-w-full border-collapse text-callout"
        aria-label={t('tableLabel')}
        data-testid="register"
      >
        <thead>
          <tr className="bg-surface-2 text-left text-caption text-text-2">
            <th scope="col" className="sticky left-0 z-10 min-w-44 bg-surface-2 px-3 py-2">
              {t('person')}
            </th>
            <th scope="col" className="px-3 py-2 text-right">
              {t('employed')}
            </th>
            <th scope="col" className="px-3 py-2 text-right">
              {t('paid')}
            </th>
            <th scope="col" className="px-3 py-2 text-right">
              {t('lop')}
            </th>
            <th scope="col" className="px-3 py-2 text-right">
              {t('workingDays')}
            </th>
            <th scope="col" className="px-3 py-2 text-right">
              {t('late')}
            </th>
            <th scope="col" className="px-3 py-2 text-right">
              {t('reversals')}
            </th>
            {overtime && (
              <th scope="col" className="px-3 py-2 text-right">
                {t('overtime')}
              </th>
            )}
            <th scope="col" className="px-3 py-2 text-right">
              {t('holidayWork')}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.personId} className="border-t border-border" data-person={r.personName}>
              <th
                scope="row"
                className="sticky left-0 z-10 bg-surface px-3 py-2 text-left font-medium"
              >
                <span>{r.personName}</span>
                {(r.joinedInPeriod || r.leftInPeriod) && (
                  <span className="block text-caption font-normal text-text-2">
                    {r.joinedInPeriod
                      ? t('joined', { date: formatDay(r.employedFrom, locale) })
                      : t('left', { date: formatDay(r.employedTo, locale) })}
                  </span>
                )}
              </th>
              <td className="num px-3 py-2 text-right">
                {r.daysEmployed}
                <span className="text-text-2"> / {r.daysInPeriod}</span>
              </td>
              <td className="num px-3 py-2 text-right font-medium">{r.paidDays}</td>
              <td className="num px-3 py-2 text-right">{r.lopDays}</td>
              <td className="num px-3 py-2 text-right">
                {r.workingDaysEmployed}
                <span className="text-text-2"> / {r.workingDaysInPeriod}</span>
              </td>
              <td className="num px-3 py-2 text-right">
                {r.lateLop.length === 0
                  ? '–'
                  : dayText(r.lateLop.reduce((n, l) => n + l.milliDays, 0))}
              </td>
              <td className="num px-3 py-2 text-right">
                {r.earlierReversals.length === 0
                  ? '–'
                  : dayText(r.earlierReversals.reduce((n, l) => n + l.milliDays, 0))}
              </td>
              {overtime && (
                <td className="num px-3 py-2 text-right">
                  {r.overtimeMinutes > 0 ? hours(r.overtimeMinutes) : '–'}
                </td>
              )}
              <td className="num px-3 py-2 text-right">
                {r.holidayWorkExtraPay.length > 0 ? r.holidayWorkExtraPay.length : '–'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

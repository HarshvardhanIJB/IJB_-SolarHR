'use client';

import {
  Badge,
  Button,
  Card,
  DataTable,
  EmptyState,
  Page,
  PageHeader,
  Skeleton,
  createDataTableColumns,
  type DataTableColumn,
} from '@solarhr/ui';
import { formatHours } from '@solarhr/module-timesheets/pure';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { STATUS_TONE, useDayLabel, useErrorText, type TeamWeeks } from './hooks';
import { WeekNav } from './week-nav';

const col = createDataTableColumns<TeamWeeks['rows'][number]>();

/** The weeks waiting for this person's decision, and where everyone in scope stands this week. */
export function TeamTimesheetsPage() {
  const t = useTranslations('timesheets.team');
  const status = useTranslations('timesheets.status');
  const errorText = useErrorText();
  const day = useDayLabel();
  const router = useRouter();
  const [weekOf, setWeekOf] = useState<string | undefined>(undefined);
  const waiting = trpc.timesheets.team.waiting.useQuery(undefined, { retry: false });
  const weeks = trpc.timesheets.team.weeks.useQuery(weekOf ? { weekOf } : {}, { retry: false });

  const columns = useMemo(
    () =>
      [
        col.accessor('personName', {
          id: 'person',
          header: t('person'),
          meta: { label: t('person'), primary: true },
          cell: (info) => <span data-testid="team-row">{info.getValue()}</span>,
        }),
        col.accessor('status', {
          id: 'status',
          header: t('status'),
          meta: { label: t('status') },
          cell: (info) => (
            <Badge tone={STATUS_TONE[info.getValue()]!}>{status(info.getValue())}</Badge>
          ),
        }),
        col.accessor('loggedMinutes', {
          id: 'logged',
          header: t('logged'),
          meta: { label: t('logged'), align: 'right' },
          cell: (info) => formatHours(info.getValue()),
        }),
        col.accessor('availableMinutes', {
          id: 'available',
          header: t('available'),
          meta: { label: t('available'), align: 'right' },
          cell: (info) => formatHours(info.getValue()),
        }),
      ] as DataTableColumn<TeamWeeks['rows'][number]>[],
    [t, status],
  );

  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <div className="mt-6 flex flex-col gap-6">
        <section className="flex flex-col gap-2" aria-labelledby="waiting-heading">
          <h2 id="waiting-heading" className="text-headline">
            {t('waiting')}
          </h2>
          {waiting.isError && <LoadError query={waiting} title={errorText(waiting.error)} />}
          {waiting.isLoadingError ? null : !waiting.data ? (
            <Skeleton className="h-16" rounded="card" />
          ) : waiting.data.length === 0 ? (
            <p className="text-callout text-text-2">{t('nothingWaiting')}</p>
          ) : (
            waiting.data.map((w) => (
              <Card
                key={w.requestId}
                padding="md"
                className="flex flex-wrap items-center justify-between gap-3"
              >
                <div data-testid="waiting-week">
                  <p className="text-callout">{w.personName}</p>
                  <p className="text-caption text-text-2">
                    {day.date(w.from)} · {t('hours', { hours: formatHours(w.totalMinutes) })}
                    {w.version > 1 ? ` · ${t('correction')}` : ''}
                  </p>
                </div>
                <Button asChild size="sm">
                  <Link href={`/staff/timesheets/review/${w.weekId}`}>{t('open')}</Link>
                </Button>
              </Card>
            ))
          )}
        </section>

        <section className="flex flex-col gap-3" aria-labelledby="week-heading">
          {weeks.isError && <LoadError query={weeks} title={errorText(weeks.error)} />}
          {weeks.isLoadingError ? null : !weeks.data ? (
            <Skeleton className="h-48" rounded="card" />
          ) : (
            <>
              <h2 id="week-heading" className="text-headline">
                {t('weekTitle', { from: day.date(weeks.data.from) })}
              </h2>
              <WeekNav
                from={weeks.data.from}
                to={weeks.data.to}
                today={weeks.data.today}
                onGo={setWeekOf}
              />
              <DataTable
                data={weeks.data.rows}
                columns={columns}
                getRowId={(r) => r.personId}
                label={t('title')}
                onRowOpen={(r) => {
                  if (r.weekId) router.push(`/staff/timesheets/review/${r.weekId}`);
                }}
                empty={
                  <EmptyState
                    illustration="people"
                    title={t('emptyTitle')}
                    description={t('emptyText')}
                  />
                }
              />
            </>
          )}
        </section>
      </div>
    </Page>
  );
}

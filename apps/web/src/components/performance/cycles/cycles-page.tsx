'use client';

import {
  Banner,
  Button,
  CollectionPage,
  DataTable,
  EmptyState,
  Skeleton,
  createDataTableColumns,
  type DataTableColumn,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useDay, useErrorText, type CycleView } from '../hooks';
import { useCycleAccess } from './model';
import { CycleStatusBadge } from './parts';

/*
 * TESTIDS: cycles-page, new-cycle, cycles-empty, cycle-row (data-id), cycle-status (data-status)
 */

const col = createDataTableColumns<CycleView>();

const hrefOf = (id: string) => `/staff/performance/cycles/${id}`;

/** Every review cycle, newest first: its status, period, people and how far each stage has come. */
export function CyclesPage() {
  const t = useTranslations('performanceCycles.list');
  const errorText = useErrorText();
  const day = useDay();
  const router = useRouter();
  const access = useCycleAccess();
  const list = trpc.performance.cycles.list.useQuery(undefined, {
    retry: false,
    enabled: access.read,
  });

  const columns = useMemo(
    () =>
      [
        col.accessor('name', {
          id: 'name',
          header: t('colCycle'),
          meta: { label: t('colCycle'), primary: true },
          cell: (info) => (
            <Link
              href={hrefOf(info.row.original.id)}
              className="text-callout font-medium text-accent-ink hover:underline"
              onClick={(e) => e.stopPropagation()}
              data-testid="cycle-row"
              data-id={info.row.original.id}
            >
              {info.getValue()}
            </Link>
          ),
        }),
        col.accessor('status', {
          id: 'status',
          header: t('colStatus'),
          meta: { label: t('colStatus') },
          cell: (info) => <CycleStatusBadge status={info.getValue()} />,
        }),
        col.accessor('periodStart', {
          id: 'period',
          header: t('colPeriod'),
          meta: { label: t('colPeriod') },
          cell: (info) => (
            <span className="num text-callout">
              {t('period', {
                start: day(info.row.original.periodStart),
                end: day(info.row.original.periodEnd),
              })}
            </span>
          ),
        }),
        col.accessor((r) => r.progress?.people ?? 0, {
          id: 'people',
          header: t('colPeople'),
          meta: { label: t('colPeople'), align: 'right' },
          cell: (info) => (
            <span className="num text-callout">
              {info.row.original.progress ? info.row.original.progress.people : '—'}
            </span>
          ),
        }),
        col.accessor((r) => r.progress?.selfSubmitted ?? 0, {
          id: 'progress',
          header: t('colProgress'),
          meta: { label: t('colProgress'), align: 'right' },
          cell: (info) => {
            const progress = info.row.original.progress;
            return (
              <span className="num text-callout">
                {progress
                  ? t('progressOf', {
                      self: progress.selfSubmitted,
                      manager: progress.managerSubmitted,
                      people: progress.people,
                    })
                  : t('notOpened')}
              </span>
            );
          },
        }),
        col.accessor('plannedReleaseOn', {
          id: 'release',
          header: t('colRelease'),
          meta: { label: t('colRelease') },
          cell: (info) => <span className="num text-callout">{day(info.getValue())}</span>,
        }),
      ] as DataTableColumn<CycleView>[],
    [t, day],
  );

  const newButton = access.manage ? (
    <Button asChild variant="primary">
      <Link href="/staff/performance/cycles/new" data-testid="new-cycle">
        <Plus aria-hidden="true" />
        {t('newCycle')}
      </Link>
    </Button>
  ) : undefined;

  return (
    <div data-testid="cycles-page">
      <CollectionPage
        header={{ title: t('title'), subtitle: t('subtitle'), actions: newButton }}
        above={
          access.ready && !access.read ? (
            <Banner tone="info" title={t('noRight')} />
          ) : (
            list.isError && <LoadError query={list} title={errorText(list.error)} />
          )
        }
        table={
          !access.ready || list.isLoading ? (
            <Skeleton className="h-48" rounded="card" />
          ) : !access.read || list.isLoadingError ? null : (
            <DataTable<CycleView>
              data={list.data ?? []}
              columns={columns}
              getRowId={(r) => r.id}
              label={t('tableLabel')}
              searchPlaceholder={t('searchPlaceholder')}
              selectable={false}
              onRowOpen={(r) => router.push(hrefOf(r.id))}
              empty={
                <div data-testid="cycles-empty">
                  <EmptyState
                    illustration="calendar"
                    title={t('emptyTitle')}
                    description={t('emptyText')}
                    action={
                      access.manage ? (
                        <Button asChild variant="primary">
                          <Link href="/staff/performance/cycles/new">
                            <Plus aria-hidden="true" />
                            {t('newCycle')}
                          </Link>
                        </Button>
                      ) : undefined
                    }
                  />
                </div>
              }
              renderMobileRow={(r) => (
                <div className="flex flex-col gap-1.5 py-1" data-testid="cycle-row" data-id={r.id}>
                  <div className="flex items-start justify-between gap-3">
                    <span className="min-w-0 text-callout font-medium text-accent-ink">
                      {r.name}
                    </span>
                    <CycleStatusBadge status={r.status} />
                  </div>
                  <span className="num text-caption text-text-2">
                    {t('period', { start: day(r.periodStart), end: day(r.periodEnd) })}
                  </span>
                  <span className="num text-caption text-text-2">
                    {r.progress
                      ? t('progressOf', {
                          self: r.progress.selfSubmitted,
                          manager: r.progress.managerSubmitted,
                          people: r.progress.people,
                        })
                      : t('notOpened')}
                  </span>
                </div>
              )}
            />
          )
        }
      />
    </div>
  );
}

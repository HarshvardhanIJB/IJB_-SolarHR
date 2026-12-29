'use client';

import {
  Badge,
  CollectionPage,
  DataTable,
  EmptyState,
  Skeleton,
  createDataTableColumns,
  type DataTableColumn,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useMemo } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { CYCLE_TONE, periodText, useMoney } from './hooks';
import type { RouterOutputs as All } from '../org/hooks';

type Row = All['incentives']['mine']['list'][number];
const col = createDataTableColumns<Row>();
const pad = (paise: string) => paise.replace('-', '').padStart(15, '0');

/** The signed-in person's own incentive statements, newest first. */
export function MyIncentivesPage() {
  const t = useTranslations('incentives.mine');
  const status = useTranslations('incentives.cycleStatus');
  const money = useMoney();
  const router = useRouter();
  const list = trpc.incentives.mine.list.useQuery(undefined, { retry: false });
  const columns = useMemo(
    () =>
      [
        col.accessor((r) => `${r.schemeName} ${r.serial}`, {
          id: 'scheme',
          header: t('scheme'),
          meta: { label: t('scheme'), primary: true },
          cell: (info) => (
            <span
              className="flex flex-col"
              data-testid="statement-row"
              data-id={info.row.original.cycleId}
            >
              <span className="text-callout">{info.row.original.schemeName}</span>
              <span className="text-caption text-text-2">{info.row.original.serial}</span>
            </span>
          ),
        }),
        col.accessor('periodFrom', {
          id: 'period',
          header: t('period'),
          meta: { label: t('period') },
          cell: (info) => periodText(info.row.original.periodFrom, info.row.original.periodTo),
        }),
        col.accessor('status', {
          id: 'status',
          header: t('status'),
          meta: { label: t('status') },
          cell: (info) => (
            <Badge
              tone={info.row.original.held ? 'warning' : (CYCLE_TONE[info.getValue()] ?? 'neutral')}
              icon={false}
            >
              {info.row.original.held ? t('held') : status(info.getValue() as never)}
            </Badge>
          ),
        }),
        col.accessor((r) => pad(r.netPaise), {
          id: 'net',
          header: t('amount'),
          meta: { label: t('amount'), align: 'right' },
          cell: (info) => <span className="num">{money(info.row.original.netPaise)}</span>,
        }),
      ] as DataTableColumn<Row>[],
    [t, status, money],
  );
  return (
    <CollectionPage
      header={{ title: t('title'), subtitle: t('subtitle') }}
      above={list.isError ? <LoadError query={list} /> : undefined}
      table={
        list.isLoadingError ? null : !list.data ? (
          <Skeleton className="h-48" rounded="card" />
        ) : (
          <DataTable<Row>
            data={list.data}
            columns={columns}
            getRowId={(r) => r.cycleId}
            label={t('title')}
            selectable={false}
            rowHref={(r) => `/staff/me/incentives/${r.cycleId}`}
            onRowOpen={(r) => router.push(`/staff/me/incentives/${r.cycleId}`)}
            empty={
              <EmptyState
                illustration="documents"
                title={t('emptyTitle')}
                description={t('emptyText')}
              />
            }
            renderMobileRow={(r) => (
              <div
                className="flex flex-col gap-1.5 py-1"
                data-testid="statement-row"
                data-id={r.cycleId}
              >
                <div className="flex items-start justify-between gap-3">
                  <span className="min-w-0 text-callout">{r.schemeName}</span>
                  <span className="num shrink-0 text-callout">{money(r.netPaise)}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    tone={r.held ? 'warning' : (CYCLE_TONE[r.status] ?? 'neutral')}
                    icon={false}
                  >
                    {r.held ? t('held') : status(r.status as never)}
                  </Badge>
                  <span className="text-caption text-text-2">
                    {periodText(r.periodFrom, r.periodTo)}
                  </span>
                </div>
              </div>
            )}
          />
        )
      }
    />
  );
}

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
import { useMemo } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { CYCLE_TONE, periodText, useMoney } from './hooks';
import type { RouterOutputs as All } from '../org/hooks';

type Row = All['incentives']['team']['list'][number];
const col = createDataTableColumns<Row>();
const pad = (paise: string) => paise.replace('-', '').padStart(15, '0');

/** A manager's view: what the people of their team have been approved or paid, by cycle. */
export function TeamIncentivesPage() {
  const t = useTranslations('incentives.team');
  const status = useTranslations('incentives.cycleStatus');
  const money = useMoney();
  const list = trpc.incentives.team.list.useQuery(undefined, { retry: false });
  const columns = useMemo(
    () =>
      [
        col.accessor('name', {
          id: 'person',
          header: t('person'),
          meta: { label: t('person'), primary: true },
          cell: (info) => (
            <span
              data-testid="team-row"
              data-id={`${info.row.original.personId}:${info.row.original.cycleId}`}
            >
              {info.getValue()}
            </span>
          ),
        }),
        col.accessor('schemeName', {
          id: 'scheme',
          header: t('scheme'),
          meta: { label: t('scheme') },
          cell: (info) => (
            <span className="flex flex-col">
              <span>{info.getValue()}</span>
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
            <Badge tone={CYCLE_TONE[info.getValue()] ?? 'neutral'} icon={false}>
              {status(info.getValue() as never)}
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
            getRowId={(r) => `${r.personId}:${r.cycleId}`}
            label={t('title')}
            selectable={false}
            empty={
              <EmptyState
                illustration="documents"
                title={t('emptyTitle')}
                description={t('emptyText')}
              />
            }
            renderMobileRow={(r) => (
              <div
                className="flex flex-col gap-1 py-1"
                data-testid="team-row"
                data-id={`${r.personId}:${r.cycleId}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <span className="min-w-0 text-callout">{r.name}</span>
                  <span className="num shrink-0 text-callout">{money(r.netPaise)}</span>
                </div>
                <span className="text-caption text-text-2">
                  {r.schemeName} · {periodText(r.periodFrom, r.periodTo)} ·{' '}
                  {status(r.status as never)}
                </span>
              </div>
            )}
          />
        )
      }
    />
  );
}

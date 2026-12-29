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
import { useDay, useErrorText, useMoney } from './hooks';
import type { VerifyRow } from './hooks';
import { ClaimStatusBadge } from './status';
import { LoadError } from '../load-error';

const col = createDataTableColumns<VerifyRow>();

/** What waits at the verification desk: claims submitted and emergency claims with bills still to check. */
export function VerifyListPage() {
  const t = useTranslations('expenses.verifyList');
  const errorText = useErrorText();
  const money = useMoney();
  const day = useDay();
  const router = useRouter();
  const queue = trpc.expenses.verify.queue.useQuery(undefined, { retry: false });
  const columns = useMemo(
    () =>
      [
        col.accessor((r) => `${r.serial ?? ''} ${r.purpose}`, {
          id: 'claim',
          header: t('claim'),
          meta: { label: t('claim'), primary: true },
          cell: (info) => (
            <span className="flex flex-col" data-testid="verify-row" data-id={info.row.original.id}>
              <span className="text-callout">{info.row.original.purpose}</span>
              <span className="text-caption text-text-2">
                {info.row.original.serial}
                {info.row.original.kind === 'emergency' ? ` · ${t('emergency')}` : ''}
              </span>
            </span>
          ),
        }),
        col.accessor('personName', {
          id: 'person',
          header: t('person'),
          meta: { label: t('person') },
        }),
        col.accessor('status', {
          id: 'status',
          header: t('status'),
          meta: { label: t('status') },
          cell: (info) => (
            <ClaimStatusBadge
              status={info.getValue()}
              billsPending={info.row.original.billsPending}
            />
          ),
        }),
        col.accessor('billCount', {
          id: 'bills',
          header: t('bills'),
          meta: { label: t('bills'), align: 'right' },
        }),
        col.accessor('overLimit', {
          id: 'over',
          header: t('overLimit'),
          meta: { label: t('overLimit'), align: 'right' },
          cell: (info) =>
            info.getValue() > 0 ? (
              <Badge tone="warning" icon={false}>
                {info.getValue()}
              </Badge>
            ) : (
              <span className="text-text-2">0</span>
            ),
        }),
        col.accessor((r) => r.claimedPaise.padStart(15, '0'), {
          id: 'claimed',
          header: t('claimed'),
          meta: { label: t('claimed'), align: 'right' },
          cell: (info) => <span className="num">{money(info.row.original.claimedPaise)}</span>,
        }),
        col.accessor((r) => r.submittedOn ?? '', {
          id: 'submitted',
          header: t('submitted'),
          meta: { label: t('submitted') },
          cell: (info) => day(info.row.original.submittedOn),
        }),
      ] as DataTableColumn<VerifyRow>[],
    [t, money, day],
  );
  return (
    <CollectionPage
      header={{
        title: t('title'),
        subtitle: t('subtitle'),
        back: { href: '/staff/expenses', label: t('back') },
      }}
      above={queue.isError ? <LoadError query={queue} title={errorText(queue.error)} /> : undefined}
      table={
        queue.isLoadingError ? null : queue.isLoading ? (
          <Skeleton className="h-48" rounded="card" />
        ) : (
          <DataTable<VerifyRow>
            data={queue.data?.claims ?? []}
            columns={columns}
            getRowId={(r) => r.id}
            label={t('title')}
            selectable={false}
            rowHref={(r) => `/staff/expenses/verify/${r.id}`}
            onRowOpen={(r) => router.push(`/staff/expenses/verify/${r.id}`)}
            empty={
              <EmptyState
                illustration="documents"
                title={t('emptyTitle')}
                description={t('emptyText')}
              />
            }
            renderMobileRow={(r) => (
              <div className="flex flex-col gap-1.5 py-1" data-testid="verify-row" data-id={r.id}>
                <div className="flex items-start justify-between gap-3">
                  <span className="text-callout">{r.purpose}</span>
                  <span className="num shrink-0 text-callout">{money(r.claimedPaise)}</span>
                </div>
                <span className="text-caption text-text-2">
                  {r.serial} · {r.personName}
                </span>
              </div>
            )}
          />
        )
      }
    />
  );
}

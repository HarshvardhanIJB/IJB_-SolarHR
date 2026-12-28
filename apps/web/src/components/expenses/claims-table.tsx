'use client';

import { Banner, DataTable, createDataTableColumns, type DataTableColumn } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useMemo } from 'react';
import { useDay, useMoney } from './hooks';
import type { ClaimSummary } from './hooks';
import { ClaimStatusBadge } from './status';

const col = createDataTableColumns<ClaimSummary>();

/** A list of claims with status, amounts and where each waits. Opens a claim at `hrefOf(id)`. */
export function ClaimsTable({
  claims,
  hrefOf,
  showPerson,
  label,
  empty,
}: {
  claims: ClaimSummary[];
  hrefOf: (id: string) => string;
  showPerson: boolean;
  label: string;
  empty: React.ReactNode;
}) {
  const t = useTranslations('expenses.list');
  const status = useTranslations('expenses.status');
  const money = useMoney();
  const day = useDay();
  const router = useRouter();
  const columns = useMemo(
    () =>
      [
        col.accessor((r) => `${r.serial ?? ''} ${r.purpose}`, {
          id: 'claim',
          header: t('claim'),
          meta: { label: t('claim'), primary: true },
          cell: (info) => {
            const r = info.row.original;
            return (
              <span className="flex flex-col" data-testid="claim-row" data-id={r.id}>
                <span className="text-callout">{r.purpose}</span>
                <span className="text-caption text-text-2">
                  {r.serial ?? t('notSubmitted')}
                  {r.kind === 'emergency' ? ` · ${t('emergency')}` : ''}
                </span>
              </span>
            );
          },
        }),
        ...(showPerson
          ? [
              col.accessor('personName', {
                id: 'person',
                header: t('person'),
                meta: { label: t('person') },
              }),
            ]
          : []),
        col.accessor('status', {
          id: 'status',
          header: t('status'),
          meta: {
            label: t('status'),
            filter: {
              options: [
                'draft',
                'submitted',
                'verified',
                'approved',
                'paid',
                'sent_back',
                'rejected',
                'withdrawn',
              ].map((value) => ({ value, label: status(value as never) })),
            },
            exportValue: (row) => String((row as ClaimSummary).status),
          },
          cell: (info) => (
            <ClaimStatusBadge
              status={info.getValue()}
              billsPending={info.row.original.billsPending}
            />
          ),
          filterFn: 'arrIncludesSome',
        }),
        col.accessor((r) => BigInt(r.claimedPaise).toString().padStart(15, '0'), {
          id: 'claimed',
          header: t('claimed'),
          meta: { label: t('claimed'), align: 'right' },
          cell: (info) => <span className="num">{money(info.row.original.claimedPaise)}</span>,
        }),
        col.accessor(
          (r) =>
            (r.paidPaise ?? r.approvedPaise ?? r.verifiedPaise ?? '').toString().padStart(15, '0'),
          {
            id: 'amount',
            header: t('amount'),
            meta: { label: t('amount'), align: 'right' },
            cell: (info) => {
              const r = info.row.original;
              const value = r.paidPaise ?? r.approvedPaise ?? r.verifiedPaise;
              return <span className="num">{value === null ? '—' : money(value)}</span>;
            },
          },
        ),
        col.accessor((r) => r.submittedOn ?? '', {
          id: 'submitted',
          header: t('submitted'),
          meta: { label: t('submitted') },
          cell: (info) => <span>{day(info.row.original.submittedOn)}</span>,
        }),
      ] as DataTableColumn<ClaimSummary>[],
    [t, status, money, day, showPerson],
  );
  return (
    <DataTable<ClaimSummary>
      data={claims}
      columns={columns}
      getRowId={(r) => r.id}
      label={label}
      selectable={false}
      rowHref={(r) => hrefOf(r.id)}
      onRowOpen={(r) => router.push(hrefOf(r.id))}
      empty={empty}
      renderMobileRow={(r) => (
        <div className="flex flex-col gap-1.5 py-1" data-testid="claim-row" data-id={r.id}>
          <div className="flex items-start justify-between gap-3">
            <span className="min-w-0 text-callout">{r.purpose}</span>
            <span className="num shrink-0 text-callout">
              {money(r.paidPaise ?? r.approvedPaise ?? r.verifiedPaise ?? r.claimedPaise)}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ClaimStatusBadge
              status={r.status}
              billsPending={r.billsPending}
              kind={r.kind}
              payHold={r.payHold}
            />
            <span className="text-caption text-text-2">
              {r.serial ?? t('notSubmitted')}
              {showPerson ? ` · ${r.personName}` : ''}
            </span>
          </div>
        </div>
      )}
    />
  );
}

export function NoRight({ text }: { text: string }) {
  return <Banner tone="info" title={text} />;
}

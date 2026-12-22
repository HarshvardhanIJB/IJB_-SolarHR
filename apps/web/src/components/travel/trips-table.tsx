'use client';

import { DataTable, createDataTableColumns, type DataTableColumn } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useMemo } from 'react';
import { useDay, useMoney } from './hooks';
import type { TripSummary } from './hooks';
import { TripStatusBadge } from './status';

const col = createDataTableColumns<TripSummary>();
const STATUSES = [
  'draft',
  'submitted',
  'approved',
  'advance_paid',
  'travelled',
  'settled',
  'sent_back',
  'rejected',
  'cancelled',
];

/** A list of trips with route, dates, estimate, status and who each waits for. Opens a trip at `hrefOf(id)`. */
export function TripsTable({
  trips,
  hrefOf,
  showPerson,
  label,
  empty,
}: {
  trips: TripSummary[];
  hrefOf: (id: string) => string;
  showPerson: boolean;
  label: string;
  empty: React.ReactNode;
}) {
  const t = useTranslations('travel.list');
  const status = useTranslations('travel.status');
  const step = useTranslations('travel.step');
  const money = useMoney();
  const day = useDay();
  const router = useRouter();
  const columns = useMemo(
    () =>
      [
        col.accessor((r) => `${r.serial ?? ''} ${r.purpose}`, {
          id: 'trip',
          header: t('trip'),
          meta: { label: t('trip'), primary: true },
          cell: (info) => {
            const r = info.row.original;
            return (
              <span className="flex flex-col" data-testid="trip-row" data-id={r.id}>
                <span className="text-callout">{r.purpose}</span>
                <span className="text-caption text-text-2">
                  {r.serial ?? t('notSubmitted')} · {r.route}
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
              options: STATUSES.map((value) => ({ value, label: status(value as never) })),
            },
            exportValue: (row) => String((row as TripSummary).status),
          },
          cell: (info) => (
            <TripStatusBadge
              status={info.getValue()}
              settlementOpen={info.row.original.settlementOpen}
            />
          ),
          filterFn: 'arrIncludesSome',
        }),
        col.accessor((r) => r.startsOn ?? '', {
          id: 'dates',
          header: t('dates'),
          meta: { label: t('dates') },
          cell: (info) => {
            const r = info.row.original;
            return (
              <span>
                {day(r.startsOn)} – {day(r.endsOn)}
              </span>
            );
          },
        }),
        col.accessor((r) => BigInt(r.estimatePaise).toString().padStart(15, '0'), {
          id: 'estimate',
          header: t('estimate'),
          meta: { label: t('estimate'), align: 'right' },
          cell: (info) => <span className="num">{money(info.row.original.estimatePaise)}</span>,
        }),
        col.accessor(
          (r) => (r.advancePaidPaise ?? r.advanceRequestedPaise).toString().padStart(15, '0'),
          {
            id: 'advance',
            header: t('advance'),
            meta: { label: t('advance'), align: 'right' },
            cell: (info) => {
              const r = info.row.original;
              return (
                <span className="num">
                  {r.advancePaidPaise
                    ? money(r.advancePaidPaise)
                    : BigInt(r.advanceRequestedPaise) > 0n
                      ? money(r.advanceRequestedPaise)
                      : '—'}
                </span>
              );
            },
          },
        ),
        col.accessor((r) => r.nextStep ?? '', {
          id: 'waiting',
          header: t('waiting'),
          meta: { label: t('waiting') },
          cell: (info) => {
            const next = info.row.original.nextStep;
            return <span>{next ? step(next as never) : '—'}</span>;
          },
        }),
      ] as DataTableColumn<TripSummary>[],
    [t, status, step, money, day, showPerson],
  );
  return (
    <DataTable<TripSummary>
      data={trips}
      columns={columns}
      getRowId={(r) => r.id}
      label={label}
      selectable={false}
      onRowOpen={(r) => router.push(hrefOf(r.id))}
      empty={empty}
      renderMobileRow={(r) => (
        <div className="flex flex-col gap-1.5 py-1" data-testid="trip-row" data-id={r.id}>
          <div className="flex items-start justify-between gap-3">
            <span className="min-w-0 text-callout">{r.purpose}</span>
            <span className="num shrink-0 text-callout">{money(r.estimatePaise)}</span>
          </div>
          <span className="text-caption text-text-2">{r.route}</span>
          <div className="flex flex-wrap items-center gap-2">
            <TripStatusBadge status={r.status} settlementOpen={r.settlementOpen} />
            <span className="text-caption text-text-2">
              {r.serial ?? t('notSubmitted')}
              {showPerson ? ` · ${r.personName}` : ''}
              {r.nextStep ? ` · ${step(r.nextStep as never)}` : ''}
            </span>
          </div>
        </div>
      )}
    />
  );
}

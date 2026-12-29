'use client';

import {
  Button,
  Card,
  CardHeader,
  createDataTableColumns,
  DataTable,
  EmptyState,
  Skeleton,
} from '@solarhr/ui';
import type { ListPage } from '@solarhr/module-recruitment/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useFormats, type AnalyticsInput } from './hooks';

/**
 * The rows behind the chosen figure: the ones the figure counted, a page at a time from the server.
 * The screen gives it a new key when the figure or a filter changes, so it starts at page one.
 */
export function FigureList({ filter, pick }: { filter: AnalyticsInput; pick: string }) {
  const t = useTranslations('analytics');
  const [page, setPage] = useState(1);
  const query = trpc.hiringAnalytics.list.useQuery(
    { ...filter, pick, page },
    { retry: false, placeholderData: (previous) => previous },
  );
  const list = query.data;
  // A list can shrink under the page being read (a recorded cost leaves "none recorded"): go to
  // the last page there is. Adjusted while rendering, before an empty page is painted.
  if (list && !query.isPlaceholderData) {
    const last = Math.max(1, Math.ceil(list.total / list.pageSize));
    if (page > last) setPage(last);
  }
  return (
    <Card data-testid="figure-list">
      <CardHeader title={t('behind')} />
      {query.isError && <LoadError query={query} />}
      {/* A failed refresh keeps the rows on screen; only a first load that failed has none. */}
      {query.isLoadingError ? null : !list ? (
        <Skeleton className="h-48 w-full" rounded="card" />
      ) : list.total === 0 ? (
        <EmptyState illustration="inbox" title={t('noRows')} description={t('noRowsBody')} />
      ) : (
        <>
          <Rows list={list} pick={pick} />
          <Pages list={list} onPage={setPage} />
        </>
      )}
    </Card>
  );
}

function Pages({ list, onPage }: { list: ListPage; onPage: (page: number) => void }) {
  const t = useTranslations('analytics.paging');
  const first = (list.page - 1) * list.pageSize + 1;
  const last = first + list.rows.length - 1;
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
      <p className="num text-callout text-text-2" aria-live="polite">
        {t('shown', { first, last, total: list.total })}
      </p>
      {list.total > list.pageSize && (
        <div className="flex gap-2">
          <Button size="sm" disabled={list.page === 1} onClick={() => onPage(list.page - 1)}>
            {t('previous')}
          </Button>
          <Button size="sm" disabled={last >= list.total} onClick={() => onPage(list.page + 1)}>
            {t('next')}
          </Button>
        </div>
      )}
    </div>
  );
}

function Rows({ list, pick }: { list: ListPage; pick: string }) {
  if (list.type === 'requisitions') return <Requisitions rows={list.rows} pick={pick} />;
  if (list.type === 'applications') return <Applications rows={list.rows} />;
  return <Costs rows={list.rows} />;
}

type RowsOf<T extends ListPage['type']> = Extract<ListPage, { type: T }>['rows'];

const requisitionPath = (id: string) => `/staff/hiring/requisitions/${id}`;

function Requisitions({ rows, pick }: { rows: RowsOf<'requisitions'>; pick: string }) {
  const t = useTranslations('analytics');
  const f = useFormats();
  const router = useRouter();
  const helper = createDataTableColumns<(typeof rows)[number]>();
  const ended = pick.startsWith('timeToJoin') ? t('cols.joined') : t('cols.accepted');
  return (
    <DataTable
      label={t('behind')}
      data={rows}
      getRowId={(r) => r.requisitionId}
      selectable={false}
      rowHref={(r) => requisitionPath(r.requisitionId)}
      onRowOpen={(r) => router.push(requisitionPath(r.requisitionId))}
      columns={[
        helper.accessor('number', {
          header: t('cols.requisition'),
          cell: (c) => (
            <span className="flex flex-col">
              <span className="num font-medium">{c.getValue()}</span>
              <span className="text-caption text-text-2">{c.row.original.title}</span>
            </span>
          ),
          meta: { label: t('cols.requisition'), primary: true },
        }),
        helper.accessor('days', {
          header: t('cols.days'),
          cell: (c) => <span className="num">{f.days(c.getValue())}</span>,
          meta: { label: t('cols.days'), align: 'right' },
        }),
        helper.accessor('endedOn', {
          header: ended,
          cell: (c) => <span className="num">{f.date(c.getValue())}</span>,
          meta: { label: ended },
        }),
        helper.accessor('approvedOn', {
          header: t('cols.approved'),
          cell: (c) => <span className="num">{f.date(c.getValue())}</span>,
          meta: { label: t('cols.approved') },
        }),
        helper.accessor('heldDays', {
          header: t('cols.held'),
          cell: (c) => <span className="num">{c.getValue()}</span>,
          meta: { label: t('cols.held'), align: 'right' },
        }),
      ]}
    />
  );
}

function Applications({ rows }: { rows: RowsOf<'applications'> }) {
  const t = useTranslations('analytics');
  const f = useFormats();
  const router = useRouter();
  const helper = createDataTableColumns<(typeof rows)[number]>();
  return (
    <DataTable
      label={t('behind')}
      data={rows}
      getRowId={(r) => r.key}
      selectable={false}
      rowHref={(r) => (r.candidateId ? `/staff/hiring/candidates/${r.candidateId}` : null)}
      onRowOpen={(r) => {
        if (r.candidateId) router.push(`/staff/hiring/candidates/${r.candidateId}`);
      }}
      columns={[
        helper.accessor((r) => r.name ?? r.number, {
          id: 'candidate',
          header: t('cols.candidate'),
          cell: (c) => (
            <span className="flex flex-col">
              <span className="font-medium">{c.getValue()}</span>
              <span className="num text-caption text-text-2">{c.row.original.requisition}</span>
            </span>
          ),
          meta: { label: t('cols.candidate'), primary: true },
        }),
        helper.accessor('stage', {
          header: t('cols.stage'),
          cell: (c) => t(`stages.${c.getValue()}` as never),
          meta: { label: t('cols.stage') },
        }),
        helper.accessor('source', {
          header: t('cols.source'),
          meta: { label: t('cols.source') },
        }),
        helper.accessor('receivedOn', {
          header: t('cols.received'),
          cell: (c) => <span className="num">{f.date(c.getValue())}</span>,
          meta: { label: t('cols.received') },
        }),
        helper.accessor('offer', {
          header: t('cols.offer'),
          cell: (c) => {
            // The table helper gives cell values no type.
            const offer = c.getValue() as RowsOf<'applications'>[number]['offer'];
            return offer ? t(`outcomes.${offer}`) : null;
          },
          meta: { label: t('cols.offer') },
        }),
        ...(rows.some((r) => r.decidedOn !== null)
          ? [
              helper.accessor('decidedOn', {
                header: t('cols.decided'),
                cell: (c) => <span className="num">{f.date(c.getValue())}</span>,
                meta: { label: t('cols.decided') },
              }),
            ]
          : []),
        helper.accessor('joinedOn', {
          header: t('cols.joined'),
          cell: (c) => <span className="num">{f.date(c.getValue())}</span>,
          meta: { label: t('cols.joined') },
        }),
        ...(rows.some((r) => r.days !== null)
          ? [
              helper.accessor('days', {
                header: t('cols.daysInStage'),
                cell: (c) => <span className="num">{f.days(c.getValue())}</span>,
                meta: { label: t('cols.daysInStage'), align: 'right' },
              }),
            ]
          : []),
      ]}
    />
  );
}

function Costs({ rows }: { rows: RowsOf<'costs'> }) {
  const t = useTranslations('analytics');
  const f = useFormats();
  const router = useRouter();
  const helper = createDataTableColumns<(typeof rows)[number]>();
  return (
    <DataTable
      label={t('behind')}
      data={rows}
      getRowId={(r) => r.requisitionId}
      selectable={false}
      rowHref={(r) => requisitionPath(r.requisitionId)}
      onRowOpen={(r) => router.push(requisitionPath(r.requisitionId))}
      columns={[
        helper.accessor('number', {
          header: t('cols.requisition'),
          cell: (c) => (
            <span className="flex flex-col">
              <span className="num font-medium">{c.getValue()}</span>
              <span className="text-caption text-text-2">{c.row.original.title}</span>
            </span>
          ),
          meta: { label: t('cols.requisition'), primary: true },
        }),
        helper.accessor('costPaise', {
          header: t('cols.cost'),
          cell: (c) => <span className="num">{f.money(c.getValue())}</span>,
          meta: { label: t('cols.cost'), align: 'right' },
        }),
        helper.accessor('filledOn', {
          header: t('cols.filled'),
          cell: (c) => <span className="num">{f.date(c.getValue())}</span>,
          meta: { label: t('cols.filled') },
        }),
      ]}
    />
  );
}

'use client';

import {
  Badge,
  CollectionPage,
  createDataTableColumns,
  DataTable,
  FirstRun,
  SegmentedControl,
  StatTile,
  formatDate,
} from '@solarhr/ui';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { NoAccess } from '../hiring/no-access';
import { JoiningSectionNav } from './nav';
import { JOINING_PATHS, stateTone, useT, type ProbationItem } from './hooks';
import { LoadError } from '../load-error';
import { RowLink } from '../org/row-link';

const helper = createDataTableColumns<ProbationItem>();
type Filter = 'attention' | 'all';
const ALL = ['on_track', 'ending_soon', 'due', 'overdue', 'confirmed', 'not_confirmed'] as const;

/**
 * The probation tracker (ONB-12): ending soon, due and overdue. HR sees everyone, a manager only their
 * own line (the server applies the scope). A probation opens on its record, where the review is made.
 */
export function ProbationTrackerPage() {
  const t = useT('probation');
  const ts = useT('probationState');
  const tr = useT('recommendation');
  const router = useRouter();
  const [filter, setFilter] = useState<Filter>('attention');
  const query = trpc.joining.probation.tracker.useQuery(
    filter === 'all' ? { states: [...ALL] } : {},
    { retry: false },
  );
  const counts = query.data?.counts;
  const columns = useMemo(
    () => [
      helper.accessor('name', {
        header: t('cols.person'),
        cell: (c) => (
          <span className="flex flex-col">
            <span className="font-medium">
              <RowLink href={JOINING_PATHS.probationRecord(c.row.original.employmentId)}>
                {c.getValue()}
              </RowLink>
            </span>
            <span className="text-caption text-text-2">
              {c.row.original.positionTitle}
              {c.row.original.employeeCode ? ` · ${c.row.original.employeeCode}` : ''}
            </span>
          </span>
        ),
        meta: { label: t('cols.person') },
      }),
      helper.accessor('endDate', {
        header: t('cols.ends'),
        cell: (c) => (
          <span className="flex flex-col">
            <span className="num">{formatDate(c.getValue())}</span>
            <span className="text-caption text-text-2">
              {c.row.original.state === 'confirmed' || c.row.original.state === 'not_confirmed'
                ? ''
                : c.row.original.daysLeft >= 0
                  ? t('daysLeft', { count: c.row.original.daysLeft })
                  : t('daysOver', { count: -c.row.original.daysLeft })}
            </span>
          </span>
        ),
        meta: { label: t('cols.ends') },
      }),
      helper.accessor('state', {
        header: t('cols.state'),
        filterFn: 'inSet',
        cell: (c) => <Badge tone={stateTone[c.getValue()]}>{ts(c.getValue())}</Badge>,
        meta: { label: t('cols.state') },
      }),
      helper.display({
        id: 'review',
        header: t('cols.review'),
        cell: (c) =>
          c.row.original.review ? (
            <span className="text-callout">
              {tr(c.row.original.review.recommendation)}
              {c.row.original.review.recordedByName
                ? ` · ${c.row.original.review.recordedByName}`
                : ''}
            </span>
          ) : (
            '—'
          ),
        meta: { label: t('cols.review') },
      }),
      helper.accessor('extensions', {
        header: t('cols.extended'),
        cell: (c) => (c.getValue() > 0 ? t('times', { count: c.getValue() }) : '—'),
        meta: { label: t('cols.extended'), align: 'right' },
      }),
    ],
    [t, ts, tr],
  );
  if (query.isError && ['FORBIDDEN', 'NOT_FOUND'].includes(query.error.data?.code ?? ''))
    return <NoAccess />;
  const rows = query.data?.items ?? [];
  return (
    <CollectionPage
      header={{ title: t('title'), subtitle: t('subtitle') }}
      above={
        <div className="flex flex-col gap-4">
          <JoiningSectionNav />
          {query.isError && <LoadError query={query} />}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatTile label={ts('ending_soon')} value={counts?.ending_soon ?? 0} />
            <StatTile label={ts('due')} value={counts?.due ?? 0} />
            <StatTile label={ts('overdue')} value={counts?.overdue ?? 0} />
            <StatTile label={ts('on_track')} value={counts?.on_track ?? 0} />
          </div>
          <SegmentedControl
            aria-label={t('filter')}
            value={filter}
            onValueChange={setFilter}
            options={[
              { value: 'attention', label: t('filterAttention') },
              { value: 'all', label: t('filterAll') },
            ]}
          />
        </div>
      }
      table={
        query.isLoadingError ? null : !query.isLoading && rows.length === 0 && !query.isError ? (
          <FirstRun illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
        ) : (
          <DataTable
            label={t('title')}
            data={rows}
            columns={columns}
            getRowId={(r) => r.employmentId}
            loading={query.isLoading}
            searchPlaceholder={t('search')}
            exportFileName="probation"
            selectable={false}
            rowHref={(r) => JOINING_PATHS.probationRecord(r.employmentId)}
            onRowOpen={(r) => router.push(JOINING_PATHS.probationRecord(r.employmentId))}
            renderMobileRow={(r) => (
              <span className="flex items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{r.name}</span>
                  <span className="block truncate text-callout text-text-2">
                    {formatDate(r.endDate)}
                  </span>
                </span>
                <Badge tone={stateTone[r.state]}>{ts(r.state)}</Badge>
              </span>
            )}
          />
        )
      }
    />
  );
}

'use client';

import {
  Badge,
  Chip,
  CollectionPage,
  DataTable,
  EmptyState,
  Skeleton,
  createDataTableColumns,
  type DataTableColumn,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState, type ReactNode } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useDay, useErrorText } from '../hooks';
import type { TeamReviews } from '../hooks';
import { CycleStatusBadge } from './common';

/*
 * TESTIDS: team-reviews-page, team-filters, team-filter-<all|write|approve|done>, team-reviews,
 * team-row (data-id, data-mine), team-person-link, team-empty
 */

type TeamRow = TeamReviews['rows'][number];
type Filter = 'all' | 'write' | 'approve' | 'done';
const FILTERS: Filter[] = ['all', 'write', 'approve', 'done'];

const col = createDataTableColumns<TeamRow>();

function matches(row: TeamRow, filter: Filter, open: boolean): boolean {
  const active = row.state === 'active';
  switch (filter) {
    case 'all':
      return true;
    case 'write':
      return open && active && row.mine && !row.managerSubmitted;
    case 'approve':
      return open && active && row.mine && row.peersPending > 0;
    case 'done':
      return active && row.managerSubmitted;
  }
}

/** The reviews of the people the signed-in person manages (HR: everyone in their scope). */
export function TeamReviewsPage() {
  const t = useTranslations('performanceReviews.team');
  const errorText = useErrorText();
  const day = useDay();
  const [filter, setFilter] = useState<Filter>('all');
  const query = trpc.performance.reviews.team.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
  });
  const cycle = query.data?.cycle ?? null;
  const rows = useMemo(() => query.data?.rows ?? [], [query.data]);
  const open = cycle?.status === 'open';
  const counts = useMemo(
    () =>
      Object.fromEntries(FILTERS.map((f) => [f, rows.filter((r) => matches(r, f, open)).length])),
    [rows, open],
  );
  const filterLabels: Record<Filter, string> = {
    all: t('filter.all'),
    write: t('filter.write'),
    approve: t('filter.approve'),
    done: t('filter.done'),
  };
  const shown = useMemo(() => rows.filter((r) => matches(r, filter, open)), [rows, filter, open]);

  return (
    <div data-testid="team-reviews-page">
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: cycle ? cycle.name : t('subtitle'),
          ...(cycle
            ? {
                meta: (
                  <>
                    <CycleStatusBadge status={cycle.status} />
                    <Badge tone="neutral" icon={false}>
                      {t('managerDue', { date: day(cycle.managerDueOn) })}
                    </Badge>
                  </>
                ),
              }
            : {}),
        }}
        above={
          query.isError || rows.length > 0 ? (
            <div className="flex flex-col gap-3">
              {query.isError && <LoadError query={query} title={errorText(query.error)} />}
              {rows.length > 0 && (
                <div
                  role="group"
                  aria-label={t('filtersLabel')}
                  className="flex flex-wrap gap-2"
                  data-testid="team-filters"
                >
                  {FILTERS.map((f) => (
                    <Chip
                      key={f}
                      selected={filter === f}
                      onSelectedChange={() => setFilter(f)}
                      count={counts[f] ?? 0}
                      data-testid={`team-filter-${f}`}
                    >
                      {filterLabels[f]}
                    </Chip>
                  ))}
                </div>
              )}
            </div>
          ) : undefined
        }
        table={
          query.isLoadingError ? null : query.isLoading ? (
            <Skeleton className="h-48" rounded="card" />
          ) : (
            <div data-testid="team-reviews">
              <TeamTable
                rows={shown}
                empty={
                  <div data-testid="team-empty">
                    <EmptyState
                      illustration="people"
                      title={cycle === null ? t('noCycleTitle') : t('emptyTitle')}
                      description={
                        cycle === null
                          ? t('noCycleText')
                          : rows.length === 0
                            ? t('emptyText')
                            : t('emptyFilteredText')
                      }
                    />
                  </div>
                }
              />
            </div>
          )
        }
      />
    </div>
  );
}

const hrefOf = (id: string) => `/staff/performance/team/${id}`;

function DoneBadge({ yes }: { yes: boolean }) {
  const t = useTranslations('performanceReviews.team');
  return <Badge tone={yes ? 'positive' : 'neutral'}>{yes ? t('done') : t('notYet')}</Badge>;
}

function OutcomeBadge({ row }: { row: TeamRow }) {
  const t = useTranslations('performanceReviews.team');
  if (row.acknowledged) return <Badge tone="positive">{t('acknowledged')}</Badge>;
  if (row.released) return <Badge tone="accent">{t('released')}</Badge>;
  return <Badge tone="neutral">{t('notReleased')}</Badge>;
}

function PeersText({ row }: { row: TeamRow }) {
  const t = useTranslations('performanceReviews.team');
  return (
    <>
      {t('peersCell', {
        approved: row.peersApproved,
        pending: row.peersPending,
        submitted: row.peersSubmitted,
      })}
    </>
  );
}

function RowCaption({ row }: { row: TeamRow }) {
  const t = useTranslations('performanceReviews.team');
  return <>{row.state === 'excluded' ? t('excluded') : row.mine ? t('youWrite') : t('readOnly')}</>;
}

const ratingText = (row: TeamRow) => (row.managerRating === null ? '—' : String(row.managerRating));

function PersonLink({ row }: { row: TeamRow }) {
  return (
    <Link
      href={hrefOf(row.reviewId)}
      onClick={(event) => event.stopPropagation()}
      className="rounded-control text-callout font-medium text-accent-ink hover:underline focus-visible:outline-2 focus-visible:outline-accent"
      data-testid="team-person-link"
    >
      {row.name}
    </Link>
  );
}

function TeamTable({ rows, empty }: { rows: TeamRow[]; empty: ReactNode }) {
  const t = useTranslations('performanceReviews.team');
  const router = useRouter();

  const columns = useMemo(
    () =>
      [
        col.accessor((r) => r.name, {
          id: 'person',
          header: t('person'),
          meta: { label: t('person'), primary: true },
          cell: (info) => {
            const r = info.row.original;
            return (
              <span
                className="flex flex-col"
                data-testid="team-row"
                data-id={r.reviewId}
                data-mine={r.mine}
              >
                <PersonLink row={r} />
                <span className="text-caption text-text-2">
                  <RowCaption row={r} />
                </span>
              </span>
            );
          },
        }),
        col.accessor((r) => r.departmentName ?? '', {
          id: 'department',
          header: t('department'),
          meta: { label: t('department') },
          cell: (info) => <span>{info.row.original.departmentName ?? '—'}</span>,
        }),
        col.accessor((r) => r.gradeLabel ?? '', {
          id: 'grade',
          header: t('grade'),
          meta: { label: t('grade') },
          cell: (info) => <span>{info.row.original.gradeLabel ?? '—'}</span>,
        }),
        col.accessor((r) => String(r.selfSubmitted), {
          id: 'self',
          header: t('self'),
          meta: { label: t('self') },
          cell: (info) => <DoneBadge yes={info.row.original.selfSubmitted} />,
        }),
        col.accessor((r) => r.peersSubmitted, {
          id: 'peers',
          header: t('peers'),
          meta: { label: t('peers') },
          cell: (info) => (
            <span className="text-callout">
              <PeersText row={info.row.original} />
            </span>
          ),
        }),
        col.accessor((r) => String(r.managerSubmitted), {
          id: 'manager',
          header: t('manager'),
          meta: { label: t('manager') },
          cell: (info) => <DoneBadge yes={info.row.original.managerSubmitted} />,
        }),
        col.accessor((r) => r.managerRating ?? -1, {
          id: 'rating',
          header: t('rating'),
          meta: { label: t('rating'), align: 'right' },
          cell: (info) => <span className="num">{ratingText(info.row.original)}</span>,
        }),
        col.accessor((r) => (r.acknowledged ? 2 : r.released ? 1 : 0), {
          id: 'outcome',
          header: t('outcome'),
          meta: { label: t('outcome') },
          cell: (info) => <OutcomeBadge row={info.row.original} />,
        }),
      ] as DataTableColumn<TeamRow>[],
    [t],
  );

  return (
    <DataTable<TeamRow>
      data={rows}
      columns={columns}
      getRowId={(r) => r.reviewId}
      label={t('title')}
      selectable={false}
      searchPlaceholder={t('search')}
      onRowOpen={(r) => router.push(hrefOf(r.reviewId))}
      empty={empty}
      renderMobileRow={(r) => (
        <div
          className="flex flex-col gap-2 py-1"
          data-testid="team-row"
          data-id={r.reviewId}
          data-mine={r.mine}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <span className="text-callout font-medium text-accent-ink">{r.name}</span>
              <p className="text-caption text-text-2">
                {[r.departmentName, r.gradeLabel].filter(Boolean).join(' · ') || (
                  <RowCaption row={r} />
                )}
              </p>
            </div>
            <span className="num shrink-0 text-callout">
              {t('ratingShort', { rating: ratingText(r) })}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span className="text-caption text-text-2">{t('self')}</span>
              <DoneBadge yes={r.selfSubmitted} />
            </span>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span className="text-caption text-text-2">{t('manager')}</span>
              <DoneBadge yes={r.managerSubmitted} />
            </span>
            <OutcomeBadge row={r} />
          </div>
          <p className="text-caption text-text-2">
            <PeersText row={r} /> · <RowCaption row={r} />
          </p>
        </div>
      )}
    />
  );
}

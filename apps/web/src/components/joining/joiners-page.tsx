'use client';

import {
  Badge,
  CollectionPage,
  createDataTableColumns,
  DataTable,
  FirstRun,
  SegmentedControl,
  formatDate,
} from '@solarhr/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo } from 'react';
import { trpc } from '../../trpc/client';
import { NoAccess } from '../hiring/no-access';
import { JoiningSectionNav } from './nav';
import { JOINING_PATHS, statusTone, useT, type JoinerRow } from './hooks';
import { LoadError } from '../load-error';
import { useUrlParam } from '../org/url-params';
import { RowLink } from '../org/row-link';

const helper = createDataTableColumns<JoinerRow>();
type Filter = 'preparing' | 'joined' | 'all';

/** Who joins when, what is outstanding and on whom: the joiners of the people in scope, soonest first. */
export function JoinersPage() {
  const t = useT('list');
  const ts = useT('status');
  const to = useT('owners');
  const tob = useT('onboardingStatus');
  const router = useRouter();
  const [filter, setFilter] = useUrlParam<Filter>('status', 'preparing', [
    'preparing',
    'joined',
    'all',
  ]);
  const list = trpc.joining.list.useQuery(filter === 'all' ? {} : { status: [filter] }, {
    retry: false,
  });

  /** One line for each kind of owner with open tasks, so the column stays narrow however many there are. */
  const owners = (row: JoinerRow) =>
    (['hr', 'reporting_manager', 'role', 'buddy', 'joiner'] as const)
      .filter((k) => row.openByOwner[k] > 0)
      .map((k) => ({ key: k, text: `${to(k)} ${row.openByOwner[k]}` }));

  const columns = useMemo(
    () => [
      helper.accessor('name', {
        header: t('cols.joiner'),
        cell: (c) => (
          <span className="flex flex-col">
            <span className="font-medium">
              <RowLink href={JOINING_PATHS.joiner(c.row.original.id)}>{c.getValue()}</RowLink>
            </span>
            <span className="text-caption text-text-2">{c.row.original.positionTitle}</span>
          </span>
        ),
        meta: { label: t('cols.joiner') },
      }),
      helper.accessor('joiningDate', {
        header: t('cols.joining'),
        cell: (c) => (
          <span className="flex flex-col">
            <span className="num">{formatDate(c.getValue())}</span>
            <span className="text-caption text-text-2" data-testid="days">
              {c.row.original.status === 'preparing'
                ? c.row.original.daysToJoining >= 0
                  ? t('days', { count: c.row.original.daysToJoining })
                  : t('daysAgo', { count: -c.row.original.daysToJoining })
                : ''}
            </span>
          </span>
        ),
        meta: { label: t('cols.joining') },
      }),
      helper.accessor('status', {
        header: t('cols.status'),
        filterFn: 'inSet',
        cell: (c) => <Badge tone={statusTone[c.getValue()]}>{ts(c.getValue())}</Badge>,
        meta: { label: t('cols.status') },
      }),
      helper.display({
        id: 'onboarding',
        header: t('cols.onboarding'),
        cell: (c) => (c.row.original.onboarding ? tob(c.row.original.onboarding) : '—'),
        meta: { label: t('cols.onboarding') },
      }),
      helper.display({
        id: 'tasks',
        header: t('cols.tasks'),
        cell: (c) => {
          const r = c.row.original;
          return (
            <span className="flex flex-col py-2">
              <span className="num">
                {r.tasksTotal - r.tasksOpen}/{r.tasksTotal}
              </span>
              {r.tasksOverdue > 0 && (
                <Badge tone="negative">{t('overdue', { count: r.tasksOverdue })}</Badge>
              )}
            </span>
          );
        },
        meta: { label: t('cols.tasks'), align: 'right' },
      }),
      helper.display({
        id: 'onwhom',
        header: t('cols.onWhom'),
        cell: (c) => {
          const lines = owners(c.row.original);
          return lines.length === 0 ? (
            '—'
          ) : (
            <span className="flex flex-col py-2 text-callout" data-testid="waiting-on">
              {lines.map((l) => (
                <span key={l.key} className="whitespace-nowrap">
                  {l.text}
                </span>
              ))}
            </span>
          );
        },
        meta: { label: t('cols.onWhom') },
      }),
      helper.display({
        id: 'policies',
        header: t('cols.policies'),
        cell: (c) =>
          c.row.original.policiesUnsigned > 0 ? (
            <Badge tone="warning">
              {t('unsigned', { count: c.row.original.policiesUnsigned })}
            </Badge>
          ) : (
            '—'
          ),
        meta: { label: t('cols.policies') },
      }),
      helper.display({
        id: 'conversion',
        header: t('cols.conversion'),
        cell: (c) =>
          c.row.original.conversion === 'none' ? '—' : t(`conversion.${c.row.original.conversion}`),
        meta: { label: t('cols.conversion') },
      }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, ts, to, tob],
  );

  // Anyone on staff may own a task: without the right to see joiners, "Joining" opens their own tasks.
  const denied = list.isError && ['FORBIDDEN', 'NOT_FOUND'].includes(list.error.data?.code ?? '');
  useEffect(() => {
    if (denied) router.replace(JOINING_PATHS.tasks);
  }, [denied, router]);
  if (denied) return <NoAccess />;
  const rows = list.data?.joiners ?? [];
  return (
    <CollectionPage
      header={{ title: t('title'), subtitle: t('subtitle') }}
      above={
        <div className="flex flex-col gap-4">
          <JoiningSectionNav />
          {list.isError && <LoadError query={list} />}
          <SegmentedControl
            aria-label={t('filter')}
            value={filter}
            onValueChange={setFilter}
            options={[
              { value: 'preparing', label: t('filterPreparing') },
              { value: 'joined', label: t('filterJoined') },
              { value: 'all', label: t('filterAll') },
            ]}
          />
        </div>
      }
      table={
        list.isLoadingError ? null : !list.isLoading && rows.length === 0 && !list.isError ? (
          <FirstRun illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
        ) : (
          <DataTable
            label={t('title')}
            data={rows}
            columns={columns}
            getRowId={(r) => r.id}
            loading={list.isLoading}
            searchPlaceholder={t('search')}
            exportFileName="joiners"
            selectable={false}
            rowHref={(r) => JOINING_PATHS.joiner(r.id)}
            onRowOpen={(r) => router.push(JOINING_PATHS.joiner(r.id))}
            renderMobileRow={(r) => (
              <span className="flex items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{r.name}</span>
                  <span className="block truncate text-callout text-text-2">
                    {formatDate(r.joiningDate)} ·{' '}
                    {owners(r)
                      .map((l) => l.text)
                      .join(' · ') || t('nothingOpen')}
                  </span>
                </span>
                <Badge tone={statusTone[r.status]}>{ts(r.status)}</Badge>
              </span>
            )}
          />
        )
      }
    />
  );
}

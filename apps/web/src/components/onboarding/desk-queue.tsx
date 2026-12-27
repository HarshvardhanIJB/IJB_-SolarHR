'use client';

import {
  Badge,
  Button,
  CollectionPage,
  createDataTableColumns,
  DataTable,
  FirstRun,
  SegmentedControl,
  formatDate,
} from '@solarhr/ui';
import { Settings } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo } from 'react';
import { trpc } from '../../trpc/client';
import { NoAccess } from '../hiring/no-access';
import { HiringSectionNav } from '../hiring/section-nav';
import { caseTone, ONBOARDING_PATHS, useT, type QueueRow } from './hooks';
import { KIT_PATHS } from './kit-shared';
import { LoadError } from '../load-error';
import { useUrlParam } from '../org/url-params';
import { RowLink } from '../org/row-link';

const helper = createDataTableColumns<QueueRow>();

/**
 * Who is waiting on whom: every onboarding case in scope, soonest joining first, with the days left, the
 * items waiting for a decision and the ones overdue. A case opens on the verification desk.
 */
export function DeskQueuePage() {
  const t = useT('queue');
  const ts = useT('caseStatus');
  const tw = useT('waiting');
  const router = useRouter();
  const [waiting, setWaiting] = useUrlParam<'all' | 'candidate' | 'hr'>('waiting', 'all', [
    'all',
    'candidate',
    'hr',
  ]);
  const list = trpc.onboarding.list.useQuery(waiting === 'all' ? {} : { waitingOn: waiting }, {
    retry: false,
  });
  const settings = trpc.onboarding.settings.get.useQuery(undefined, { retry: false });
  const parts = trpc.joiningKit.parts.mine.useQuery(undefined, { retry: false });

  const columns = useMemo(
    () => [
      helper.accessor('candidateName', {
        header: t('cols.candidate'),
        cell: (c) => (
          <span className="flex flex-col">
            <span className="font-medium">
              <RowLink href={ONBOARDING_PATHS.case(c.row.original.caseId)}>{c.getValue()}</RowLink>
            </span>
            <span className="text-caption text-text-2">{c.row.original.positionTitle}</span>
          </span>
        ),
        meta: { label: t('cols.candidate') },
      }),
      helper.accessor('status', {
        header: t('cols.status'),
        filterFn: 'inSet',
        cell: (c) => <Badge tone={caseTone[c.getValue()]}>{ts(c.getValue())}</Badge>,
        meta: {
          label: t('cols.status'),
          filter: {
            options: ['open', 'in_review', 'verified'].map((s) => ({ value: s, label: ts(s) })),
          },
        },
      }),
      helper.accessor('waitingOn', {
        header: t('cols.waiting'),
        cell: (c) => (
          <span className="text-callout">{c.getValue() === 'nobody' ? '—' : tw(c.getValue())}</span>
        ),
        meta: { label: t('cols.waiting') },
      }),
      helper.accessor('daysToJoining', {
        header: t('cols.days'),
        cell: (c) => (
          <span
            className={`num ${c.row.original.overdue ? 'text-negative-ink' : ''}`}
            data-testid="days"
          >
            {c.getValue() >= 0 ? t('days', { count: c.getValue() }) : t('joined')}
          </span>
        ),
        meta: { label: t('cols.days'), align: 'right' },
      }),
      helper.accessor('joiningDate', {
        header: t('cols.joining'),
        cell: (c) => <span className="num">{formatDate(c.getValue())}</span>,
        meta: { label: t('cols.joining') },
      }),
      helper.display({
        id: 'progress',
        header: t('cols.progress'),
        cell: (c) => {
          const n = c.row.original.counts;
          const total = Object.values(n).reduce((a, b) => a + b, 0);
          return (
            <span className="num">
              {n.accepted + n.to_follow}/{total}
            </span>
          );
        },
        meta: { label: t('cols.progress'), align: 'right' },
      }),
      helper.display({
        id: 'waitingForYou',
        header: t('cols.toCheck'),
        cell: (c) =>
          c.row.original.counts.submitted > 0 ? (
            <Badge tone="accent">{c.row.original.counts.submitted}</Badge>
          ) : null,
        meta: { label: t('cols.toCheck') },
      }),
      helper.display({
        id: 'overdue',
        header: t('cols.overdue'),
        cell: (c) =>
          c.row.original.followOverdue > 0 || c.row.original.overdue ? (
            <Badge tone="negative">
              {c.row.original.followOverdue > 0
                ? t('followOverdue', { count: c.row.original.followOverdue })
                : t('late')}
            </Badge>
          ) : null,
        meta: { label: t('cols.overdue') },
      }),
    ],
    [t, ts, tw],
  );

  if (list.isError && ['FORBIDDEN', 'NOT_FOUND'].includes(list.error.data?.code ?? ''))
    return <NoAccess />;
  const rows = list.data?.cases ?? [];
  return (
    <CollectionPage
      header={{
        title: t('title'),
        subtitle: t('subtitle'),
        actions:
          settings.data || (parts.data?.length ?? 0) > 0 ? (
            <>
              {(parts.data?.length ?? 0) > 0 && (
                <Button asChild variant="secondary">
                  <Link href={KIT_PATHS.parts}>{t('partsToSign')}</Link>
                </Button>
              )}
              {settings.data && (
                <Button asChild variant="secondary" leading={<Settings aria-hidden="true" />}>
                  <Link href={ONBOARDING_PATHS.settings}>{t('settings')}</Link>
                </Button>
              )}
            </>
          ) : undefined,
      }}
      above={
        <div className="flex flex-col gap-4">
          <HiringSectionNav />
          {list.isError && <LoadError query={list} />}
          <SegmentedControl
            aria-label={t('filter')}
            value={waiting}
            onValueChange={setWaiting}
            options={[
              { value: 'all', label: t('all') },
              { value: 'candidate', label: tw('candidate') },
              { value: 'hr', label: tw('hr') },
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
            getRowId={(r) => r.caseId}
            loading={list.isLoading}
            searchPlaceholder={t('search')}
            exportFileName="onboarding"
            selectable={false}
            onRowOpen={(r) => router.push(ONBOARDING_PATHS.case(r.caseId))}
            renderMobileRow={(r) => (
              <span className="flex items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{r.candidateName}</span>
                  <span className="block truncate text-callout text-text-2">
                    {r.daysToJoining >= 0 ? t('days', { count: r.daysToJoining }) : t('joined')} ·{' '}
                    {tw(r.waitingOn)}
                  </span>
                </span>
                <Badge tone={caseTone[r.status]}>{ts(r.status)}</Badge>
              </span>
            )}
          />
        )
      }
    />
  );
}

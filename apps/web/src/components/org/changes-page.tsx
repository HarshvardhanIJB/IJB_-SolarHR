'use client';

import {
  Badge,
  CollectionPage,
  DataTable,
  FirstRun,
  Page,
  PageHeader,
  createDataTableColumns,
  formatDate,
  useInspector,
  type DataTableView,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useMemo } from 'react';
import { trpc } from '../../trpc/client';
import { ApprovalPanel } from './approval-panel';
import { useErrorText, useLookups, type RouterOutputs } from './hooks';
import { NoAccess } from './no-access';
import { OrgSectionNav } from './section-nav';
import { LoadError } from '../load-error';

type Change = RouterOutputs['org']['positions']['changes'][number];

const helper = createDataTableColumns<Change & { departmentName: string }>();
const tone = {
  pending: 'accent',
  approved: 'positive',
  // Decided: nobody has to act on it any more.
  rejected: 'neutral',
  sent_back: 'warning',
  withdrawn: 'neutral',
} as const;

/** Organisation → Changes: structure changes waiting for, or past, approval. */
export function ChangesPage() {
  const t = useTranslations('org.changes');
  const tr = useTranslations('org.record');
  const errorText = useErrorText();
  const lookups = useLookups();
  const inspector = useInspector();
  const changes = trpc.org.positions.changes.useQuery(undefined, { retry: false });

  const rows = useMemo(
    () =>
      (changes.data ?? []).map((c) => ({
        ...c,
        departmentName: lookups.department(c.departmentId),
      })),
    [changes.data, lookups],
  );
  const views: DataTableView[] = [
    {
      id: 'waiting',
      name: t('views.waiting'),
      state: { columnFilters: [{ id: 'status', value: ['pending', 'sent_back'] }] },
    },
    { id: 'all', name: t('views.all'), state: {} },
  ];
  const columns = useMemo(
    () => [
      helper.accessor('label', {
        header: t('cols.change'),
        meta: { label: t('cols.change'), primary: true },
        enableHiding: false,
        cell: (c) => <span className="font-medium">{c.getValue()}</span>,
      }),
      helper.accessor((c) => tr(`kind.${c.kind}`), {
        id: 'kind',
        header: t('cols.kind'),
        meta: { label: t('cols.kind') },
      }),
      helper.accessor('departmentName', {
        header: t('cols.department'),
        meta: { label: t('cols.department') },
      }),
      helper.accessor('status', {
        header: t('cols.status'),
        filterFn: 'inSet',
        cell: (c) => <Badge tone={tone[c.getValue()]}>{tr(`changeStatus.${c.getValue()}`)}</Badge>,
        meta: {
          label: t('cols.status'),
          filter: {
            options: (['pending', 'sent_back', 'approved', 'rejected', 'withdrawn'] as const).map(
              (s) => ({
                value: s,
                label: tr(`changeStatus.${s}`),
              }),
            ),
          },
        },
      }),
      helper.accessor('effectiveFrom', {
        header: t('cols.effective'),
        meta: { label: t('cols.effective'), align: 'right' },
        cell: (c) => <span className="num">{formatDate(c.getValue())}</span>,
      }),
      helper.accessor('createdAt', {
        header: t('cols.proposed'),
        meta: { label: t('cols.proposed'), align: 'right' },
        cell: (c) => <span className="num">{formatDate(c.getValue())}</span>,
      }),
    ],
    [t, tr],
  );

  if (changes.isError && changes.error.data?.code === 'FORBIDDEN') {
    return (
      <Page>
        <PageHeader title={t('title')} tabs={<OrgSectionNav inHeader />} />
        <NoAccess />
      </Page>
    );
  }
  return (
    <CollectionPage
      header={{
        title: t('title'),
        subtitle: t('subtitle'),
        tabs: <OrgSectionNav inHeader />,
      }}
      above={
        changes.isError ? (
          <LoadError query={changes} title={t('loadFailed')}>
            {errorText(changes.error)}
          </LoadError>
        ) : undefined
      }
      table={
        changes.isLoadingError ? null : !changes.isLoading && rows.length === 0 ? (
          <FirstRun illustration="done" title={t('emptyTitle')} description={t('emptyBody')} />
        ) : (
          <DataTable
            label={t('title')}
            data={rows}
            columns={columns}
            getRowId={(r) => r.id}
            loading={changes.isLoading}
            views={views}
            selectable={false}
            maxHeight="fill"
            searchPlaceholder={t('search')}
            onRowOpen={(c) =>
              inspector.open({
                key: c.id,
                title: c.label,
                description: tr(`kind.${c.kind}`),
                content: (
                  <div className="flex flex-col gap-4">
                    {c.reason && <p className="text-body">{c.reason}</p>}
                    {c.positionId && (
                      <Link
                        className="text-callout text-accent-ink hover:underline"
                        href={`/staff/organisation/positions/${c.positionId}`}
                        onClick={() => inspector.close()}
                      >
                        {t('openPosition')}
                      </Link>
                    )}
                    {c.approvalRequestId ? (
                      <ApprovalPanel requestId={c.approvalRequestId} />
                    ) : (
                      <p className="text-callout text-text-2">{t('noApproval')}</p>
                    )}
                  </div>
                ),
              })
            }
          />
        )
      }
    />
  );
}

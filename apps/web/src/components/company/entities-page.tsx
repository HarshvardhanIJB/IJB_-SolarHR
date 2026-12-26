'use client';

import {
  Badge,
  Button,
  CollectionPage,
  DataTable,
  FirstRun,
  createDataTableColumns,
  formatDate,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useCan, type RouterOutputs } from '../org/hooks';
import { EntityForm } from './entity-form';
import { PendingChanges } from './pending-changes';
import {
  CompanySectionNav,
  NoApproverNotice,
  NoAccess,
  SentBanner,
  forbidden,
  useStateLabel,
  useCompanyErrorText,
} from './shared';
import { RowLink } from '../org/row-link';

type Entity = RouterOutputs['org']['entities']['list'][number];
const helper = createDataTableColumns<Entity>();

/** Settings › Company: the legal entities (a Collection). Adding one opens a form; a second person approves it. */
export function EntitiesPage() {
  const t = useTranslations('company.entities');
  const tc = useTranslations('company.common');
  const router = useRouter();
  const { can } = useCan();
  const errorText = useCompanyErrorText();
  const stateLabel = useStateLabel();
  const utils = trpc.useUtils();
  const list = trpc.org.entities.list.useQuery(undefined, { retry: false });
  const changes = trpc.company.entities.changes.useQuery(undefined, { retry: false });
  const waiting = useMemo(
    () => (changes.data ?? []).filter((c) => c.status === 'pending' || c.status === 'sent_back'),
    [changes.data],
  );
  const [adding, setAdding] = useState(false);
  const [sent, setSent] = useState(false);
  const canManage = can('core.entity.manage');

  const pendingTargets = useMemo(
    () => new Set(waiting.map((c) => c.targetId).filter(Boolean)),
    [waiting],
  );
  const statusBadge = useCallback(
    (row: { id: string; closedOn: string | null }) => {
      if (row.closedOn)
        return <Badge tone="neutral">{tc('closed', { date: formatDate(row.closedOn) })}</Badge>;
      if (pendingTargets.has(row.id)) return <Badge tone="warning">{tc('pendingApproval')}</Badge>;
      return <Badge tone="positive">{tc('active')}</Badge>;
    },
    [tc, pendingTargets],
  );
  const columns = useMemo(
    () => [
      helper.accessor('code', {
        header: t('cols.code'),
        meta: { label: t('cols.code'), primary: true },
        enableHiding: false,
        cell: (c) => (
          <RowLink href={`/staff/settings/company/${c.row.original.id}`} className="num">
            {c.getValue()}
          </RowLink>
        ),
      }),
      helper.accessor('legalName', { header: t('cols.name'), meta: { label: t('cols.name') } }),
      helper.accessor('panMasked', {
        header: t('cols.pan'),
        meta: { label: t('cols.pan') },
        cell: (c) => <span className="num">{c.getValue() ?? '—'}</span>,
      }),
      helper.accessor('stateCode', {
        header: t('cols.state'),
        meta: { label: t('cols.state') },
        cell: (c) => stateLabel(c.getValue()),
      }),
      helper.display({
        id: 'status',
        header: t('cols.status'),
        meta: { label: t('cols.status') },
        cell: (c) => statusBadge(c.row.original),
      }),
    ],
    [t, statusBadge, stateLabel],
  );

  if (forbidden(list.error)) {
    return (
      <>
        <CompanySectionNav />
        <NoAccess />
      </>
    );
  }
  const addButton = canManage ? (
    <Button variant="primary" leading={<Plus />} onClick={() => setAdding(true)}>
      {t('new')}
    </Button>
  ) : undefined;

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          ...(addButton ? { actions: addButton } : {}),
        }}
        above={
          <>
            <CompanySectionNav />
            {sent && <SentBanner onDismiss={() => setSent(false)} />}
            {canManage && <NoApproverNotice />}
            {Boolean(list.error) && (
              <LoadError query={{ refetch: list.refetch }} title={tc('loadFailed')}>
                {errorText(list.error)}
              </LoadError>
            )}
            <PendingChanges
              changes={changes.data ?? []}
              onDecided={() => {
                void utils.company.invalidate();
                void utils.org.entities.invalidate();
              }}
            />
          </>
        }
        table={
          list.error && !list.data ? null : !list.isLoading && (list.data ?? []).length === 0 ? (
            <FirstRun
              illustration="org"
              title={t('emptyTitle')}
              description={t('emptyBody')}
              {...(addButton ? { action: addButton } : {})}
            />
          ) : (
            <DataTable
              label={t('title')}
              data={list.data ?? []}
              columns={columns}
              getRowId={(r) => r.id}
              loading={list.isLoading}
              selectable={false}
              searchPlaceholder={t('search')}
              onRowOpen={(row) => router.push(`/staff/settings/company/${row.id}`)}
              // The phone row is one button, so it must not hold the table's link.
              renderMobileRow={(row) => (
                <span className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{row.legalName}</span>
                    <span className="num block truncate text-callout text-text-2">{row.code}</span>
                  </span>
                  {statusBadge(row)}
                </span>
              )}
            />
          )
        }
      />
      <EntityForm
        open={adding}
        onOpenChange={setAdding}
        onSent={() => {
          setSent(true);
          void utils.company.invalidate();
        }}
      />
    </>
  );
}

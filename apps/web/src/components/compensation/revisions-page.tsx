'use client';

import {
  Badge,
  Banner,
  Button,
  CollectionPage,
  createDataTableColumns,
  DataTable,
  DescriptionList,
  FirstRun,
  GradePill,
  Sheet,
  SheetContent,
  formatDate,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { ApprovalPanel } from '../org/approval-panel';
import { LoadError } from '../load-error';
import { CompensationSectionNav } from './section-nav';
import { NoAccess } from './no-access';
import { RevisionSheet } from './revision-sheet';
import { STATUS_TONE, useCan, type CompOutputs } from './hooks';

export type RevisionRow = CompOutputs['revisions']['list'][number];
const helper = createDataTableColumns<RevisionRow>();

const STATUSES = ['pending', 'active', 'superseded', 'rejected', 'withdrawn'] as const;
const BAND_TONE = {
  within: 'positive',
  below: 'warning',
  above: 'warning',
  none: 'neutral',
} as const;
const LETTER_TONE = {
  waiting_approval: 'neutral',
  queued: 'neutral',
  waiting_for_template: 'warning',
  ready: 'accent',
  acknowledged: 'positive',
  failed: 'negative',
  none: 'neutral',
} as const;

/** Pay revisions of everyone in scope: from when, why, where in the band, the letter. Never the amount. */
export function RevisionsPage() {
  const t = useTranslations('compensation.revisions');
  const { can } = useCan();
  const list = trpc.compensation.revisions.list.useQuery(undefined, { retry: false });
  const utils = trpc.useUtils();
  const [open, setOpen] = useState<RevisionRow | null>(null);
  const [proposing, setProposing] = useState(false);

  const columns = useMemo(
    () => [
      helper.accessor('personName', {
        header: t('cols.person'),
        cell: (c) => (
          <span className="flex items-baseline gap-2">
            <span className="font-medium">{c.getValue()}</span>
            <span className="text-caption text-text-2">
              {[c.row.original.employeeCode, c.row.original.title].filter(Boolean).join(' · ')}
            </span>
          </span>
        ),
        meta: { label: t('cols.person') },
      }),
      helper.accessor('effectiveFrom', {
        header: t('cols.effective'),
        cell: (c) => <span className="num">{formatDate(c.getValue())}</span>,
        meta: { label: t('cols.effective'), align: 'right' },
      }),
      helper.accessor('reason', {
        header: t('cols.reason'),
        cell: (c) => t(`reasons.${c.getValue() as 'revision'}` as never),
        meta: { label: t('cols.reason') },
      }),
      helper.accessor('status', {
        header: t('cols.status'),
        filterFn: 'inSet',
        cell: (c) => (
          <Badge tone={STATUS_TONE[c.getValue() as keyof typeof STATUS_TONE]}>
            {t(`status.${c.getValue() as 'pending'}` as never)}
          </Badge>
        ),
        meta: {
          label: t('cols.status'),
          filter: { options: STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) })) },
        },
      }),
      helper.accessor('bandState', {
        header: t('cols.band'),
        filterFn: 'inSet',
        cell: (c) => (
          <Badge tone={BAND_TONE[c.getValue()]}>{t(`band.${c.getValue()}` as never)}</Badge>
        ),
        meta: {
          label: t('cols.band'),
          filter: {
            options: (['within', 'below', 'above', 'none'] as const).map((s) => ({
              value: s,
              label: t(`band.${s}`),
            })),
          },
        },
      }),
      helper.accessor('letterStatus', {
        header: t('cols.letter'),
        cell: (c) => (
          <Badge tone={LETTER_TONE[c.getValue() as keyof typeof LETTER_TONE] ?? 'neutral'}>
            {t(`letterStatus.${c.getValue() as 'ready'}` as never)}
          </Badge>
        ),
        meta: { label: t('cols.letter') },
      }),
    ],
    [t],
  );

  if (list.isLoadingError && list.error.data?.code === 'FORBIDDEN') return <NoAccess />;
  const rows = list.data ?? [];
  const failedRefresh = list.isError && !list.isLoadingError;
  const canPropose = can('compensation.revision.propose');
  const outside = rows.filter(
    (r) => r.status === 'pending' && (r.bandState === 'below' || r.bandState === 'above'),
  ).length;
  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          tabs: <CompensationSectionNav inHeader />,
          subtitle: t('subtitle'),
          actions: canPropose ? (
            <Button
              variant="primary"
              leading={<Plus />}
              onClick={() => setProposing(true)}
              data-testid="new-revision"
            >
              {t('new')}
            </Button>
          ) : undefined,
        }}
        above={
          failedRefresh || outside > 0 ? (
            <div className="flex flex-col gap-4">
              {failedRefresh && <LoadError query={list} />}
              {outside > 0 && (
                <Banner tone="warning" title={t('outsideWaiting', { count: outside })} />
              )}
            </div>
          ) : undefined
        }
        table={
          list.isLoadingError ? (
            <LoadError query={list} />
          ) : list.data && rows.length === 0 ? (
            <FirstRun illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
          ) : (
            <DataTable
              label={t('title')}
              data={rows}
              columns={columns}
              getRowId={(r) => r.id}
              loading={!list.data}
              searchPlaceholder={t('search')}
              exportFileName="pay-revisions"
              selectable={false}
              onRowOpen={(r) => setOpen(r)}
              renderMobileRow={(r) => (
                <span className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{r.personName}</span>
                    <span className="block truncate text-callout text-text-2">
                      {`${formatDate(r.effectiveFrom)} · ${t(`status.${r.status as 'pending'}` as never)}`}
                    </span>
                  </span>
                  <GradePill grade={r.gradeCode} />
                </span>
              )}
            />
          )
        }
      />
      <Sheet open={open !== null} onOpenChange={(o) => !o && setOpen(null)}>
        <SheetContent
          width="lg"
          title={open?.personName ?? ''}
          description={open ? [open.employeeCode, open.title].filter(Boolean).join(' · ') : ''}
        >
          {open && (
            <div className="flex flex-col gap-4" data-testid="revision-detail">
              <DescriptionList
                columns={2}
                items={[
                  {
                    label: t('cols.effective'),
                    value: <span className="num">{formatDate(open.effectiveFrom)}</span>,
                  },
                  {
                    label: t('cols.reason'),
                    value: t(`reasons.${open.reason as 'revision'}` as never),
                  },
                  {
                    label: t('cols.status'),
                    value: t(`status.${open.status as 'pending'}` as never),
                  },
                  { label: t('cols.band'), value: t(`band.${open.bandState}` as never) },
                  {
                    label: t('cols.letter'),
                    value: t(`letterStatus.${open.letterStatus as 'ready'}` as never),
                  },
                ]}
              />
              {open.exceptionNote && (
                <Banner tone="warning" title={t('exception')}>
                  {open.exceptionNote}
                </Banner>
              )}
              {open.correctsRevisionId && <Banner tone="info" title={t('corrects')} />}
              {open.status === 'pending' && open.approvalRequestId && (
                <ApprovalPanel
                  requestId={open.approvalRequestId}
                  onDecided={() => void utils.compensation.invalidate()}
                />
              )}
            </div>
          )}
        </SheetContent>
      </Sheet>
      {proposing && <RevisionSheet open onClose={() => setProposing(false)} />}
    </>
  );
}

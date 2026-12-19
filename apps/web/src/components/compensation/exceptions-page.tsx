'use client';

import {
  Badge,
  Button,
  CollectionPage,
  createDataTableColumns,
  DataTable,
  FirstRun,
  Sheet,
  SheetContent,
  formatDate,
} from '@solarhr/ui';
import { Eye, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { ApprovalPanel } from '../org/approval-panel';
import { RevealDialog } from '../people/reveal-dialog';
import { ExceptionSheet } from './exception-sheet';
import { CompensationSectionNav } from './section-nav';
import { NoAccess } from './no-access';
import { STATUS_TONE, rupees, useCan, useCompError, type ExceptionRow } from './hooks';
import { LoadError } from '../load-error';

const helper = createDataTableColumns<ExceptionRow>();

/** Allowance exceptions: requests outside the grade's entitlement, decided through approval. */
export function ExceptionsPage() {
  const t = useTranslations('compensation.exceptions');
  const errorText = useCompError();
  const { can } = useCan();
  const list = trpc.compensation.exceptions.list.useQuery(undefined, { retry: false });
  const utils = trpc.useUtils();
  const [requesting, setRequesting] = useState(false);
  const [open, setOpen] = useState<ExceptionRow | null>(null);
  const [revealing, setRevealing] = useState<ExceptionRow | null>(null);
  const reveal = trpc.compensation.exceptions.reveal.useMutation();

  const columns = useMemo(
    () => [
      helper.accessor('personName', {
        header: t('cols.person'),
        cell: (c) => (
          <span className="flex flex-col">
            <span className="font-medium">{c.getValue()}</span>
            <span className="text-caption text-text-2">{c.row.original.gradeCode}</span>
          </span>
        ),
        meta: { label: t('cols.person') },
      }),
      helper.accessor('allowanceKey', {
        header: t('cols.allowance'),
        filterFn: 'inSet',
        cell: (c) => t(`allowances.${c.getValue()}` as never),
        meta: {
          label: t('cols.allowance'),
          filter: {
            options: ['hra', 'conveyance', 'site', 'mobile', 'food', 'vehicle', 'daily'].map(
              (k) => ({
                value: k,
                label: t(`allowances.${k}` as never),
              }),
            ),
          },
        },
      }),
      helper.accessor('amount', {
        header: t('cols.amount'),
        enableSorting: false,
        cell: (c) => (
          <span className="flex items-center gap-2">
            <span className="num" aria-label={t('masked')}>
              {c.getValue()}
            </span>
            {c.row.original.aboveEntitlement === true && <Badge tone="warning">{t('above')}</Badge>}
            {c.row.original.aboveEntitlement === false && <Badge>{t('within')}</Badge>}
          </span>
        ),
        meta: { label: t('cols.amount'), exportValue: () => '••••••' },
      }),
      helper.accessor((r) => `${r.fromDate} ${r.toDate}`, {
        id: 'period',
        header: t('cols.period'),
        cell: (c) => (
          <span className="num">
            {formatDate(c.row.original.fromDate)} – {formatDate(c.row.original.toDate)}
          </span>
        ),
        meta: { label: t('cols.period') },
      }),
      helper.accessor('status', {
        header: t('cols.status'),
        filterFn: 'inSet',
        cell: (c) => (
          <Badge tone={STATUS_TONE[c.getValue()]}>{t(`status.${c.getValue()}` as never)}</Badge>
        ),
        meta: {
          label: t('cols.status'),
          filter: {
            options: ['pending', 'active', 'rejected', 'withdrawn'].map((s) => ({
              value: s,
              label: t(`status.${s}` as never),
            })),
          },
        },
      }),
    ],
    [t],
  );

  if (list.isError && list.error.data?.code === 'FORBIDDEN') return <NoAccess />;
  const rows = list.data ?? [];
  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: can('compensation.exception.manage') ? (
            <Button variant="primary" leading={<Plus />} onClick={() => setRequesting(true)}>
              {t('request')}
            </Button>
          ) : undefined,
        }}
        above={
          // No wrapper around the nav: a box here changes its spacing while there is no error.
          <>
            <CompensationSectionNav />
            {/* A refresh that failed leaves the list on screen with the error above it. */}
            {list.isError && !list.isLoadingError && (
              <div className="mb-4">
                <LoadError query={list} />
              </div>
            )}
          </>
        }
        table={
          list.isLoadingError ? (
            <LoadError query={list} />
          ) : !list.isLoading && rows.length === 0 && !list.isError ? (
            <FirstRun illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
          ) : (
            <DataTable
              label={t('title')}
              data={rows}
              columns={columns}
              getRowId={(r) => r.id}
              loading={list.isLoading}
              searchPlaceholder={t('search')}
              exportFileName="allowance-exceptions"
              selectable={false}
              onRowOpen={(r) => setOpen(r)}
              renderMobileRow={(r) => (
                <span className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{r.personName}</span>
                    <span className="block truncate text-callout text-text-2">
                      {t(`allowances.${r.allowanceKey}` as never)} · {formatDate(r.fromDate)}
                    </span>
                  </span>
                  <Badge tone={STATUS_TONE[r.status]}>{t(`status.${r.status}` as never)}</Badge>
                </span>
              )}
            />
          )
        }
      />
      <ExceptionSheet
        key={requesting ? 'on' : 'off'}
        open={requesting}
        onClose={() => setRequesting(false)}
      />
      <Sheet open={open !== null} onOpenChange={(o) => !o && setOpen(null)}>
        <SheetContent
          title={open ? t('detailTitle', { name: open.personName }) : ''}
          description={
            open
              ? `${t(`allowances.${open.allowanceKey}` as never)} · ${formatDate(open.fromDate)} – ${formatDate(open.toDate)}`
              : ''
          }
        >
          {open && (
            <div className="flex flex-col gap-4">
              <p className="text-body">{open.reason}</p>
              <p className="flex items-center gap-2">
                <span className="text-text-2">{t('cols.amount')}</span>
                <span className="num font-medium">{open.amount}</span>
                {can('sensitive.salary.reveal') && (
                  <Button size="sm" leading={<Eye />} onClick={() => setRevealing(open)}>
                    {t('reveal')}
                  </Button>
                )}
              </p>
              {open.approvalRequestId && (
                <ApprovalPanel
                  requestId={open.approvalRequestId}
                  onDecided={() => void utils.compensation.exceptions.invalidate()}
                />
              )}
            </div>
          )}
        </SheetContent>
      </Sheet>
      <RevealDialog
        open={revealing !== null}
        onOpenChange={(o) => !o && setRevealing(null)}
        label={t('amountLabel')}
        subject={revealing?.personName ?? ''}
        reveal={async (reason) => {
          const r = await reveal.mutateAsync({ id: revealing!.id, reason });
          return rupees(r.amountPaise);
        }}
        errorText={errorText}
      />
    </>
  );
}

'use client';

import {
  Badge,
  Chip,
  CollectionPage,
  DataTable,
  FirstRun,
  createDataTableColumns,
} from '@solarhr/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useDecidable } from './decision';
import { DecisionSheet } from './decision-sheet';
import { formatClock, formatDay, useClock, useErrorText, type RequestRow } from './hooks';
import { AttendanceSectionNav } from './section-nav';
import { LoadError } from '../load-error';

const helper = createDataTableColumns<RequestRow>();
const TONE = {
  pending: 'accent',
  approved: 'positive',
  rejected: 'negative',
  withdrawn: 'neutral',
  sent_back: 'warning',
} as const;

/** Corrections people asked for, in the caller's scope; the reporting manager decides here or in the approval inbox. */
export function RequestsPage() {
  const t = useTranslations('attendance.requests');
  const tk = useTranslations('attendance.regularise.kinds');
  const td = useTranslations('attendance.decision');
  const tr = useTranslations('attendance.regularise');
  const clock = useClock();
  const locale = useLocale();
  const errorText = useErrorText();
  const [pendingOnly, setPendingOnly] = useState(false);
  const list = trpc.attendance.regularisations.list.useQuery(
    pendingOnly ? { status: ['pending'] } : {},
    { retry: false },
  );
  const decidable = useDecidable('attendance.regularisation');
  const rows = useMemo(() => list.data ?? [], [list.data]);
  const [selected, setSelected] = useState<RequestRow | null>(null);

  const columns = useMemo(
    () => [
      helper.accessor('personName', { header: t('person'), meta: { label: t('person') } }),
      helper.accessor('workDate', {
        header: t('date'),
        cell: (c) => <span className="num">{formatDay(c.getValue(), locale)}</span>,
        meta: { label: t('date'), exportValue: (r) => (r as RequestRow).workDate },
      }),
      helper.accessor('kind', {
        header: t('kind'),
        cell: (c) => tk(c.getValue() as 'wfh'),
        meta: { label: t('kind'), exportValue: (r) => tk((r as RequestRow).kind as 'wfh') },
      }),
      helper.accessor('reason', {
        header: t('reason'),
        enableSorting: false,
        cell: (c) => <span className="line-clamp-2 max-w-96">{c.getValue()}</span>,
        meta: { label: t('reason') },
      }),
      helper.accessor('status', {
        header: t('status'),
        cell: (c) => (
          <Badge tone={TONE[c.getValue() as keyof typeof TONE]}>
            {t(`states.${c.getValue() as 'pending'}`)}
          </Badge>
        ),
        meta: {
          label: t('status'),
          exportValue: (r) => t(`states.${(r as RequestRow).status as 'pending'}`),
        },
      }),
      helper.display({
        id: 'actions',
        header: t('actions'),
        enableSorting: false,
        cell: (c) => {
          const r = c.row.original;
          return r.status === 'pending' &&
            r.approvalRequestId &&
            decidable.has(r.approvalRequestId) ? (
            <Badge tone="warning" icon={false}>
              {td('needsYou')}
            </Badge>
          ) : null;
        },
        meta: { label: t('actions') },
      }),
    ],
    [t, tk, td, locale, decidable],
  );

  return (
    <>
      <CollectionPage
        header={{ title: t('title'), subtitle: t('subtitle') }}
        above={
          <>
            <AttendanceSectionNav />
            {list.isError && <LoadError query={list} title={errorText(list.error)} />}
            <div className="mb-4 flex gap-2">
              <Chip selected={pendingOnly} onSelectedChange={setPendingOnly}>
                {t('pendingOnly')}
              </Chip>
            </div>
          </>
        }
        table={
          list.isLoadingError ? null : !list.isLoading && rows.length === 0 ? (
            <FirstRun illustration="inbox" title={t('emptyTitle')} description={t('emptyText')} />
          ) : (
            <DataTable
              label={t('title')}
              data={rows}
              columns={columns}
              getRowId={(r) => r.id}
              loading={list.isLoading}
              selectable={false}
              searchPlaceholder={t('search')}
              onRowOpen={setSelected}
              renderMobileRow={(r) => (
                <span className="flex flex-col gap-2">
                  <span className="flex items-center gap-3">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-medium">{r.personName}</span>
                      <span className="block truncate text-callout text-text-2">
                        {formatDay(r.workDate, locale)} · {tk(r.kind as 'wfh')}
                      </span>
                    </span>
                    <Badge tone={TONE[r.status as keyof typeof TONE]}>
                      {t(`states.${r.status as 'pending'}`)}
                    </Badge>
                  </span>
                  {r.status === 'pending' &&
                    r.approvalRequestId &&
                    decidable.has(r.approvalRequestId) && (
                      <span>
                        <Badge tone="warning" icon={false}>
                          {td('needsYou')}
                        </Badge>
                      </span>
                    )}
                </span>
              )}
            />
          )
        }
      />
      {selected && (
        <DecisionSheet
          title={selected.personName}
          description={formatDay(selected.workDate, locale)}
          items={[
            { label: t('kind'), value: tk(selected.kind as 'wfh') },
            { label: t('reason'), value: selected.reason },
            { label: t('status'), value: t(`states.${selected.status as 'pending'}`) },
            ...(selected.requestedIn
              ? [
                  {
                    label: tr('inTime'),
                    value: formatClock(selected.requestedIn as unknown as string, clock.timeZone),
                  },
                ]
              : []),
            ...(selected.requestedOut
              ? [
                  {
                    label: tr('outTime'),
                    value: formatClock(selected.requestedOut as unknown as string, clock.timeZone),
                  },
                ]
              : []),
          ]}
          requestId={selected.approvalRequestId}
          canDecide={
            selected.status === 'pending' &&
            selected.approvalRequestId !== null &&
            decidable.has(selected.approvalRequestId)
          }
          onClose={() => setSelected(null)}
          onDone={() => void list.refetch()}
        />
      )}
    </>
  );
}

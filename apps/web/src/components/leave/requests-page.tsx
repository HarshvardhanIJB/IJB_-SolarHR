'use client';

import {
  Badge,
  Button,
  Chip,
  CollectionPage,
  DataTable,
  FirstRun,
  createDataTableColumns,
} from '@solarhr/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useDecidable, useDecidableRequests } from './decision';
import {
  STATUS_TONE,
  formatDay,
  toDays,
  useAccess,
  useErrorText,
  useMyPersonId,
  type RequestRow,
} from './hooks';
import { OverrideSheet } from './override-sheet';
import { RequestSheet } from './request-sheet';
import { useOrgToday } from '../org-today';
import { LeaveSectionNav } from './section-nav';
import { LoadError } from '../load-error';

const helper = createDataTableColumns<RequestRow>();

/** Leave requests of the people the caller may see: managers decide here or in the approval inbox. */
export function RequestsPage() {
  const t = useTranslations('leave.requests');
  const tr = useTranslations('leave.request');
  const td = useTranslations('leave.decision');
  const locale = useLocale();
  const errorText = useErrorText();
  const [pendingOnly, setPendingOnly] = useState(false);
  const list = trpc.leave.requests.list.useQuery(pendingOnly ? { status: ['pending'] } : {}, {
    retry: false,
  });
  const decidable = useDecidableRequests();
  const access = useAccess();
  const today = useOrgToday();
  const [overriding, setOverriding] = useState(false);
  const decidableEarly = useDecidable('leave.cancellation');
  const myPerson = useMyPersonId();
  const rows = useMemo(() => list.data ?? [], [list.data]);
  const [selected, setSelected] = useState<RequestRow | null>(null);

  const owes = (r: RequestRow) =>
    r.fitnessDue ? (
      <Badge tone={r.fitnessDue.overdue ? 'negative' : 'warning'} icon={false}>
        {t('fitnessOwed')}
      </Badge>
    ) : r.medicalDue ? (
      <Badge tone="warning" icon={false}>
        {t('medicalOwed')}
      </Badge>
    ) : null;
  const needsYou = (r: RequestRow) =>
    (r.status === 'pending' &&
      r.approvalRequestId !== null &&
      decidable.has(r.approvalRequestId)) ||
    (r.pendingCancellation?.approvalRequestId != null &&
      decidableEarly.has(r.pendingCancellation.approvalRequestId));
  const when = (r: RequestRow) => {
    const last = r.effectiveTo ?? r.toDate;
    return r.fromDate === last
      ? formatDay(r.fromDate, locale, 'full')
      : `${formatDay(r.fromDate, locale)} – ${formatDay(last, locale, 'full')}`;
  };

  const columns = useMemo(
    () => [
      helper.accessor('personName', { header: t('person'), meta: { label: t('person') } }),
      helper.accessor('typeName', { header: t('type'), meta: { label: t('type') } }),
      helper.accessor('fromDate', {
        header: t('dates'),
        cell: (c) => <span className="num">{when(c.row.original)}</span>,
        meta: {
          label: t('dates'),
          exportValue: (r) => `${(r as RequestRow).fromDate} ${(r as RequestRow).toDate}`,
        },
      }),
      helper.accessor('milliDays', {
        header: t('days'),
        cell: (c) => <span className="num">{toDays(c.getValue())}</span>,
        meta: {
          label: t('days'),
          align: 'right',
          exportValue: (r) => String(toDays((r as RequestRow).milliDays)),
        },
      }),
      helper.accessor('status', {
        header: t('status'),
        cell: (c) => (
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={STATUS_TONE[c.getValue() as keyof typeof STATUS_TONE]}>
              {tr(`states.${c.getValue() as 'pending'}`)}
            </Badge>
            {owes(c.row.original)}
          </span>
        ),
        meta: {
          label: t('status'),
          exportValue: (r) => tr(`states.${(r as RequestRow).status as 'pending'}`),
        },
      }),
      helper.display({
        id: 'actions',
        header: t('actions'),
        enableSorting: false,
        cell: (c) =>
          needsYou(c.row.original) ? (
            <Badge tone="warning" icon={false}>
              {td('needsYou')}
            </Badge>
          ) : null,
        meta: { label: t('actions') },
      }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, tr, td, locale, decidable, decidableEarly],
  );

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: access.override ? (
            <Button onClick={() => setOverriding(true)} data-testid="new-override">
              {t('override')}
            </Button>
          ) : undefined,
        }}
        above={
          <>
            <LeaveSectionNav />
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
                <span className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{r.personName}</span>
                    <span className="block truncate text-callout text-text-2">
                      {r.typeName} · {when(r)}
                    </span>
                  </span>
                  {owes(r) ?? (
                    <Badge tone={STATUS_TONE[r.status as keyof typeof STATUS_TONE]}>
                      {tr(`states.${r.status as 'pending'}`)}
                    </Badge>
                  )}
                </span>
              )}
            />
          )
        }
      />
      {overriding && <OverrideSheet today={today} onClose={() => setOverriding(false)} />}
      {selected && (
        <RequestSheet
          request={selected}
          own={selected.personId === myPerson}
          onClose={() => setSelected(null)}
        />
      )}
    </>
  );
}

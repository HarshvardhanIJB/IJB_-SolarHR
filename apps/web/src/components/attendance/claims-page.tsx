'use client';

import {
  Badge,
  Button,
  Chip,
  CollectionPage,
  DataTable,
  FirstRun,
  addDays,
  createDataTableColumns,
  toast,
} from '@solarhr/ui';
import { Download } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useDecidable } from './decision';
import { DecisionSheet } from './decision-sheet';
import {
  formatDay,
  formatMinutes,
  useAccess,
  useClock,
  useErrorText,
  type ClaimRow,
} from './hooks';
import { AttendanceSectionNav } from './section-nav';
import { LoadError } from '../load-error';

const helper = createDataTableColumns<ClaimRow>();
const TONE = {
  pending: 'accent',
  approved: 'positive',
  rejected: 'negative',
  withdrawn: 'neutral',
  sent_back: 'warning',
} as const;

function csv(rows: string[][]): string {
  return rows
    .map((row) => row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(','))
    .join('\n');
}

/** Work on a holiday or weekly off: claims for a compensatory day off or extra pay, decided through approval. */
export function ClaimsPage() {
  const t = useTranslations('attendance.claims');
  const td = useTranslations('attendance.day');
  const locale = useLocale();
  const clock = useClock();
  const access = useAccess();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [pendingOnly, setPendingOnly] = useState(false);
  const today = clock.today;
  const range = today ? { from: addDays(today, -120), to: today } : null;
  const list = trpc.attendance.claims.list.useQuery(
    {
      from: range?.from ?? '2000-01-01',
      to: range?.to ?? '2000-01-02',
      ...(pendingOnly ? { status: ['pending' as const] } : {}),
    },
    { enabled: range !== null, retry: false },
  );
  const decidable = useDecidable('attendance.holiday_work');
  const rows = useMemo(() => list.data ?? [], [list.data]);
  const [selected, setSelected] = useState<ClaimRow | null>(null);
  const tdc = useTranslations('attendance.decision');

  const download = async () => {
    if (!range) return;
    const data = await utils.attendance.claims.export.fetch(range);
    const lines: string[][] = [
      [
        t('csv.kind'),
        t('csv.claim'),
        t('csv.person'),
        t('csv.date'),
        t('csv.day'),
        t('csv.minutes'),
      ],
      ...data.compOffCredits.map((c) => [
        t('csv.compOff'),
        c.claimId,
        c.personId,
        c.workDate,
        c.dayKind,
        '',
      ]),
      ...data.extraPayItems.map((c) => [
        t('csv.extraPay'),
        c.claimId,
        c.personId,
        c.workDate,
        c.dayKind,
        String(c.workedMinutes),
      ]),
    ];
    const url = URL.createObjectURL(new Blob([csv(lines)], { type: 'text/csv' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `holiday-work-${range.from}-${range.to}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    toast({ tone: 'positive', title: t('exported', { count: lines.length - 1 }) });
  };

  const columns = useMemo(
    () => [
      helper.accessor('personName', { header: t('person'), meta: { label: t('person') } }),
      helper.accessor('workDate', {
        header: t('date'),
        cell: (c) => <span className="num">{formatDay(c.getValue(), locale)}</span>,
        meta: { label: t('date'), exportValue: (r) => (r as ClaimRow).workDate },
      }),
      helper.accessor('dayKind', {
        header: t('day'),
        cell: (c) => td(`dayType.${c.getValue() as 'holiday'}`),
        meta: {
          label: t('day'),
          exportValue: (r) => td(`dayType.${(r as ClaimRow).dayKind as 'holiday'}`),
        },
      }),
      helper.accessor('workedMinutes', {
        header: t('worked'),
        cell: (c) => <span className="num">{formatMinutes(c.getValue())}</span>,
        meta: {
          label: t('worked'),
          align: 'right',
          exportValue: (r) => String((r as ClaimRow).workedMinutes),
        },
      }),
      helper.accessor('outcome', {
        header: t('outcome'),
        cell: (c) => td(`outcome.${c.getValue() as 'comp_off'}`),
        meta: {
          label: t('outcome'),
          exportValue: (r) => td(`outcome.${(r as ClaimRow).outcome as 'comp_off'}`),
        },
      }),
      helper.accessor('status', {
        header: t('status'),
        cell: (c) => (
          <Badge tone={TONE[c.getValue() as keyof typeof TONE]}>
            {td(`requestStatus.${c.getValue() as 'pending'}`)}
          </Badge>
        ),
        meta: {
          label: t('status'),
          exportValue: (r) => td(`requestStatus.${(r as ClaimRow).status as 'pending'}`),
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
              {tdc('needsYou')}
            </Badge>
          ) : null;
        },
        meta: { label: t('actions') },
      }),
    ],
    [t, td, tdc, locale, decidable],
  );

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: access.claimsExport ? (
            <Button
              leading={<Download />}
              onClick={() => void download()}
              data-testid="export-claims"
            >
              {t('export')}
            </Button>
          ) : undefined,
        }}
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
            <FirstRun
              illustration="calendar"
              title={t('emptyTitle')}
              description={t('emptyText')}
            />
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
                        {formatDay(r.workDate, locale)} · {td(`outcome.${r.outcome as 'comp_off'}`)}
                      </span>
                    </span>
                    <Badge tone={TONE[r.status as keyof typeof TONE]}>
                      {td(`requestStatus.${r.status as 'pending'}`)}
                    </Badge>
                  </span>
                  {r.status === 'pending' &&
                    r.approvalRequestId &&
                    decidable.has(r.approvalRequestId) && (
                      <span>
                        <Badge tone="warning" icon={false}>
                          {tdc('needsYou')}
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
            { label: t('day'), value: td(`dayType.${selected.dayKind as 'holiday'}`) },
            { label: t('worked'), value: formatMinutes(selected.workedMinutes) },
            { label: t('outcome'), value: td(`outcome.${selected.outcome as 'comp_off'}`) },
            { label: t('status'), value: td(`requestStatus.${selected.status as 'pending'}`) },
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

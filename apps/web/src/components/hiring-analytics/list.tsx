'use client';

import { Card, CardHeader, createDataTableColumns, DataTable, EmptyState } from '@solarhr/ui';
import { listOf, type ApplicationInfo, type ReportList } from '@solarhr/module-recruitment/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { useFormats, type HiringReport } from './hooks';

/** The rows behind the chosen figure: the same ids the figure counted. */
export function FigureList({ report, pick }: { report: HiringReport; pick: string }) {
  const t = useTranslations('analytics');
  const list = useMemo(() => listOf(report, pick), [report, pick]);
  return (
    <Card data-testid="figure-list">
      <CardHeader title={t('behind')} />
      {!list || list.rows.length === 0 ? (
        <EmptyState illustration="inbox" title={t('noRows')} description={t('noRowsBody')} />
      ) : list.type === 'requisitions' ? (
        <Requisitions report={report} rows={list.rows} pick={pick} />
      ) : list.type === 'applications' ? (
        <Applications report={report} rows={list.rows} />
      ) : (
        <Costs report={report} rows={list.rows} />
      )}
    </Card>
  );
}

type Rows<T extends ReportList['type']> = Extract<ReportList, { type: T }>['rows'];

const requisitionPath = (id: string) => `/staff/hiring/requisitions/${id}`;

function Requisitions({
  report,
  rows,
  pick,
}: {
  report: HiringReport;
  rows: Rows<'requisitions'>;
  pick: string;
}) {
  const t = useTranslations('analytics');
  const f = useFormats();
  const router = useRouter();
  const data = rows.map((r) => ({ ...r, ...report.requisitions[r.requisitionId]! }));
  const helper = createDataTableColumns<(typeof data)[number]>();
  const ended = pick.startsWith('timeToJoin') ? t('cols.joined') : t('cols.accepted');
  return (
    <DataTable
      label={t('behind')}
      data={data}
      getRowId={(r) => r.requisitionId}
      selectable={false}
      onRowOpen={(r) => router.push(requisitionPath(r.requisitionId))}
      columns={[
        helper.accessor('number', {
          header: t('cols.requisition'),
          cell: (c) => (
            <span className="flex flex-col">
              <span className="num font-medium">{c.getValue()}</span>
              <span className="text-caption text-text-2">{c.row.original.title}</span>
            </span>
          ),
          meta: { label: t('cols.requisition'), primary: true },
        }),
        helper.accessor('days', {
          header: t('cols.days'),
          cell: (c) => <span className="num">{f.days(c.getValue())}</span>,
          meta: { label: t('cols.days') },
        }),
        helper.accessor('endedOn', {
          header: ended,
          cell: (c) => <span className="num">{f.date(c.getValue())}</span>,
          meta: { label: ended },
        }),
        helper.accessor('approvedOn', {
          header: t('cols.approved'),
          cell: (c) => <span className="num">{f.date(c.getValue())}</span>,
          meta: { label: t('cols.approved') },
        }),
        helper.accessor('heldDays', {
          header: t('cols.held'),
          cell: (c) => <span className="num">{c.getValue()}</span>,
          meta: { label: t('cols.held') },
        }),
      ]}
    />
  );
}

function Applications({ report, rows }: { report: HiringReport; rows: Rows<'applications'> }) {
  const t = useTranslations('analytics');
  const f = useFormats();
  const router = useRouter();
  const data = rows.map((r) => {
    const a = report.applications[r.applicationId]!;
    return { ...a, ...r, requisition: report.requisitions[a.requisitionId]!.number };
  });
  const helper = createDataTableColumns<(typeof data)[number]>();
  return (
    <DataTable
      label={t('behind')}
      data={data}
      getRowId={(r) => r.applicationId}
      selectable={false}
      onRowOpen={(r) => {
        if (r.candidateId) router.push(`/staff/hiring/candidates/${r.candidateId}`);
      }}
      columns={[
        helper.accessor((r) => r.name ?? r.number, {
          id: 'candidate',
          header: t('cols.candidate'),
          cell: (c) => (
            <span className="flex flex-col">
              <span className="font-medium">{c.getValue()}</span>
              <span className="num text-caption text-text-2">{c.row.original.requisition}</span>
            </span>
          ),
          meta: { label: t('cols.candidate'), primary: true },
        }),
        helper.accessor('stage', {
          header: t('cols.stage'),
          cell: (c) => t(`stages.${c.getValue()}` as never),
          meta: { label: t('cols.stage') },
        }),
        helper.accessor('source', {
          header: t('cols.source'),
          meta: { label: t('cols.source') },
        }),
        helper.accessor('receivedOn', {
          header: t('cols.received'),
          cell: (c) => <span className="num">{f.date(c.getValue())}</span>,
          meta: { label: t('cols.received') },
        }),
        helper.accessor('offer', {
          header: t('cols.offer'),
          cell: (c) => {
            // The table helper gives cell values no type.
            const offer = c.getValue() as ApplicationInfo['offer'];
            return offer ? t(`outcomes.${offer}`) : null;
          },
          meta: { label: t('cols.offer') },
        }),
        helper.accessor('joinedOn', {
          header: t('cols.joined'),
          cell: (c) => <span className="num">{f.date(c.getValue())}</span>,
          meta: { label: t('cols.joined') },
        }),
        ...(rows.some((r) => r.days !== null)
          ? [
              helper.accessor('days', {
                header: t('cols.daysInStage'),
                cell: (c) => <span className="num">{f.days(c.getValue())}</span>,
                meta: { label: t('cols.daysInStage') },
              }),
            ]
          : []),
      ]}
    />
  );
}

function Costs({ report, rows }: { report: HiringReport; rows: Rows<'costs'> }) {
  const t = useTranslations('analytics');
  const f = useFormats();
  const router = useRouter();
  const data = rows.map((r) => ({ ...r, ...report.requisitions[r.requisitionId]! }));
  const helper = createDataTableColumns<(typeof data)[number]>();
  return (
    <DataTable
      label={t('behind')}
      data={data}
      getRowId={(r) => r.requisitionId}
      selectable={false}
      onRowOpen={(r) => router.push(requisitionPath(r.requisitionId))}
      columns={[
        helper.accessor('number', {
          header: t('cols.requisition'),
          cell: (c) => (
            <span className="flex flex-col">
              <span className="num font-medium">{c.getValue()}</span>
              <span className="text-caption text-text-2">{c.row.original.title}</span>
            </span>
          ),
          meta: { label: t('cols.requisition'), primary: true },
        }),
        helper.accessor('costPaise', {
          header: t('cols.cost'),
          cell: (c) => <span className="num">{f.money(c.getValue())}</span>,
          meta: { label: t('cols.cost') },
        }),
        helper.accessor('filledOn', {
          header: t('cols.filled'),
          cell: (c) => <span className="num">{f.date(c.getValue())}</span>,
          meta: { label: t('cols.filled') },
        }),
      ]}
    />
  );
}

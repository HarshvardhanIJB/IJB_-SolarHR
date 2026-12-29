'use client';

import { Banner, DataTable, createDataTableColumns, type DataTableColumn } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useMemo } from 'react';
import { LOAN_STATUSES } from '@solarhr/module-loans/client';
import { monthText, useMoney } from './hooks';
import type { LoanRow } from './hooks';
import { LoanStatusBadge } from './status';

const col = createDataTableColumns<LoanRow>();
const pad = (paise: string) => paise.padStart(15, '0');

/** A list of loans with status and what is still owed. Opens a loan at `hrefOf(id)`. */
export function LoansTable({
  loans,
  hrefOf,
  showPerson,
  label,
  empty,
}: {
  loans: LoanRow[];
  hrefOf: (id: string) => string;
  showPerson: boolean;
  label: string;
  empty: React.ReactNode;
}) {
  const t = useTranslations('loans.list');
  const status = useTranslations('loans.status');
  const kind = useTranslations('loans.kind');
  const money = useMoney();
  const router = useRouter();
  const columns = useMemo(
    () =>
      [
        col.accessor((r) => `${r.serial} ${r.personName}`, {
          id: 'loan',
          header: t('loan'),
          meta: { label: t('loan'), primary: true },
          cell: (info) => {
            const r = info.row.original;
            return (
              <span className="flex flex-col" data-testid="loan-row" data-id={r.id}>
                <span className="text-callout">{r.serial}</span>
                <span className="text-caption text-text-2">{kind(r.kind as never)}</span>
              </span>
            );
          },
        }),
        ...(showPerson
          ? [
              col.accessor('personName', {
                id: 'person',
                header: t('person'),
                meta: { label: t('person') },
                cell: (info) => (
                  <span className="flex flex-col">
                    <span>{info.row.original.personName}</span>
                    {info.row.original.employeeCode && (
                      <span className="text-caption text-text-2">
                        {info.row.original.employeeCode}
                      </span>
                    )}
                  </span>
                ),
              }),
            ]
          : []),
        col.accessor('status', {
          id: 'status',
          header: t('status'),
          meta: {
            label: t('status'),
            filter: {
              options: LOAN_STATUSES.map((value) => ({ value, label: status(value as never) })),
            },
            exportValue: (row) => String((row as LoanRow).status),
          },
          cell: (info) => <LoanStatusBadge status={info.getValue()} />,
          filterFn: 'arrIncludesSome',
        }),
        col.accessor((r) => pad(r.principalPaise), {
          id: 'principal',
          header: t('principal'),
          meta: { label: t('principal'), align: 'right' },
          cell: (info) => <span className="num">{money(info.row.original.principalPaise)}</span>,
        }),
        col.accessor((r) => pad(r.outstandingPaise), {
          id: 'outstanding',
          header: t('outstanding'),
          meta: { label: t('outstanding'), align: 'right' },
          cell: (info) => (
            <span className="num" data-testid="outstanding">
              {money(info.row.original.outstandingPaise)}
            </span>
          ),
        }),
        col.accessor('instalmentCount', {
          id: 'instalments',
          header: t('instalments'),
          meta: { label: t('instalments'), align: 'right' },
          cell: (info) => <span className="num">{info.getValue()}</span>,
        }),
        col.accessor('startMonth', {
          id: 'start',
          header: t('start'),
          meta: { label: t('start') },
          cell: (info) => <span>{monthText(info.getValue())}</span>,
        }),
      ] as DataTableColumn<LoanRow>[],
    [t, status, kind, money, showPerson],
  );
  return (
    <div className="flex flex-col gap-3">
      {loans.some((l) => BigInt(l.carriedPaise) > 0n) && (
        <Banner tone="warning" title={t('carriedTitle')}>
          {t('carriedText')}
        </Banner>
      )}
      <DataTable<LoanRow>
        data={loans}
        columns={columns}
        getRowId={(r) => r.id}
        label={label}
        selectable={false}
        rowHref={(r) => hrefOf(r.id)}
        onRowOpen={(r) => router.push(hrefOf(r.id))}
        empty={empty}
        renderMobileRow={(r) => (
          <div className="flex flex-col gap-1.5 py-1" data-testid="loan-row" data-id={r.id}>
            <div className="flex items-start justify-between gap-3">
              <span className="min-w-0 text-callout">{showPerson ? r.personName : r.serial}</span>
              <span className="num shrink-0 text-callout">{money(r.principalPaise)}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <LoanStatusBadge status={r.status} />
              <span className="text-caption text-text-2">
                {showPerson ? `${r.serial} · ` : ''}
                {t('owedShort', { amount: money(r.outstandingPaise) })}
              </span>
            </div>
          </div>
        )}
      />
    </div>
  );
}

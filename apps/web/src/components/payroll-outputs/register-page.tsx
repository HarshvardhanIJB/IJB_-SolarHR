'use client';

import {
  Badge,
  Button,
  Card,
  DataTable,
  Page,
  PageHeader,
  Skeleton,
  createDataTableColumns,
  toast,
} from '@solarhr/ui';
import { Download, FileSpreadsheet, Printer } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { trpc } from '../../trpc/client';
import { useRunTitle } from '../payroll-run/hooks';
import { LoadError } from '../load-error';
import { CopyDialog } from '../pay-documents/full-copy';
import { saveLink, useDayLabel, useErrorText, useMoney, type RegisterView } from './hooks';
import { RunOutputsNav, WhenOutputsReady } from './run-outputs-nav';

type Row = RegisterView['rows'][number];
const helper = createDataTableColumns<Row>();

/** Paise as text sort as numbers, never as text and never through a float. */
const byPaise = (a: string, b: string) =>
  BigInt(a) === BigInt(b) ? 0 : BigInt(a) < BigInt(b) ? -1 : 1;

const STATE_TONE = { paid: 'positive', held: 'warning', released: 'accent' } as const;

/** The salary register of a locked run: a row per person, a column per pay line, totals per column and per department. */
export function RegisterPage({ runId }: { runId: string }) {
  const t = useTranslations('payrollOutputs.register');
  const title = useRunTitle();
  const run = trpc.payrollRun.runs.get.useQuery({ runId }, { retry: false });
  return (
    <Page width="full">
      <PageHeader
        back={{ href: `/staff/payroll/runs/${runId}`, label: t('back') }}
        title={t('title')}
        subtitle={run.data ? title(run.data) : undefined}
      />
      <RunOutputsNav runId={runId} />
      <WhenOutputsReady runId={runId}>
        <Register runId={runId} />
      </WhenOutputsReady>
    </Page>
  );
}

function Register({ runId }: { runId: string }) {
  const t = useTranslations('payrollOutputs.register');
  const errorText = useErrorText();
  const money = useMoney();
  const day = useDayLabel();
  const reg = trpc.payrollOutputs.register.get.useQuery({ runId }, { retry: false });
  const exporter = trpc.payrollOutputs.register.export.useMutation({
    onSuccess: (link) => saveLink(link.url, link.fileName),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const reprint = trpc.payrollOutputs.register.reprint.useMutation({
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const data = reg.data;
  const columns = useMemo(() => {
    if (!data) return [];
    const amount = (id: string, header: string, get: (r: Row) => string) =>
      helper.accessor((r) => get(r), {
        id,
        header,
        cell: (c) => <span className="num">{money(c.getValue())}</span>,
        sortFn: (a: { original: Row }, b: { original: Row }) =>
          byPaise(get(a.original), get(b.original)),
        meta: {
          label: header,
          align: 'right' as const,
          exportValue: (r: unknown) => get(r as Row),
        },
      });
    return [
      helper.accessor('name', { header: t('person'), meta: { label: t('person'), primary: true } }),
      helper.accessor((r) => r.code ?? '', {
        id: 'code',
        header: t('code'),
        meta: { label: t('code') },
      }),
      helper.accessor((r) => r.department ?? '', {
        id: 'department',
        header: t('department'),
        filterFn: 'inSet',
        meta: {
          label: t('department'),
          filter: {
            options: [...new Set(data.rows.map((r) => r.department ?? ''))]
              .filter(Boolean)
              .map((d) => ({ value: d, label: d })),
          },
        },
      }),
      helper.accessor('state', {
        header: t('state'),
        filterFn: 'inSet',
        cell: (c) => (
          <Badge tone={STATE_TONE[c.getValue() as keyof typeof STATE_TONE]}>
            {t(`states.${c.getValue() as 'paid'}`)}
          </Badge>
        ),
        meta: {
          label: t('state'),
          filter: {
            options: (['paid', 'held', 'released'] as const).map((s) => ({
              value: s,
              label: t(`states.${s}`),
            })),
          },
          exportValue: (r: unknown) => t(`states.${(r as Row).state}`),
        },
      }),
      helper.accessor((r) => `${r.payableDays ?? ''}/${r.employedDays ?? ''}`, {
        id: 'days',
        header: t('days'),
        cell: (c) => <span className="num">{c.getValue()}</span>,
        meta: { label: t('days'), align: 'right' as const },
      }),
      ...data.columns.map((col) =>
        amount(`col:${col.key}`, col.label, (r) => r.amounts[col.key] ?? '0'),
      ),
      amount('gross', t('gross'), (r) => r.gross),
      amount('deductions', t('deductions'), (r) => r.deductions),
      amount('net', t('net'), (r) => r.net),
      amount('payNet', t('payNet'), (r) => r.payNet),
      helper.accessor((r) => r.reference ?? '', {
        id: 'reference',
        header: t('reference'),
        meta: { label: t('reference') },
      }),
      helper.accessor((r) => r.payment ?? '', {
        id: 'payment',
        header: t('payment'),
        cell: (c) => (c.getValue() ? t(`payments.${c.getValue() as 'paid'}`) : ''),
        meta: { label: t('payment') },
      }),
    ];
  }, [data, money, t]);
  if (reg.isLoading) return <Skeleton className="h-96" rounded="card" />;
  if (reg.isLoadingError) return <LoadError query={reg} title={errorText(reg.error)} />;
  if (!data) return null;
  const a = data.run.actors;
  return (
    <div className="flex flex-col gap-6">
      {/* A refresh that failed leaves the register on screen with the error above it. */}
      {reg.isError && <LoadError query={reg} title={errorText(reg.error)} />}
      <Card padding="md" data-testid="register-header">
        <dl className="grid gap-x-8 gap-y-3 text-callout sm:grid-cols-2 lg:grid-cols-4">
          {(
            [
              ['group', data.run.groupName],
              ['payDate', day(data.run.payDate)],
              ['preparedBy', a.preparedBy],
              ['verifiedBy', a.verifiedBy],
              ['approvedBy', a.approvedBy],
              ['lockedBy', a.lockedBy],
              ['lockedOn', data.run.lockedAt ? day(data.run.lockedAt.slice(0, 10)) : null],
            ] as const
          )
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <div key={k}>
                <dt className="text-caption text-text-2">{t(`header.${k}`)}</dt>
                <dd className="font-medium">{v}</dd>
              </div>
            ))}
        </dl>
      </Card>
      <div className="flex flex-wrap gap-2">
        <Button
          leading={<FileSpreadsheet />}
          loading={exporter.isPending && exporter.variables?.format === 'xlsx'}
          onClick={() => exporter.mutate({ runId, format: 'xlsx' })}
          data-testid="register-excel"
        >
          {t('excel')}
        </Button>
        <Button
          leading={<Download />}
          loading={exporter.isPending && exporter.variables?.format === 'pdf'}
          onClick={() => exporter.mutate({ runId, format: 'pdf' })}
          data-testid="register-pdf"
        >
          {t('pdf')}
        </Button>
        {data.reprintable && (
          <Button
            leading={<Printer />}
            loading={reprint.isPending}
            onClick={() => reprint.mutate({ runId })}
            data-testid="register-reprint"
          >
            {t('reprint')}
          </Button>
        )}
      </div>
      <CopyDialog copy={reprint.data} note={t('reprintNote')} onClose={() => reprint.reset()} />
      <div data-testid="register-table">
        <DataTable
          label={t('tableLabel')}
          data={data.rows}
          columns={columns}
          getRowId={(r) => r.personId}
          selectable={false}
          searchPlaceholder={t('search')}
          empty={t('empty')}
        />
      </div>
      <Card padding="md" data-testid="register-totals">
        <h2 className="text-headline">{t('totals')}</h2>
        <dl className="mt-3 grid gap-x-8 gap-y-3 text-callout sm:grid-cols-2 lg:grid-cols-4">
          {(
            [
              ['gross', data.totals.gross],
              ['deductions', data.totals.deductions],
              ['net', data.totals.net],
              ['payNet', data.totals.payNet],
              ['heldNet', data.totals.heldNet],
              ['employerContributions', data.totals.employerContributions],
              ['employerCost', data.totals.employerCost],
            ] as const
          ).map(([k, v]) => (
            <div key={k}>
              <dt className="text-caption text-text-2">{t(`total.${k}`)}</dt>
              <dd className="num text-headline" data-testid={`total-${k}`}>
                {money(v)}
              </dd>
            </div>
          ))}
        </dl>
        <h3 className="mt-6 text-callout font-semibold">{t('byDepartment')}</h3>
        <div className="mt-2 overflow-x-auto">
          <table
            className="w-full min-w-[32rem] border-collapse text-callout"
            data-testid="register-departments"
          >
            <thead>
              <tr className="text-left text-caption text-text-2">
                <th scope="col" className="py-2 pr-4">
                  {t('department')}
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  {t('headcount')}
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  {t('gross')}
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  {t('deductions')}
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  {t('net')}
                </th>
              </tr>
            </thead>
            <tbody>
              {data.byDepartment.map((d) => (
                <tr key={d.key} className="border-t border-border">
                  <td className="py-2 pr-4">{d.name || t('noDepartment')}</td>
                  <td className="num px-3 py-2 text-right">{d.headcount}</td>
                  <td className="num px-3 py-2 text-right">{money(d.gross)}</td>
                  <td className="num px-3 py-2 text-right">{money(d.deductions)}</td>
                  <td className="num px-3 py-2 text-right">{money(d.net)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

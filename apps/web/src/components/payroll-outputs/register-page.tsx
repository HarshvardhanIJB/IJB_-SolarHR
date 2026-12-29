'use client';

import {
  Badge,
  Button,
  DataTable,
  LoadingRegion,
  Page,
  PageHeader,
  Skeleton,
  SkeletonTable,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  cn,
  createDataTableColumns,
  toast,
} from '@solarhr/ui';
import { ChevronRight, Download, FileSpreadsheet, Printer } from 'lucide-react';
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

// Only held pay needs someone: paid and released are normal states.
const STATE_TONE = { paid: 'positive', held: 'warning', released: 'neutral' } as const;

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
        actions={<RegisterActions runId={runId} />}
        tabs={<RunOutputsNav runId={runId} inHeader />}
      />
      <WhenOutputsReady runId={runId} loading={<RegisterLoading />}>
        <Register runId={runId} />
      </WhenOutputsReady>
    </Page>
  );
}

/** Excel, PDF and a reprint: in the header once the register below has been read. */
function RegisterActions({ runId }: { runId: string }) {
  const t = useTranslations('payrollOutputs.register');
  const errorText = useErrorText();
  // Read by the register itself, once the run's outputs exist; this only follows what it got.
  const { data } = trpc.payrollOutputs.register.get.useQuery({ runId }, { enabled: false });
  const exporter = trpc.payrollOutputs.register.export.useMutation({
    onSuccess: (link) => saveLink(link.url, link.fileName),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const reprint = trpc.payrollOutputs.register.reprint.useMutation({
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  if (!data) return null;
  return (
    <>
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
      <CopyDialog copy={reprint.data} note={t('reprintNote')} onClose={() => reprint.reset()} />
    </>
  );
}

/** The register's own shape: the run's facts, the search row, the table. */
function RegisterLoading() {
  const t = useTranslations('app');
  return (
    <LoadingRegion label={t('loading')} className="flex flex-col gap-3">
      <Skeleton className="h-[18px] w-full max-w-[720px]" rounded="xs" />
      <div className="flex flex-col gap-4">
        <Skeleton className="h-(--sh-control-md) w-full sm:w-64" />
        <div className="rounded-card border border-border bg-surface">
          <SkeletonTable rows={12} />
        </div>
      </div>
    </LoadingRegion>
  );
}

function Register({ runId }: { runId: string }) {
  const t = useTranslations('payrollOutputs.register');
  const errorText = useErrorText();
  const money = useMoney();
  const day = useDayLabel();
  const reg = trpc.payrollOutputs.register.get.useQuery({ runId }, { retry: false });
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
        cell: (c) => <span className="code">{c.getValue()}</span>,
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
  if (reg.isLoading) return <RegisterLoading />;
  if (reg.isLoadingError) return <LoadError query={reg} title={errorText(reg.error)} />;
  if (!data) return null;
  const a = data.run.actors;
  const trail = (
    [
      ['preparedBy', a.preparedBy],
      ['verifiedBy', a.verifiedBy],
      ['approvedBy', a.approvedBy],
      ['lockedBy', a.lockedBy],
    ] as const
  ).filter(([, who]) => who);
  // What the server added up, by column: a column it has no total for stays blank.
  const totals: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(data.totals.byColumn).map(([key, v]) => [`col:${key}`, money(v)]),
    ),
    gross: money(data.totals.gross),
    deductions: money(data.totals.deductions),
    net: money(data.totals.net),
    payNet: money(data.totals.payNet),
  };
  return (
    <div className="flex flex-col gap-3">
      {/* A refresh that failed leaves the register on screen with the error above it. */}
      {reg.isError && <LoadError query={reg} title={errorText(reg.error)} />}
      <dl
        className="flex flex-wrap items-center gap-x-5 gap-y-1 text-callout"
        data-testid="register-header"
      >
        <Fact label={t('header.group')} value={data.run.groupName} />
        <Fact label={t('header.payDate')} value={day(data.run.payDate)} />
        {/* Who prepared, verified, approved and locked it, in that order. */}
        {trail.map(([k, who], i) => (
          <Fact key={k} label={t(`header.${k}`)} value={who} next={i < trail.length - 1} />
        ))}
        {data.run.lockedAt && (
          <Fact label={t('header.lockedOn')} value={day(data.run.lockedAt.slice(0, 10))} />
        )}
      </dl>
      <div data-testid="register-table">
        <DataTable
          label={t('tableLabel')}
          data={data.rows}
          columns={columns}
          getRowId={(r) => r.personId}
          selectable={false}
          searchPlaceholder={t('search')}
          empty={t('empty')}
          maxHeight="fill"
          totals={totals}
          totalsLabel={t('runTotal')}
          mobileValue={(r) => money(r.net)}
        />
      </div>
      <section className="mt-5" data-testid="register-totals">
        <h2 className="text-title-2">{t('totals')}</h2>
        <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-3">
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
              <dt className="text-callout text-text-2">{t(`total.${k}`)}</dt>
              <dd className="num text-headline" data-testid={`total-${k}`}>
                {money(v)}
              </dd>
            </div>
          ))}
        </dl>
        <h3 className="mt-6 text-headline">{t('byDepartment')}</h3>
        <Table
          label={t('byDepartment')}
          className="mt-2 max-w-3xl"
          pinFirstColumn
          data-testid="register-departments"
        >
          <TableHead>
            <TableRow>
              <TableHeaderCell>{t('department')}</TableHeaderCell>
              <TableHeaderCell align="right">{t('headcount')}</TableHeaderCell>
              <TableHeaderCell align="right">{t('gross')}</TableHeaderCell>
              <TableHeaderCell align="right">{t('deductions')}</TableHeaderCell>
              <TableHeaderCell align="right">{t('net')}</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {data.byDepartment.map((d) => (
              <TableRow key={d.key}>
                <TableCell header>{d.name || t('noDepartment')}</TableCell>
                <TableCell align="right">{d.headcount}</TableCell>
                <TableCell align="right">{money(d.gross)}</TableCell>
                <TableCell align="right">{money(d.deductions)}</TableCell>
                <TableCell align="right">{money(d.net)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>
    </div>
  );
}

/**
 * One fact of the run on the line under the header. `next`: another step follows it. The arrow belongs
 * to the step before it, so a wrapped line always starts with a label.
 */
function Fact({
  label,
  value,
  next = false,
}: {
  label: string;
  value: string | null;
  next?: boolean;
}) {
  return (
    <div className={cn('flex max-w-full items-center gap-x-1.5', next && '-mr-3')}>
      <dt className="whitespace-nowrap text-text-2">{label}</dt>
      <dd className="min-w-0 font-medium">{value}</dd>
      {next && <ChevronRight aria-hidden="true" className="size-[14px] shrink-0 text-text-2" />}
    </div>
  );
}

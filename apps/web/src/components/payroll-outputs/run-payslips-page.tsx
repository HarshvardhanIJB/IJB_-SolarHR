'use client';

import {
  Badge,
  Banner,
  Button,
  EmptyState,
  Page,
  PageHeader,
  SkeletonTable,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  toast,
  useIsPhone,
} from '@solarhr/ui';
import { FileText, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { useErrorText, useMonthLabel, useOutputsAccess, type RunSlip } from './hooks';
import { RunOutputsNav, WhenOutputsReady } from './run-outputs-nav';
import { useRunTitle } from '../payroll-run/hooks';
import { LoadError } from '../load-error';

/** The payslips of a run, by person: made, waiting or failed; open one; make one again when the layout changed. */
export function RunPayslipsPage({ runId }: { runId: string }) {
  const t = useTranslations('payrollOutputs.runSlips');
  const access = useOutputsAccess();
  const title = useRunTitle();
  const run = trpc.payrollRun.runs.get.useQuery({ runId }, { retry: false });
  return (
    <Page>
      <PageHeader
        back={{ href: `/staff/payroll/runs/${runId}`, label: t('back') }}
        title={t('title')}
        subtitle={run.data ? title(run.data) : undefined}
        tabs={<RunOutputsNav runId={runId} inHeader />}
      />
      <WhenOutputsReady runId={runId} loading={<SlipsLoading />}>
        <SlipList runId={runId} canOpen={access.results} canRegenerate={access.regenerate} />
      </WhenOutputsReady>
    </Page>
  );
}

function SlipsLoading() {
  return (
    <div className="rounded-card border border-border bg-surface">
      <SkeletonTable />
    </div>
  );
}

function SlipList({
  runId,
  canOpen,
  canRegenerate,
}: {
  runId: string;
  canOpen: boolean;
  canRegenerate: boolean;
}) {
  const t = useTranslations('payrollOutputs.runSlips');
  const errorText = useErrorText();
  const month = useMonthLabel();
  const phone = useIsPhone();
  const utils = trpc.useUtils();
  const list = trpc.payrollOutputs.slips.forRun.useQuery({ runId }, { retry: false });
  const again = trpc.payrollOutputs.slips.regenerate.useMutation({
    onSuccess: () => {
      toast({ title: t('queued'), tone: 'positive' });
      void utils.payrollOutputs.slips.forRun.invalidate({ runId });
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  if (list.isLoading) return <SlipsLoading />;
  if (list.isLoadingError) return <LoadError query={list} title={errorText(list.error)} />;
  const rows = list.data ?? [];
  // A refresh that failed leaves the payslips on screen with the error above them.
  const failed = list.isError ? <LoadError query={list} title={errorText(list.error)} /> : null;
  if (rows.length === 0)
    return (
      <div className="flex flex-col gap-4">
        {failed}
        <EmptyState illustration="documents" title={t('empty')} />
      </div>
    );
  /** What the slip is for, when it is not the month's own. */
  const kindOf = (r: RunSlip) =>
    r.heldPay ? (
      <span data-testid="held-pay-slip">{t('heldPay', { month: month(r.periodFrom, true) })}</span>
    ) : r.kind !== 'regular' ? (
      t(r.afterExit ? 'kind.paymentAdvice' : `kind.${r.kind as 'supplementary'}`)
    ) : null;
  const stateOf = (r: RunSlip) => (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Badge
        tone={r.status === 'ready' ? 'positive' : r.status === 'failed' ? 'negative' : 'neutral'}
      >
        {t(`status.${r.status as 'ready'}`)}
      </Badge>
      {!r.layoutCurrent && <Badge tone="warning">{t('oldLayout')}</Badge>}
    </span>
  );
  const actionsOf = (r: RunSlip) => (
    <span className="inline-flex items-center gap-2">
      {canRegenerate && !r.layoutCurrent && (
        <Button
          size="sm"
          leading={<RefreshCw />}
          loading={again.isPending && again.variables?.slipId === r.id}
          onClick={() => again.mutate({ slipId: r.id })}
        >
          {t('regenerate')}
        </Button>
      )}
      {canOpen && r.status === 'ready' && (
        <Button asChild size="sm" leading={<FileText />}>
          <Link href={`/staff/payroll/runs/${runId}/payslips/${r.id}`}>
            {t('open')}
            <span className="sr-only"> {r.personName}</span>
          </Link>
        </Button>
      )}
    </span>
  );
  return (
    <div className="flex flex-col gap-4">
      {failed}
      <Banner tone="info" title={t('heldNote')} />
      {phone ? (
        <ul
          className="divide-y divide-border rounded-card border border-border bg-surface"
          data-testid="run-payslips"
        >
          {rows.map((r) => (
            <li
              key={r.id}
              className="flex items-center justify-between gap-3 px-4 py-3"
              data-testid="run-payslip"
            >
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-body font-medium">{r.personName}</span>
                <span className="text-callout text-text-2">{kindOf(r)}</span>
                {stateOf(r)}
              </span>
              {actionsOf(r)}
            </li>
          ))}
        </ul>
      ) : (
        <Table
          label={t('title')}
          pinFirstColumn
          maxHeight="calc(100dvh - 72px)"
          data-testid="run-payslips"
        >
          <TableHead>
            <TableRow>
              <TableHeaderCell>{t('cols.person')}</TableHeaderCell>
              <TableHeaderCell>{t('cols.type')}</TableHeaderCell>
              <TableHeaderCell>{t('cols.state')}</TableHeaderCell>
              <TableHeaderCell>
                <span className="sr-only">{t('cols.actions')}</span>
              </TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id} data-testid="run-payslip">
                <TableCell header className="font-medium">
                  {r.personName}
                </TableCell>
                <TableCell className="text-text-2">{kindOf(r)}</TableCell>
                <TableCell>{stateOf(r)}</TableCell>
                <TableCell className="text-right">{actionsOf(r)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

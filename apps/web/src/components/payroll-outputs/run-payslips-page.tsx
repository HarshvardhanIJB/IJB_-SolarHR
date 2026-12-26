'use client';

import { Badge, Banner, Button, EmptyState, Page, PageHeader, Skeleton, toast } from '@solarhr/ui';
import { FileText, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { useErrorText, useMonthLabel, useOutputsAccess } from './hooks';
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
      />
      <RunOutputsNav runId={runId} />
      <WhenOutputsReady runId={runId}>
        <SlipList runId={runId} canOpen={access.results} canRegenerate={access.regenerate} />
      </WhenOutputsReady>
    </Page>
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
  const utils = trpc.useUtils();
  const list = trpc.payrollOutputs.slips.forRun.useQuery({ runId }, { retry: false });
  const again = trpc.payrollOutputs.slips.regenerate.useMutation({
    onSuccess: () => {
      toast({ title: t('queued'), tone: 'positive' });
      void utils.payrollOutputs.slips.forRun.invalidate({ runId });
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  if (list.isLoading) return <Skeleton className="h-64" rounded="card" />;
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
  return (
    <div className="flex flex-col gap-4">
      {failed}
      <Banner tone="info" title={t('heldNote')} />
      <ul
        className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface shadow-card"
        data-testid="run-payslips"
      >
        {rows.map((r) => (
          <li
            key={r.id}
            className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 [content-visibility:auto] [contain-intrinsic-size:auto_3.5rem]"
            data-testid="run-payslip"
          >
            <span className="min-w-0 flex-1 basis-48 text-headline">{r.personName}</span>
            {r.heldPay && (
              <Badge tone="accent" icon={false}>
                <span data-testid="held-pay-slip">
                  {t('heldPay', { month: month(r.periodFrom, true) })}
                </span>
              </Badge>
            )}
            {r.kind !== 'regular' && !r.heldPay && (
              <Badge tone="neutral" icon={false}>
                {t(r.afterExit ? 'kind.paymentAdvice' : `kind.${r.kind as 'supplementary'}`)}
              </Badge>
            )}
            <Badge
              tone={
                r.status === 'ready' ? 'positive' : r.status === 'failed' ? 'negative' : 'neutral'
              }
            >
              {t(`status.${r.status as 'ready'}`)}
            </Badge>
            {!r.layoutCurrent && <Badge tone="warning">{t('oldLayout')}</Badge>}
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
                <Link href={`/staff/payroll/runs/${runId}/payslips/${r.id}`}>{t('open')}</Link>
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

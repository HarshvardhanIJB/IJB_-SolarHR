'use client';

import { Badge, Banner, Button, Card, Page, PageHeader, Skeleton, toast } from '@solarhr/ui';
import { FileCode2, FileSpreadsheet, FileText } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { useRunTitle } from '../payroll-run/hooks';
import { LoadError } from '../load-error';
import { useErrorText, useMoney, useOutputsAccess } from './hooks';
import {
  JournalHistory,
  PaymentVouchers,
  SeparateSettlements,
  useVoucherSaved,
} from './journal-extras';
import { RunOutputsNav, WhenOutputsReady } from './run-outputs-nav';

/** The accounting journal of a locked run: balanced debits and credits by department and cost centre, to Excel or Tally. */
export function JournalPage({ runId }: { runId: string }) {
  const t = useTranslations('payrollOutputs.journal');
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
        <Journal runId={runId} />
      </WhenOutputsReady>
    </Page>
  );
}

function Journal({ runId }: { runId: string }) {
  const t = useTranslations('payrollOutputs.journal');
  const errorText = useErrorText();
  const money = useMoney();
  const access = useOutputsAccess();
  const saved = useVoucherSaved();
  const view = trpc.payrollOutputs.journal.get.useQuery({ runId }, { retry: false });
  const exporter = trpc.payrollOutputs.journal.export.useMutation({
    onSuccess: saved,
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  if (view.isLoading) return <Skeleton className="h-64" rounded="card" />;
  if (view.isLoadingError) return <LoadError query={view} title={errorText(view.error)} />;
  const j = view.data!;
  const blocked = j.unmapped.length > 0;
  return (
    <div className="flex flex-col gap-6">
      {/* A refresh that failed leaves the journal on screen with the error above it. */}
      {view.isError && <LoadError query={view} title={errorText(view.error)} />}
      {blocked && (
        <Banner
          tone="warning"
          title={t('unmappedTitle', { count: j.unmapped.length })}
          action={
            access.mapping ? (
              <Button asChild size="sm">
                <Link
                  href={`/staff/payroll/settings/ledgers?run=${runId}`}
                  data-testid="to-mapping"
                >
                  {t('toMapping')}
                </Link>
              </Button>
            ) : undefined
          }
        >
          <p>{t('unmappedText')}</p>
          <ul className="mt-2 list-disc pl-5" data-testid="unmapped-list">
            {j.unmapped.map((u) => (
              <li key={u.key}>{u.label}</li>
            ))}
          </ul>
        </Banner>
      )}
      {j.skipped.length > 0 && (
        // Extra lines (the gratuity provision) whose ledger is not mapped are left out of this
        // journal rather than blocking it: say so, so the journal is not read as complete.
        <div data-testid="skipped-extras">
          <Banner tone="info" title={t('skippedTitle', { count: j.skipped.length })}>
            <p>{t('skippedText')}</p>
            <ul className="mt-2 list-disc pl-5">
              {j.skipped.map((u) => (
                <li key={u.key}>{u.label}</li>
              ))}
            </ul>
          </Banner>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          leading={<FileSpreadsheet />}
          disabled={blocked}
          loading={exporter.isPending && exporter.variables?.format === 'xlsx'}
          onClick={() => exporter.mutate({ runId, format: 'xlsx' })}
          data-testid="journal-excel"
        >
          {t('excel')}
        </Button>
        <Button
          leading={<FileCode2 />}
          disabled={blocked}
          loading={exporter.isPending && exporter.variables?.format === 'tally'}
          onClick={() => exporter.mutate({ runId, format: 'tally' })}
          data-testid="journal-tally"
        >
          {t('tally')}
        </Button>
        <Button
          leading={<FileText />}
          disabled={blocked}
          loading={exporter.isPending && exporter.variables?.format === 'csv'}
          onClick={() => exporter.mutate({ runId, format: 'csv' })}
          data-testid="journal-csv"
        >
          {t('csv')}
        </Button>
      </div>
      <p className="-mt-3 text-caption text-text-2">{t('twice')}</p>
      {j.totals && !j.totals.balanced && (
        <div data-testid="journal-difference">
          <Banner tone="negative" title={t('difference', { amount: money(j.totals.difference) })} />
        </div>
      )}
      {j.totals && j.lines.length === 0 && <Banner tone="info" title={t('nothingToPost')} />}
      {j.totals && (
        <>
          <Card padding="md" data-testid="journal-totals">
            <dl className="grid grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-4">
              <div>
                <dt className="text-caption text-text-2">{t('debit')}</dt>
                <dd className="num text-headline" data-testid="journal-debit">
                  {money(j.totals.debit)}
                </dd>
              </div>
              <div>
                <dt className="text-caption text-text-2">{t('credit')}</dt>
                <dd className="num text-headline" data-testid="journal-credit">
                  {money(j.totals.credit)}
                </dd>
              </div>
              <div>
                <dt className="text-caption text-text-2">{t('netPayable')}</dt>
                <dd className="num text-headline">{money(j.totals.netPayable)}</dd>
              </div>
              <div className="self-center">
                <Badge tone={j.totals.balanced ? 'positive' : 'negative'}>
                  {j.totals.balanced ? t('balanced') : t('notBalanced')}
                </Badge>
              </div>
            </dl>
          </Card>
          <div className="overflow-x-auto rounded-card border border-border bg-surface shadow-card">
            <table
              className="w-full min-w-[40rem] border-collapse text-callout"
              aria-label={t('tableLabel')}
              data-testid="journal-table"
            >
              <thead>
                <tr className="bg-surface-2 text-left text-caption text-text-2">
                  <th scope="col" className="px-4 py-2">
                    {t('ledger')}
                  </th>
                  <th scope="col" className="px-3 py-2">
                    {t('department')}
                  </th>
                  <th scope="col" className="px-3 py-2">
                    {t('costCentre')}
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    {t('debit')}
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    {t('credit')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {j.lines.map((l, i) => (
                  <tr key={i} className="border-t border-border" data-side={l.side}>
                    <td className="px-4 py-2">{l.ledger}</td>
                    <td className="px-3 py-2 text-text-2">{l.department ?? ''}</td>
                    <td className="px-3 py-2 text-text-2">{l.costCentre ?? l.site ?? ''}</td>
                    <td className="num px-3 py-2 text-right">
                      {l.side === 'debit' ? money(l.amount) : ''}
                    </td>
                    <td className="num px-3 py-2 text-right">
                      {l.side === 'credit' ? money(l.amount) : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <SeparateSettlements runId={runId} settlements={j.settlements} />
      <PaymentVouchers runId={runId} />
      <JournalHistory runId={runId} />
    </div>
  );
}

'use client';

import {
  Badge,
  Banner,
  Button,
  Page,
  PageHeader,
  SkeletonTable,
  Table,
  TableBody,
  TableCell,
  TableFoot,
  TableHead,
  TableHeaderCell,
  TableRow,
  toast,
} from '@solarhr/ui';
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
        actions={<JournalActions runId={runId} />}
        tabs={<RunOutputsNav runId={runId} inHeader />}
      />
      <WhenOutputsReady runId={runId} loading={<JournalLoading />}>
        <Journal runId={runId} />
      </WhenOutputsReady>
    </Page>
  );
}

/** Excel, the Tally file and CSV: in the header once the journal below has been read. */
function JournalActions({ runId }: { runId: string }) {
  const t = useTranslations('payrollOutputs.journal');
  const errorText = useErrorText();
  const saved = useVoucherSaved();
  // Read by the journal itself, once the run's outputs exist; this only follows what it got.
  const { data } = trpc.payrollOutputs.journal.get.useQuery({ runId }, { enabled: false });
  const exporter = trpc.payrollOutputs.journal.export.useMutation({
    onSuccess: saved,
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  if (!data) return null;
  const blocked = data.unmapped.length > 0;
  return (
    <>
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
    </>
  );
}

function JournalLoading() {
  return (
    <div className="rounded-card border border-border bg-surface">
      <SkeletonTable />
    </div>
  );
}

function Journal({ runId }: { runId: string }) {
  const t = useTranslations('payrollOutputs.journal');
  const errorText = useErrorText();
  const money = useMoney();
  const access = useOutputsAccess();
  const view = trpc.payrollOutputs.journal.get.useQuery({ runId }, { retry: false });
  if (view.isLoading) return <JournalLoading />;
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
      <p className="text-caption text-text-2">{t('twice')}</p>
      {j.totals && !j.totals.balanced && (
        <div data-testid="journal-difference">
          <Banner tone="negative" title={t('difference', { amount: money(j.totals.difference) })} />
        </div>
      )}
      {j.totals && j.lines.length === 0 && <Banner tone="info" title={t('nothingToPost')} />}
      {j.totals && (
        <>
          <div
            className="flex flex-wrap items-center gap-x-6 gap-y-1 text-body"
            data-testid="journal-totals"
          >
            <span className="flex items-baseline gap-2">
              <span className="text-text-2">{t('netPayable')}</span>
              <span className="num font-semibold">{money(j.totals.netPayable)}</span>
            </span>
            <Badge tone={j.totals.balanced ? 'positive' : 'negative'}>
              {j.totals.balanced ? t('balanced') : t('notBalanced')}
            </Badge>
          </div>
          <Table
            label={t('tableLabel')}
            pinFirstColumn
            maxHeight="calc(100dvh - 72px)"
            data-testid="journal-table"
          >
            <TableHead>
              <TableRow>
                <TableHeaderCell>{t('ledger')}</TableHeaderCell>
                <TableHeaderCell>{t('department')}</TableHeaderCell>
                <TableHeaderCell>{t('costCentre')}</TableHeaderCell>
                <TableHeaderCell align="right">{t('debit')}</TableHeaderCell>
                <TableHeaderCell align="right">{t('credit')}</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {j.lines.map((l, i) => (
                <TableRow key={i} data-side={l.side}>
                  <TableCell header>{l.ledger}</TableCell>
                  <TableCell className="text-text-2">{l.department ?? ''}</TableCell>
                  <TableCell className="text-text-2">{l.costCentre ?? l.site ?? ''}</TableCell>
                  <TableCell align="right">{l.side === 'debit' ? money(l.amount) : ''}</TableCell>
                  <TableCell align="right">{l.side === 'credit' ? money(l.amount) : ''}</TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFoot>
              <TableRow>
                <TableCell header>{t('total')}</TableCell>
                <TableCell />
                <TableCell />
                <TableCell align="right" data-testid="journal-debit">
                  {money(j.totals.debit)}
                </TableCell>
                <TableCell align="right" data-testid="journal-credit">
                  {money(j.totals.credit)}
                </TableCell>
              </TableRow>
            </TableFoot>
          </Table>
        </>
      )}
      <SeparateSettlements runId={runId} settlements={j.settlements} />
      <PaymentVouchers runId={runId} />
      <JournalHistory runId={runId} />
    </div>
  );
}

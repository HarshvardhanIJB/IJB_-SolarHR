'use client';

import { TRPCClientError } from '@trpc/client';
import {
  Badge,
  Banner,
  Button,
  Card,
  Page,
  PageHeader,
  Skeleton,
  formatMoney,
  toast,
} from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useCallback, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { ApprovalPanel } from '../org/approval-panel';
import { downloadBase64, readFileBase64 } from '../imports/import-wizard';
import type { RouterOutputs } from '../org/hooks';

type Step = RouterOutputs['migration']['checklist'][number];
type Upload = RouterOutputs['migration']['upload'];
type Tone = 'neutral' | 'accent' | 'positive' | 'warning' | 'negative';

const TONES: Record<Step['state'], Tone> = {
  not_started: 'neutral',
  in_progress: 'accent',
  dry_run_errors: 'negative',
  dry_run_clean: 'accent',
  awaiting_approval: 'warning',
  committed: 'positive',
};

function useMigrationError() {
  const t = useTranslations('migration.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message.replace(/^errors\.migration\./, '');
      if (own !== message && own && t.has(own as never)) return t(own as never);
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      if (message === 'errors.core.notFound') return t('notFound');
      return t('generic');
    },
    [t],
  );
}

/** The administrator's go-live checklist: the imports in their order, and the totals to check them against. */
export function GoLivePage() {
  const t = useTranslations('migration');
  const query = trpc.migration.checklist.useQuery(undefined, { retry: false });
  return (
    <Page>
      <PageHeader title={t('page.title')} subtitle={t('page.subtitle')} />
      {query.isError && <LoadError query={query} title={t('page.loadError')} />}
      {!query.data ? (
        query.isLoadingError ? null : (
          <Skeleton className="h-64" rounded="card" />
        )
      ) : (
        <div className="flex flex-col gap-6">
          <ol className="flex flex-col gap-4" aria-label={t('page.title')}>
            {query.data.map((step, index) => (
              <StepCard key={step.key} step={step} number={index + 1} />
            ))}
          </ol>
          <Totals />
        </div>
      )}
    </Page>
  );
}

function StepCard({ step, number }: { step: Step; number: number }) {
  const t = useTranslations('migration');
  const utils = trpc.useUtils();
  const errorText = useMigrationError();
  const [result, setResult] = useState<Upload | null>(null);
  const [accept, setAccept] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const template = trpc.migration.template.useMutation({
    onSuccess: (r) => downloadBase64(r.fileName, r.contentBase64),
    onError: (e) => setFailure(errorText(e)),
  });
  const upload = trpc.migration.upload.useMutation({
    onSuccess: async (r) => {
      setResult(r);
      setFailure(null);
      await utils.migration.checklist.invalidate();
    },
    onError: (e) => setFailure(errorText(e)),
  });
  const submit = trpc.migration.submit.useMutation({
    onSuccess: async () => {
      toast({ title: t('result.submitted'), tone: 'positive' });
      setResult(null);
      await utils.migration.checklist.invalidate();
      await utils.migration.reconciliation.invalidate();
    },
    onError: (e) => setFailure(errorText(e)),
  });
  const discard = trpc.migration.discard.useMutation({
    onSuccess: async () => {
      toast({ title: t('result.discarded'), tone: 'positive' });
      setResult(null);
      await utils.migration.checklist.invalidate();
    },
    onError: (e) => setFailure(errorText(e)),
  });
  const isOrg = step.key === 'organisation';
  const staged = !isOrg;
  const canUpload =
    staged && step.ready && step.state !== 'committed' && step.state !== 'awaiting_approval';
  const clean = result?.status === 'dry_run_clean' || step.state === 'dry_run_clean';
  const batchId = result?.batchId ?? step.batchId;
  const outsideBand =
    result?.warnings.filter((w) => w.code === 'compensation.pay.outsideBand').length ??
    step.outsideBand;
  return (
    <li data-testid={`step-${step.key}`}>
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-title-3">
              <span className="num">{number}.</span> {t(`steps.${step.key}.title`)}
            </h2>
            <p className="mt-1 text-callout text-text-2">{t(`steps.${step.key}.text`)}</p>
          </div>
          <Badge tone={TONES[step.state]}>{t(`state.${step.state}`)}</Badge>
        </div>
        <ul className="mt-3 flex flex-col gap-1 text-callout text-text-2">
          {step.fileName && <li>{t('row.file', { name: step.fileName })}</li>}
          {step.rowCount > 0 && <li>{t('row.rows', { count: step.rowCount })}</li>}
          {step.uploadedBy && <li>{t('row.uploadedBy', { name: step.uploadedBy })}</li>}
          {step.approvedBy && <li>{t('row.approvedBy', { name: step.approvedBy })}</li>}
          {!step.ready && <li>{t('row.waitsForPrevious')}</li>}
        </ul>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {isOrg && (
            <Button variant="secondary" asChild>
              <Link href="/staff/organisation/import">{t('row.openOrganisation')}</Link>
            </Button>
          )}
          {canUpload && (
            <>
              <Button
                variant="secondary"
                loading={template.isPending}
                onClick={() => template.mutate({ specKey: step.specKey as 'leave.opening' })}
              >
                {t('row.template')}
              </Button>
              <label className="text-callout">
                <span className="sr-only">
                  {t('row.fileLabel', { step: t(`steps.${step.key}.title`) })}
                </span>
                <input
                  type="file"
                  accept=".xlsx"
                  data-testid={`file-${step.key}`}
                  aria-label={t('row.fileLabel', { step: t(`steps.${step.key}.title`) })}
                  disabled={upload.isPending}
                  onChange={async (event) => {
                    const file = event.target.files?.[0];
                    if (!file) return;
                    setFailure(null);
                    upload.mutate({
                      specKey: step.specKey as 'leave.opening',
                      fileName: file.name,
                      contentBase64: await readFileBase64(file),
                    });
                    event.target.value = '';
                  }}
                />
              </label>
            </>
          )}
          {step.state === 'awaiting_approval' && !step.approvalRequestId && (
            <Button variant="secondary" asChild>
              <Link href="/staff/approvals">{t('row.approvals')}</Link>
            </Button>
          )}
        </div>
        {step.state === 'awaiting_approval' && step.approvalRequestId && (
          <div className="mt-4" data-testid={`approval-${step.key}`}>
            <ApprovalPanel
              requestId={step.approvalRequestId}
              onDecided={() => {
                void utils.migration.checklist.invalidate();
                void utils.migration.reconciliation.invalidate();
              }}
            />
          </div>
        )}
        {upload.isPending && <p className="mt-3 text-callout text-text-2">{t('row.checking')}</p>}
        {failure && (
          <p role="alert" className="mt-3 text-callout text-negative">
            {failure}
          </p>
        )}
        {result && (
          <div className="mt-4 flex flex-col gap-2" data-testid={`result-${step.key}`}>
            <Banner
              tone={
                result.alreadyUploaded
                  ? 'info'
                  : result.status === 'dry_run_clean'
                    ? 'positive'
                    : 'negative'
              }
              title={
                result.alreadyUploaded
                  ? t('result.already')
                  : result.status === 'dry_run_clean'
                    ? t('result.clean', { count: result.rowCount })
                    : t('result.errors', { count: result.errors.length })
              }
            />
            {result.errors.length > 0 && (
              <ul className="list-disc pl-5 text-callout">
                {result.errors.slice(0, 20).map((issue, i) => (
                  <li key={`${issue.row}-${i}`}>
                    {t('result.rowIssue', { row: issue.row, message: issue.message })}
                  </li>
                ))}
              </ul>
            )}
            {result.warnings.length > 0 && (
              <p className="text-callout text-text-2">
                {t('result.warnings', { count: result.warnings.length })}
              </p>
            )}
            {result.annotatedBase64 && (
              <div>
                <Button
                  variant="secondary"
                  onClick={() =>
                    downloadBase64(`${step.key}-problems.xlsx`, result.annotatedBase64!)
                  }
                >
                  {t('row.annotated')}
                </Button>
              </div>
            )}
          </div>
        )}
        {clean && batchId && (
          <div className="mt-4 flex flex-col gap-3">
            {outsideBand > 0 && (
              <label className="flex items-center gap-2 text-callout">
                <input
                  type="checkbox"
                  data-testid="accept-exceptions"
                  checked={accept}
                  onChange={(e) => setAccept(e.target.checked)}
                />
                <span>
                  {t('row.acceptExceptions')} ({t('row.outsideBand', { count: outsideBand })})
                </span>
              </label>
            )}
            <div className="flex flex-wrap gap-3">
              <Button
                variant="primary"
                loading={submit.isPending}
                onClick={() => submit.mutate({ batchId, acceptExceptions: accept })}
              >
                {t('row.submit')}
              </Button>
              <Button
                variant="secondary"
                loading={discard.isPending}
                onClick={() => discard.mutate({ batchId })}
              >
                {t('row.discard')}
              </Button>
            </div>
          </div>
        )}
      </Card>
    </li>
  );
}

function Totals() {
  const t = useTranslations('migration');
  const query = trpc.migration.reconciliation.useQuery(undefined, { retry: false });
  const r = query.data;
  if (!r) {
    return query.isLoadingError ? (
      <LoadError query={query} title={t('page.loadError')} />
    ) : (
      <Skeleton className="h-48" rounded="card" />
    );
  }
  const flag = (matches: boolean | null) =>
    matches === null ? t('totals.noFile') : matches ? t('totals.match') : t('totals.noMatch');
  const tone = (matches: boolean | null): Tone =>
    matches === null ? 'neutral' : matches ? 'positive' : 'negative';
  return (
    <Card data-testid="totals">
      {query.isError && <LoadError query={query} title={t('page.loadError')} />}
      <h2 className="text-title-3">{t('totals.title')}</h2>
      <p className="mt-1 text-callout text-text-2">{t('totals.subtitle', { date: r.asOf })}</p>
      <div className="mt-4 grid gap-6 md:grid-cols-2">
        <section aria-label={t('totals.headcount')}>
          <h3 className="text-headline">{t('totals.headcount')}</h3>
          <table className="mt-2 w-full text-callout">
            <thead>
              <tr className="text-left text-text-2">
                <th scope="col">{t('totals.department')}</th>
                <th scope="col" className="text-right">
                  {t('totals.inSystem')}
                </th>
                <th scope="col" className="text-right">
                  {t('totals.inFile')}
                </th>
              </tr>
            </thead>
            <tbody>
              {r.headcountByDepartment.map((row) => (
                <tr key={row.department}>
                  <th scope="row" className="text-left font-normal">
                    {row.department}
                  </th>
                  <td className="num text-right">{row.count}</td>
                  <td className="num text-right">{row.inFile ?? '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-callout">
            {t('totals.withoutManager')}: <span className="num">{r.withoutManager}</span>
          </p>
          <p className="text-callout text-text-2">{t('totals.withoutManagerHint')}</p>
        </section>
        <section aria-label={t('totals.leave')}>
          <h3 className="text-headline">{t('totals.leave')}</h3>
          {r.leave.length === 0 ? (
            <p className="mt-2 text-callout text-text-2">{t('totals.leaveEmpty')}</p>
          ) : (
            <table className="mt-2 w-full text-callout">
              <thead>
                <tr className="text-left text-text-2">
                  <th scope="col">{t('totals.type')}</th>
                  <th scope="col" className="text-right">
                    {t('totals.inSystem')}
                  </th>
                  <th scope="col" className="text-right">
                    {t('totals.inFile')}
                  </th>
                  <th scope="col">
                    <span className="sr-only">{t('totals.match')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {r.leave.map((row) => (
                  <tr key={row.type}>
                    <th scope="row" className="text-left font-normal">
                      {row.type}
                    </th>
                    <td className="num text-right">
                      {t('totals.days', { days: row.systemMilliDays / 1000 })}
                    </td>
                    <td className="num text-right">
                      {row.fileMilliDays === null
                        ? '–'
                        : t('totals.days', { days: row.fileMilliDays / 1000 })}
                    </td>
                    <td className="text-right">
                      <Badge tone={tone(row.matches)}>{flag(row.matches)}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <h3 className="mt-6 text-headline">{t('totals.pay')}</h3>
          {r.pay ? (
            <div className="mt-2 flex flex-col gap-1 text-callout" data-testid="pay-total">
              <p className="text-title-3 num">{formatMoney(BigInt(r.pay.monthlyGrossPaise))}</p>
              <p className="text-text-2">{t('totals.payHint', { people: r.pay.people })}</p>
              {r.pay.fileMonthlyGrossPaise !== null && (
                <p>
                  {t('totals.inFile')}:{' '}
                  <span className="num">{formatMoney(BigInt(r.pay.fileMonthlyGrossPaise))}</span>{' '}
                  <Badge tone={tone(r.pay.matches)}>{flag(r.pay.matches)}</Badge>
                </p>
              )}
            </div>
          ) : (
            <p className="mt-2 text-callout text-text-2">{t('totals.payHidden')}</p>
          )}
        </section>
      </div>
    </Card>
  );
}

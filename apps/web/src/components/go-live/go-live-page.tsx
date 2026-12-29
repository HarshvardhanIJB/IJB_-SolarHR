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
  Field,
  FileUploader,
  Input,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useCallback, useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { ApprovalPanel } from '../org/approval-panel';
import { OpeningPayGoLiveCard } from '../opening-pay/go-live-card';
import { downloadBase64, readFileBase64 } from '../imports/import-wizard';
import type { RouterOutputs } from '../org/hooks';

type Step = RouterOutputs['goLive']['checklist'][number];
type Upload = RouterOutputs['goLive']['upload'];
type Tone = 'neutral' | 'accent' | 'positive' | 'warning' | 'negative';

const TONES: Record<Step['state'], Tone> = {
  not_available: 'neutral',
  not_started: 'neutral',
  in_progress: 'accent',
  dry_run_errors: 'negative',
  dry_run_clean: 'accent',
  awaiting_approval: 'warning',
  committed: 'positive',
};

function useGoLiveError() {
  const t = useTranslations('goLive.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message.replace(/^errors\.goLive\./, '');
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
  const t = useTranslations('goLive');
  const query = trpc.goLive.checklist.useQuery(undefined, { retry: false });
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
          <OvertimeDefaultNotice />
          <ol className="flex flex-col gap-4" aria-label={t('page.title')}>
            {query.data.map((step, index) => (
              <StepCard key={step.key} step={step} number={index + 1} />
            ))}
            <li>
              <OpeningPayGoLiveCard number={query.data.length + 1} />
            </li>
          </ol>
          <Totals />
        </div>
      )}
    </Page>
  );
}

/**
 * A company chooses the overtime class its new joiners start with; nothing is chosen for it. Shown
 * until it has, to those who may choose (the read is refused to everyone else).
 */
function OvertimeDefaultNotice() {
  const t = useTranslations('goLive.overtimeDefault');
  const setting = trpc.company.overtimeDefault.get.useQuery(undefined, { retry: false });
  if (!setting.data || setting.data.current !== null) return null;
  return (
    <Banner
      tone="warning"
      title={t('title')}
      action={
        <Link
          href="/staff/settings/overtime"
          className="text-callout text-accent-ink underline underline-offset-4"
        >
          {t(setting.data.pending ? 'waiting' : 'choose')}
        </Link>
      }
    >
      {t('body')}
    </Banner>
  );
}

function StepCard({ step, number }: { step: Step; number: number }) {
  const t = useTranslations('goLive');
  const utils = trpc.useUtils();
  const errorText = useGoLiveError();
  const [result, setResult] = useState<Upload | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [review, setReview] = useState<RouterOutputs['goLive']['rows'] | null>(null);
  const [reason, setReason] = useState('');
  const sending = useRef(false);
  const template = trpc.goLive.template.useMutation({
    onSuccess: (r) => downloadBase64(r.fileName, r.contentBase64),
    onError: (e) => setFailure(errorText(e)),
  });
  const upload = trpc.goLive.upload.useMutation({
    onSuccess: async (r) => {
      setResult(r);
      setFailure(null);
      await utils.goLive.checklist.invalidate();
    },
    onError: (e) => setFailure(errorText(e)),
  });
  const submit = trpc.goLive.submit.useMutation({
    onSuccess: async () => {
      toast({ title: t('result.submitted'), tone: 'positive' });
      setResult(null);
      await utils.goLive.checklist.invalidate();
    },
    onError: (e) => setFailure(errorText(e)),
  });
  const discard = trpc.goLive.discard.useMutation({
    onSuccess: async () => {
      toast({ title: t('result.discarded'), tone: 'positive' });
      setResult(null);
      await utils.goLive.checklist.invalidate();
    },
    onError: (e) => setFailure(errorText(e)),
  });
  const declareNone = trpc.goLive.declareNone.useMutation({
    onSuccess: async () => {
      setFailure(null);
      await utils.goLive.checklist.invalidate();
    },
    onError: (e) => setFailure(errorText(e)),
  });
  const rows = trpc.goLive.rows.useMutation({
    onSuccess: (r) => {
      setReview(r);
      setFailure(null);
    },
    onError: (e) => setFailure(errorText(e)),
  });
  const decide = trpc.goLive.decideException.useMutation({
    onSuccess: async () => {
      if (step.batchId) rows.mutate({ batchId: step.batchId, reason });
      await utils.goLive.checklist.invalidate();
    },
    onError: (e) => setFailure(errorText(e)),
  });
  const staged = step.mode === 'staged';
  const canUpload =
    staged &&
    step.ready &&
    step.missing.length === 0 &&
    step.state !== 'committed' &&
    step.state !== 'awaiting_approval';
  const clean = result?.status === 'dry_run_clean' || step.state === 'dry_run_clean';
  const batchId = result?.batchId ?? step.batchId;
  const waiting = step.state === 'awaiting_approval' && step.approvalRequestId;
  const outsideBand = step.outsideBand;
  return (
    <li data-testid={`step-${step.key}`}>
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-headline">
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
          {step.mode === 'access' && step.state === 'not_available' && (
            <li>{t('row.noAccessWhy')}</li>
          )}
          {step.mode === 'access' && step.state !== 'not_available' && (
            <li>{t('row.signedIn', { count: step.rowCount })}</li>
          )}
          {!step.ready && step.mode !== 'access' && <li>{t('row.waitsForPrevious')}</li>}
          {step.noApprover && (
            <li className="text-warning" data-testid="no-approver">
              {t('row.noApprover')}
            </li>
          )}
          {step.missing.map((m) => (
            <li key={m.key} className="text-warning" data-testid={`missing-${m.key}`}>
              {t(`missing.${m.key}`)}{' '}
              {m.href && (
                <Link href={m.href} className="underline">
                  {t('missing.open')}
                </Link>
              )}
            </li>
          ))}
        </ul>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {step.href && (
            <Button variant="secondary" asChild>
              <Link href={step.href}>
                {t(
                  step.mode === 'org'
                    ? 'row.openOrganisation'
                    : step.mode === 'access'
                      ? 'row.openAccess'
                      : 'row.openImport',
                )}
              </Link>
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
              <div
                role="group"
                aria-label={t('row.fileLabel', { step: t(`steps.${step.key}.title`) })}
                className="w-full"
                data-testid={`file-${step.key}`}
              >
                <FileUploader
                  compact
                  accept=".xlsx"
                  title={t('row.fileLabel', { step: t(`steps.${step.key}.title`) })}
                  browseLabel={t('row.browseLabel', { step: t(`steps.${step.key}.title`) })}
                  hint={t('row.fileHint')}
                  disabled={upload.isPending}
                  onFiles={async ([file]) => {
                    // The uploader's `disabled` stops the pointer only, so keys are stopped here.
                    if (!file || sending.current) return;
                    // A dropped file is not held to `accept`.
                    if (!file.name.toLowerCase().endsWith('.xlsx')) {
                      setFailure(t('row.fileHint'));
                      return;
                    }
                    sending.current = true;
                    setFailure(null);
                    try {
                      upload.mutate(
                        {
                          specKey: step.specKey as 'leave.opening',
                          fileName: file.name,
                          contentBase64: await readFileBase64(file),
                        },
                        { onSettled: () => (sending.current = false) },
                      );
                    } catch (error) {
                      sending.current = false;
                      throw error;
                    }
                  }}
                />
              </div>
            </>
          )}
          {canUpload && step.key === 'leave' && (
            <Button
              variant="secondary"
              loading={declareNone.isPending}
              onClick={() => declareNone.mutate()}
            >
              {t('row.declareNone')}
            </Button>
          )}
          {waiting && step.key === 'pay' && (
            <Field label={t('row.reasonLabel')}>
              <Input
                data-testid="reveal-reason"
                name="reveal-reason"
                autoComplete="off"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </Field>
          )}
          {waiting && (
            <Button
              variant="secondary"
              loading={rows.isPending}
              onClick={() => rows.mutate({ batchId: step.batchId!, reason })}
            >
              {t('row.openRows')}
            </Button>
          )}
        </div>
        <p role="status" className="mt-3 text-callout text-text-2 empty:hidden">
          {upload.isPending ? t('row.checking') : null}
        </p>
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
              <p className="text-callout text-text-2">
                {t('row.outsideBandNote', { count: outsideBand })}
              </p>
            )}
            <div className="flex flex-wrap gap-3">
              <Button
                variant="primary"
                loading={submit.isPending}
                onClick={() => submit.mutate({ batchId })}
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
        {review && (
          <div className="mt-4" data-testid={`rows-${step.key}`}>
            <Table
              label={t(`steps.${step.key}.title` as never)}
              pinFirstColumn
              bordered={false}
              className="-mx-4 max-w-none"
            >
              <TableHead>
                <TableRow>
                  <TableHeaderCell>{t('rows.person')}</TableHeaderCell>
                  <TableHeaderCell>{t('rows.what')}</TableHeaderCell>
                  <TableHeaderCell>{t('rows.date')}</TableHeaderCell>
                  <TableHeaderCell align="right">{t('rows.amount')}</TableHeaderCell>
                  <TableHeaderCell>
                    <span className="sr-only">{t('rows.band')}</span>
                  </TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {review.map((r) => (
                  <TableRow key={r.row}>
                    <TableCell header>{r.person}</TableCell>
                    <TableCell className="whitespace-normal">{r.what}</TableCell>
                    <TableCell>{r.date}</TableCell>
                    <TableCell align="right">
                      {step.key === 'pay'
                        ? formatMoney(BigInt(r.amount))
                        : t('totals.days', { days: Number(r.amount) / 1000 })}
                    </TableCell>
                    <TableCell className="text-right">
                      {r.outsideBand && (
                        <Button
                          variant={r.accepted ? 'secondary' : 'primary'}
                          size="sm"
                          loading={decide.isPending}
                          onClick={() =>
                            decide.mutate({
                              batchId: step.batchId!,
                              row: r.row,
                              accept: !r.accepted,
                              reason,
                            })
                          }
                        >
                          {r.accepted ? t('rows.reopen') : t('rows.accept')}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {waiting && (
          <div className="mt-4" data-testid={`approval-${step.key}`}>
            <ApprovalPanel
              requestId={step.approvalRequestId!}
              onDecided={() => {
                void utils.goLive.checklist.invalidate();
                void utils.goLive.reconciliation.invalidate();
              }}
            />
          </div>
        )}
      </Card>
    </li>
  );
}

function Totals() {
  const t = useTranslations('goLive');
  const query = trpc.goLive.reconciliation.useQuery(undefined, { retry: false });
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
      <h2 className="text-headline">{t('totals.title')}</h2>
      <p className="mt-1 text-callout text-text-2">{t('totals.subtitle', { date: r.asOf })}</p>
      <div className="mt-4 grid gap-6 md:grid-cols-2">
        <section aria-label={t('totals.headcount')}>
          <h3 className="text-headline">{t('totals.headcount')}</h3>
          <Table label={t('totals.headcount')} bordered={false} className="-mx-4 mt-2 max-w-none">
            <TableHead>
              <TableRow>
                <TableHeaderCell>{t('totals.department')}</TableHeaderCell>
                <TableHeaderCell align="right">{t('totals.inSystem')}</TableHeaderCell>
                <TableHeaderCell align="right">{t('totals.inFile')}</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {r.headcountByDepartment.map((row) => (
                <TableRow key={row.department}>
                  <TableCell header className="whitespace-normal">
                    {row.department}
                  </TableCell>
                  <TableCell align="right">{row.count}</TableCell>
                  <TableCell align="right">{row.inFile ?? '–'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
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
            <Table
              label={t('totals.leave')}
              pinFirstColumn
              bordered={false}
              className="-mx-4 mt-2 max-w-none"
            >
              <TableHead>
                <TableRow>
                  <TableHeaderCell>{t('totals.type')}</TableHeaderCell>
                  <TableHeaderCell align="right">{t('totals.inSystem')}</TableHeaderCell>
                  <TableHeaderCell align="right">{t('totals.inFile')}</TableHeaderCell>
                  <TableHeaderCell>
                    <span className="sr-only">{t('totals.match')}</span>
                  </TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {r.leave.map((row) => (
                  <TableRow key={row.type}>
                    <TableCell header>{row.type}</TableCell>
                    <TableCell align="right">
                      {t('totals.days', { days: row.systemMilliDays / 1000 })}
                    </TableCell>
                    <TableCell align="right">
                      {row.fileMilliDays === null
                        ? '–'
                        : t('totals.days', { days: row.fileMilliDays / 1000 })}
                    </TableCell>
                    <TableCell className="text-right">
                      <Badge tone={tone(row.matches)}>{flag(row.matches)}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <h3 className="mt-6 text-headline">{t('totals.pay')}</h3>
          {r.pay ? (
            <div className="mt-2 flex flex-col gap-1 text-callout" data-testid="pay-total">
              <p className="text-headline num">{formatMoney(BigInt(r.pay.monthlyGrossPaise))}</p>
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

'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  RadioGroup,
  Skeleton,
  Textarea,
  formatDate,
  toast,
} from '@solarhr/ui';
import { ExternalLink } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { LoadError } from '../load-error';
import { trpc } from '../../trpc/client';
import { ApprovalCard, ApprovalDecisionBar } from '../hiring/approval-card';
import { NoAccess } from '../hiring/no-access';
import { Dated, DATE_TOKEN } from './dated';
import { JoiningSectionNav } from './nav';
import { stateTone, useJoiningError, useT, type ProbationRecord } from './hooks';

/** One probation: the dated ends, the manager's review and recommendation, HR's decision and the letters. */
export function ProbationRecordPage({ employmentId }: { employmentId: string }) {
  const t = useT('probationRecord');
  const query = trpc.joining.probation.record.useQuery({ employmentId }, { retry: false });
  if (query.isLoading)
    return (
      <Page>
        <Skeleton className="mb-6 h-10 w-1/2" />
        <Skeleton className="h-80 w-full" rounded="card" />
      </Page>
    );
  if (query.isError && ['FORBIDDEN', 'NOT_FOUND'].includes(query.error.data?.code ?? ''))
    return <NoAccess />;
  if (query.isLoadingError || !query.data) {
    return (
      <Page>
        <Card>
          <EmptyState
            illustration="inbox"
            title={t('loadFailedTitle')}
            description={t('loadFailedBody')}
          />
        </Card>
      </Page>
    );
  }
  // A refresh that failed keeps the record on screen, with the error above it.
  const failed = query.isError ? (
    <LoadError query={query} title={t('loadFailedTitle')}>
      {t('loadFailedBody')}
    </LoadError>
  ) : null;
  return <Record view={query.data} failed={failed} />;
}

function Record({ view, failed }: { view: ProbationRecord; failed: ReactNode }) {
  const t = useT('probationRecord');
  const ts = useT('probationState');
  const tr = useT('recommendation');
  const tl = useT('letters');
  const errorText = useJoiningError();
  const utils = trpc.useUtils();
  const [rec, setRec] = useState<'confirm' | 'extend' | 'do_not_confirm' | ''>('');
  const [months, setMonths] = useState('3');
  const [reason, setReason] = useState('');
  const review = trpc.joining.probation.review.useMutation();
  const withdraw = trpc.joining.probation.withdrawReview.useMutation();
  const letter = trpc.joining.probation.letterLink.useMutation();
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const open = view.reviews.find((r) => r.status === 'awaiting_decision');
  const monthsNumber = Number(months);
  const valid =
    rec !== '' &&
    reason.trim().length >= 5 &&
    (rec !== 'extend' || (Number.isInteger(monthsNumber) && monthsNumber > 0));
  const texts = {
    makerCannotApprove: t('makerCannotDecide'),
    rejectTitle: t('rejectTitle'),
    rejectBody: t('rejectBody'),
    sendBackTitle: t('rejectTitle'),
    sendBackBody: t('rejectBody'),
  };
  return (
    <Page>
      {failed}
      <PageHeader
        title={view.name}
        subtitle={view.positionTitle}
        actions={<Badge tone={stateTone[view.state]}>{ts(view.state)}</Badge>}
        tabs={<JoiningSectionNav inHeader />}
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-6">
          {open ? (
            <Card padding="md" data-testid="open-review">
              <CardHeader
                title={t('openTitle')}
                subtitle={
                  <Dated
                    text={t('openSubtitle', { name: open.recordedByName ?? '', date: DATE_TOKEN })}
                    date={open.recordedAt.slice(0, 10)}
                  />
                }
              />
              <p className="text-body font-medium" data-testid="open-recommendation">
                {tr(open.recommendation)}
                {open.extendMonths ? ` · ${t('months', { count: open.extendMonths })}` : ''}
              </p>
              <p className="mt-1 rounded-control bg-surface-2 px-3 py-2 text-callout">
                {open.reason}
              </p>
              {open.approvalRequestId && (
                <div className="mt-4 flex flex-col gap-3">
                  <ApprovalCard requestId={open.approvalRequestId} texts={texts} />
                  <div className="flex flex-wrap items-center gap-2">
                    <ApprovalDecisionBar
                      requestId={open.approvalRequestId}
                      onDecided={() => void utils.joining.invalidate()}
                      texts={texts}
                    />
                    {open.recordedByViewer && (
                      <Button
                        loading={withdraw.isPending}
                        onClick={() =>
                          withdraw.mutate(
                            { reviewId: open.id },
                            {
                              onSuccess: () => {
                                toast({ title: t('withdrawnToast') });
                                void utils.joining.invalidate();
                              },
                              onError: fail,
                            },
                          )
                        }
                      >
                        {t('withdraw')}
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </Card>
          ) : view.canReview ? (
            <Card padding="md" data-testid="review-form">
              <CardHeader title={t('reviewTitle')} subtitle={t('reviewSubtitle')} />
              <div className="flex flex-col gap-4">
                <RadioGroup
                  aria-label={t('recommendation')}
                  value={rec}
                  onValueChange={(v) => setRec(v as typeof rec)}
                  options={[
                    { value: 'confirm', label: tr('confirm') },
                    { value: 'extend', label: tr('extend') },
                    { value: 'do_not_confirm', label: tr('do_not_confirm') },
                  ]}
                />
                {rec === 'extend' && (
                  <Field label={t('extendBy')} hint={t('extendHint', { max: view.maxTotalMonths })}>
                    <Input
                      type="number"
                      min={1}
                      value={months}
                      onChange={(e) => setMonths(e.target.value)}
                      data-testid="extend-months"
                    />
                  </Field>
                )}
                <Field label={t('reasonLabel')} hint={t('reasonHint')}>
                  <Textarea
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    rows={4}
                    data-testid="review-reason"
                  />
                </Field>
                <Button
                  variant="primary"
                  className="self-start"
                  disabled={!valid}
                  loading={review.isPending}
                  data-testid="send-review"
                  onClick={() =>
                    review.mutate(
                      {
                        employmentId: view.employmentId,
                        recommendation: rec as Exclude<typeof rec, ''>,
                        reason: reason.trim(),
                        ...(rec === 'extend' ? { extendMonths: monthsNumber } : {}),
                      },
                      {
                        onSuccess: () => {
                          toast({ title: t('reviewedToast'), tone: 'positive' });
                          setReason('');
                          setRec('');
                          void utils.joining.invalidate();
                          void utils.approvals.invalidate();
                        },
                        onError: fail,
                      },
                    )
                  }
                >
                  {t('sendReview')}
                </Button>
              </div>
            </Card>
          ) : (
            <Banner
              tone={view.confirmationDate ? 'positive' : 'info'}
              title={
                view.confirmationDate ? (
                  <Dated
                    text={t('confirmedTitle', { date: DATE_TOKEN })}
                    date={view.confirmationDate}
                  />
                ) : (
                  t('nothingToDo')
                )
              }
            >
              {view.confirmationDate ? t('confirmedBody') : t('nothingToDoBody')}
            </Banner>
          )}
          <Card padding="md">
            <CardHeader title={t('historyTitle')} />
            {view.reviews.length === 0 ? (
              <p className="text-callout text-text-2">{t('noReviews')}</p>
            ) : (
              <ul>
                {view.reviews.map((r) => (
                  <li
                    key={r.id}
                    className="border-b border-border py-3 last:border-b-0"
                    data-status={r.status}
                  >
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="text-body font-medium">
                        {tr(r.recommendation)}
                        {r.extendMonths ? ` · ${t('months', { count: r.extendMonths })}` : ''}
                      </span>
                      <Badge
                        tone={
                          r.status === 'applied'
                            ? 'positive'
                            : r.status === 'awaiting_decision'
                              ? 'accent'
                              : 'neutral'
                        }
                      >
                        {t(`reviewStatus.${r.status}`)}
                      </Badge>
                    </p>
                    <p className="mt-1 text-callout text-text-2">
                      <Dated
                        text={t('recordedBy', { name: r.recordedByName ?? '', date: DATE_TOKEN })}
                        date={r.recordedAt.slice(0, 10)}
                      />
                      {r.decidedByName ? ` · ${t('decidedBy', { name: r.decidedByName })}` : ''}
                    </p>
                    <p className="mt-1 text-callout">{r.reason}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <Card padding="md">
            <CardHeader title={t('datesTitle')} />
            <dl className="divide-y divide-border">
              <div className="flex justify-between py-2">
                <dt className="text-callout text-text-2">{t('started')}</dt>
                <dd className="num">{formatDate(view.startDate)}</dd>
              </div>
              <div className="flex justify-between py-2">
                <dt className="text-callout text-text-2">{t('ends')}</dt>
                <dd className="num" data-testid="probation-end">
                  {formatDate(view.endDate)}
                </dd>
              </div>
              {view.confirmationDate && (
                <div className="flex justify-between py-2">
                  <dt className="text-callout text-text-2">{t('confirmedOn')}</dt>
                  <dd className="num" data-testid="confirmation-date">
                    {formatDate(view.confirmationDate)}
                  </dd>
                </div>
              )}
            </dl>
            {view.periods.length > 1 && (
              <ul
                className="mt-3 flex flex-col gap-1 text-callout text-text-2"
                data-testid="periods"
              >
                {view.periods.map((p) => (
                  <li key={p.id}>
                    <Dated
                      text={
                        p.source === 'conversion'
                          ? t('firstEnd', { date: DATE_TOKEN })
                          : t('extendedTo', { date: DATE_TOKEN, count: p.monthsAdded ?? 0 })
                      }
                      date={p.endDate}
                    />
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card padding="md">
            <CardHeader title={t('lettersTitle')} />
            {view.letters.length === 0 ? (
              <p className="text-callout text-text-2">{t('noLetters')}</p>
            ) : (
              <ul>
                {view.letters.map((l) => (
                  <li
                    key={l.id}
                    className="flex items-center gap-3 border-b border-border py-2 last:border-b-0"
                    data-testid="letter-row"
                    data-status={l.status}
                  >
                    <span className="min-w-0 flex-1 text-body">{tl(l.kind)}</span>
                    {l.status === 'ready' ? (
                      <Button
                        size="sm"
                        leading={<ExternalLink aria-hidden="true" />}
                        loading={letter.isPending}
                        onClick={() =>
                          letter.mutate(
                            { letterId: l.id },
                            {
                              onSuccess: (r) => window.open(r.url, '_blank', 'noopener'),
                              onError: fail,
                            },
                          )
                        }
                      >
                        {tl('open')}
                      </Button>
                    ) : (
                      <Badge tone="warning">{tl(`status.${l.status}`)}</Badge>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </Page>
  );
}

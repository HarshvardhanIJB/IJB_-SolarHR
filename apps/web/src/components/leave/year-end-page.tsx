'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  Page,
  PageHeader,
  SkeletonText,
  toast,
} from '@solarhr/ui';
import { useLocale, useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { DecisionButtons, useDecidable } from './decision';
import { STATUS_TONE, formatDay, toDays, useAccess, useErrorText } from './hooks';
import { LeaveSectionNav } from './section-nav';

/**
 * Closing a leave year: the proposal of what carries forward, lapses and is paid out, person by
 * person. HR sends it on; a second person approves, and only then do balances move. Leave people
 * asked to have paid is decided here too.
 */
export function YearEndPage() {
  const t = useTranslations('leave.yearEnd');
  const locale = useLocale();
  const errorText = useErrorText();
  const access = useAccess();
  const utils = trpc.useUtils();
  const waiting = trpc.leave.yearEnd.waiting.useQuery(undefined, { retry: false });
  const runs = trpc.leave.yearEnd.list.useQuery(undefined, {
    enabled: access.yearEnd,
    retry: false,
  });
  const paid = trpc.leave.encashments.list.useQuery(undefined, {
    enabled: access.encashments,
    retry: false,
  });
  const propose = trpc.leave.yearEnd.propose.useMutation();
  const submit = trpc.leave.yearEnd.submit.useMutation();
  const withdraw = trpc.leave.requests.withdrawSentBack.useMutation();
  const decidable = useDecidable('leave.year_end');
  const decidablePaid = useDecidable('leave.encashment');
  const approvals = trpc.approvals.inbox.list.useQuery(
    { entityType: 'leave.encashment' },
    { retry: false, staleTime: 5_000 },
  );
  const refresh = () => utils.leave.invalidate();

  const run = async (work: () => Promise<unknown>, done: string) => {
    try {
      await work();
      await refresh();
      toast({ tone: 'positive', title: done });
    } catch (error) {
      toast({ tone: 'negative', title: errorText(error) });
    }
  };

  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          access.yearEndManage ? (
            <Button
              variant="primary"
              loading={propose.isPending}
              data-testid="propose-year-end"
              onClick={async () => {
                try {
                  const result = await propose.mutateAsync();
                  await refresh();
                  toast({
                    tone: 'positive',
                    title: result.runId ? t('proposed') : t('nothing'),
                  });
                } catch (error) {
                  toast({ tone: 'negative', title: errorText(error) });
                }
              }}
            >
              {t('propose')}
            </Button>
          ) : undefined
        }
        tabs={<LeaveSectionNav inHeader />}
      />
      {runs.isLoadingError && <LoadError query={runs} title={errorText(runs.error)} />}
      {runs.isLoading && <SkeletonText lines={6} />}
      {runs.data?.length === 0 && (
        <EmptyState illustration="done" title={t('emptyTitle')} description={t('emptyText')} />
      )}
      {waiting.isError && <Banner tone="warning" title={errorText(waiting.error)} />}
      {(waiting.data?.length ?? 0) > 0 && (
        <section aria-labelledby="year-end-waiting" className="mb-8" data-testid="year-end-waiting">
          <h2 id="year-end-waiting" className="text-headline">
            {t('waitingTitle')}
          </h2>
          <p className="mb-3 text-callout text-text-2">{t('waitingText')}</p>
          <ul className="flex flex-col divide-y divide-border">
            {(waiting.data ?? []).map((row) => (
              <li
                key={row.request?.id ?? `${row.personId}|${row.typeName}|${row.reason}`}
                className="flex flex-wrap items-center justify-between gap-3 py-2 text-callout"
              >
                <span>
                  {row.request
                    ? t('waitingSentBack', {
                        name: row.personName,
                        type: row.typeName,
                        from: formatDay(row.request.fromDate, locale, 'full'),
                        to: formatDay(row.request.toDate, locale, 'full'),
                      })
                    : t('waitingLine', {
                        name: row.personName,
                        type: row.typeName,
                        reason: t(`waitingReasons.${row.reason as 'leave'}`),
                      })}
                </span>
                {row.request && access.override && (
                  <Button
                    size="sm"
                    loading={withdraw.isPending}
                    onClick={() =>
                      void run(
                        () => withdraw.mutateAsync({ requestId: row.request!.id }),
                        t('withdrawn'),
                      )
                    }
                  >
                    {t('withdraw')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="flex flex-col gap-6">
        {(runs.data ?? []).map((item) => (
          <Card key={item.id} data-testid="year-end-run">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-headline">
                  {t('year', {
                    from: formatDay(item.yearFrom, locale, 'full'),
                    to: formatDay(item.yearTo, locale, 'full'),
                  })}
                </h2>
                <Badge tone={STATUS_TONE[item.status as keyof typeof STATUS_TONE] ?? 'neutral'}>
                  {t(`states.${item.status as 'draft'}`)}
                </Badge>
              </div>
              <div className="flex gap-2">
                {access.yearEndManage && item.status === 'draft' && (
                  <Button
                    variant="primary"
                    loading={submit.isPending}
                    data-testid="submit-year-end"
                    onClick={() =>
                      void run(() => submit.mutateAsync({ runId: item.id }), t('submitted'))
                    }
                  >
                    {t('submit')}
                  </Button>
                )}
                {item.approvalRequestId && decidable.has(item.approvalRequestId) && (
                  <DecisionButtons
                    requestId={item.approvalRequestId}
                    subject={t('year', { from: item.yearFrom, to: item.yearTo })}
                    onDone={() => void refresh()}
                  />
                )}
              </div>
            </div>
            <ul className="mt-4 flex flex-col divide-y divide-border">
              {item.lines.map((line) => (
                <li key={line.id} className="flex flex-col gap-1 py-3 text-callout">
                  <span className="text-body font-medium">
                    {line.personName} · {line.typeName}
                  </span>
                  <span className="text-text-2">
                    {t('line', {
                      closing: toDays(line.closingMilli),
                      carry: toDays(line.carryMilli),
                      lapse: toDays(line.lapseMilli),
                      encash: toDays(line.encashMilli),
                    })}
                  </span>
                  {item.status === 'approved' && !line.posted && (
                    <span className="text-text-2">{t('kept')}</span>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        ))}
      </div>

      {access.encashments && (
        <section aria-labelledby="encashments" className="mt-8">
          <h2 id="encashments" className="mb-3 text-headline">
            {t('paidTitle')}
          </h2>
          {paid.isLoadingError && <LoadError query={paid} title={errorText(paid.error)} />}
          {approvals.isError && <Banner tone="warning" title={errorText(approvals.error)} />}
          {paid.data?.length === 0 && <p className="text-callout text-text-2">{t('paidEmpty')}</p>}
          <ul className="flex flex-col gap-2">
            {(paid.data ?? []).map((row) => {
              const approval = approvals.data?.find((a) => a.entityId === row.id);
              return (
                <li
                  key={row.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-border p-3 text-callout"
                >
                  <span>
                    {t('paidLine', {
                      name: row.personName,
                      type: row.typeName,
                      days: toDays(row.milliDays),
                    })}
                  </span>
                  <span className="flex items-center gap-2">
                    <Badge tone={row.status === 'paid' ? 'positive' : 'neutral'}>
                      {t(`paidStates.${row.status as 'approved'}`)}
                    </Badge>
                    {approval && decidablePaid.has(approval.requestId) && (
                      <DecisionButtons
                        requestId={approval.requestId}
                        subject={row.personName}
                        onDone={() => void refresh()}
                      />
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </Page>
  );
}

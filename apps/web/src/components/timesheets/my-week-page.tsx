'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Page,
  PageHeader,
  Skeleton,
  Textarea,
  toast,
  ConfirmDialog,
} from '@solarhr/ui';
import { formatHours } from '@solarhr/module-timesheets/pure';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { countedMinutes } from './day-summary';
import { dayTotal, toDraft, toInput, type Draft } from './draft';
import { STATUS_TONE, useDayLabel, useErrorText, type WeekView } from './hooks';
import { WeekGrid } from './week-grid';
import { WeekNav } from './week-nav';
import { useAsk } from '../use-ask';

/** The signed-in person's week: fill it, submit it, and later correct it. */
export function MyWeekPage() {
  const t = useTranslations('timesheets.week');
  const errorText = useErrorText();
  const [weekOf, setWeekOf] = useState<string | undefined>(undefined);
  const week = trpc.timesheets.mine.week.useQuery(weekOf ? { weekOf } : {}, {
    retry: false,
    refetchOnWindowFocus: false,
  });
  const notAsked = week.error?.message === 'errors.timesheets.notAsked';
  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <div className="mt-6 flex flex-col gap-4">
        {week.isError && !notAsked && <LoadError query={week} title={errorText(week.error)} />}
        {notAsked ? (
          <EmptyState
            illustration="documents"
            title={t('notAskedTitle')}
            description={t('notAskedText')}
            action={
              weekOf ? (
                <Button onClick={() => setWeekOf(undefined)}>{t('thisWeek')}</Button>
              ) : undefined
            }
          />
        ) : week.isLoadingError ? null : !week.data ? (
          <Skeleton className="h-72" rounded="card" />
        ) : (
          // A new version or status starts a new draft from what the server holds.
          <Week
            key={`${week.data.from}|${week.data.version}|${week.data.status}`}
            week={week.data}
            onGo={setWeekOf}
          />
        )}
      </div>
    </Page>
  );
}

function Week({ week, onGo }: { week: WeekView; onGo: (weekOf: string) => void }) {
  const t = useTranslations('timesheets.week');
  const status = useTranslations('timesheets.status');
  const errors = useTranslations('timesheets.errors');
  const errorText = useErrorText();
  const day = useDayLabel();
  const utils = trpc.useUtils();
  const [draft, setDraft] = useState<Draft>(() => toDraft(week));
  const [problem, setProblem] = useState<string | null>(null);
  const [correcting, setCorrecting] = useState(false);
  const dropping = useAsk<true>();
  const [reason, setReason] = useState('');

  const show = (next: WeekView) => {
    utils.timesheets.mine.week.setData({ weekOf: next.from }, next);
    void utils.timesheets.mine.week.invalidate();
    onGo(next.from);
  };
  const failed = (error: unknown) => setProblem(errorText(error));
  const save = trpc.timesheets.mine.save.useMutation({ onError: failed });
  const submit = trpc.timesheets.mine.submit.useMutation({ onError: failed });
  const correct = trpc.timesheets.mine.correct.useMutation({ onError: failed });
  const discard = trpc.timesheets.mine.discard.useMutation({ onError: failed });
  const busy = save.isPending || submit.isPending || correct.isPending || discard.isPending;

  const store = async (send: boolean) => {
    setProblem(null);
    const input = toInput(draft);
    if (!input) {
      setProblem(errors('hours'));
      return;
    }
    try {
      const saved = await save.mutateAsync({ weekOf: week.from, ...input });
      const result = send ? await submit.mutateAsync({ weekOf: week.from }) : saved;
      toast({ title: send ? t('submitted') : t('saved'), tone: 'positive' });
      show(result);
    } catch {
      // The mutation's own handler has said what went wrong.
    }
  };

  const leftOut = week.days.reduce((sum, d) => sum + d.leftOutMinutes, 0);
  const differing = week.days.filter((d) => d.check === 'more' || d.check === 'less').length;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <WeekNav from={week.from} to={week.to} today={week.today} onGo={onGo} />
        <div className="flex items-center gap-2">
          {week.version > 1 ? (
            <span className="text-caption text-text-2">
              {t('version', { version: week.version })}
            </span>
          ) : null}
          <Badge tone={STATUS_TONE[week.status]!}>
            <span data-testid="week-status">{status(week.status)}</span>
          </Badge>
        </div>
      </div>

      {week.status === 'not_submitted' ? (
        <Banner tone="warning" title={t('closedTitle')}>
          <span data-testid="closed-week">{t('closedText')}</span>
        </Banner>
      ) : null}
      {leftOut > 0 ? (
        <Banner tone="warning" title={t('leftOutText', { hours: formatHours(leftOut) })} />
      ) : null}
      {week.correctionLapsed ? <Banner tone="info" title={t('lapsedText')} /> : null}
      {week.refusedReason ? (
        <Banner tone="negative" title={t('refusedTitle')}>
          {week.refusedReason}
        </Banner>
      ) : null}
      {week.status === 'sent_back' ? (
        <Banner tone="warning" title={t('sentBackTitle')}>
          <span data-testid="sent-back-reason">{week.decisionComment}</span>
        </Banner>
      ) : null}
      {week.status === 'submitted' && week.submittedOn ? (
        <Banner tone="info" title={t('waitingTitle')}>
          {t('waitingText', { date: day.date(week.submittedOn) })}
        </Banner>
      ) : null}
      {week.status === 'rejected' ? (
        <Banner tone="negative" title={t('rejectedTitle')}>
          {week.decisionComment}
        </Banner>
      ) : null}
      {week.status === 'approved' ? (
        <Banner
          tone="positive"
          title={t('approvedTitle')}
          action={
            week.canCorrect ? (
              <Button size="sm" onClick={() => setCorrecting(true)}>
                {t('correct')}
              </Button>
            ) : undefined
          }
        >
          {t('approvedText')}
        </Banner>
      ) : null}
      {week.correctionReason && week.status !== 'approved' ? (
        <Banner
          tone="info"
          title={t('correctionTitle')}
          action={
            (week.status === 'draft' || week.status === 'sent_back') && week.weekId ? (
              <Button size="sm" disabled={busy} onClick={() => dropping.ask(true)}>
                {t('discard')}
              </Button>
            ) : undefined
          }
        >
          {t('correctionText', { reason: week.correctionReason })}
        </Banner>
      ) : null}

      <ConfirmDialog
        open={dropping.asked !== null}
        onOpenChange={dropping.onOpenChange}
        title={t('discardTitle')}
        description={t('discardText')}
        confirmLabel={t('discard')}
        destructive
        onConfirm={() =>
          discard.mutate({ weekId: week.weekId! }, { onSuccess: (next) => show(next) })
        }
      />

      <WeekGrid week={week} draft={draft} onChange={week.canEdit ? setDraft : undefined} />

      <p className="text-callout" data-testid="week-total">
        {t('total')}:{' '}
        <strong>
          {formatHours(
            week.days.reduce((sum, d) => sum + countedMinutes(d, dayTotal(draft, d.date)), 0),
          )}
        </strong>
      </p>
      {differing > 0 ? (
        <Banner
          tone="warning"
          title={t('differs', { count: differing, tolerance: formatHours(week.toleranceMinutes) })}
        />
      ) : null}
      {problem ? <Banner tone="negative" title={problem} /> : null}
      {week.canEdit ? (
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            disabled={busy}
            loading={save.isPending && !submit.isPending}
            onClick={() => void store(false)}
          >
            {t('save')}
          </Button>
          <Button
            variant="primary"
            disabled={busy}
            loading={submit.isPending}
            onClick={() => void store(true)}
          >
            {t('submit')}
          </Button>
        </div>
      ) : null}

      {week.history.length > 1 ? (
        <Card padding="md" className="flex flex-col gap-1">
          <h2 className="text-headline">{t('history')}</h2>
          {week.history.map((h) => (
            <p key={h.version} className="text-callout text-text-2">
              {t('historyLine', {
                version: h.version,
                status: status(h.status as never),
                hours: formatHours(h.totalMinutes),
              })}
            </p>
          ))}
        </Card>
      ) : null}

      <Dialog open={correcting} onOpenChange={setCorrecting}>
        <DialogContent
          title={t('correctTitle')}
          description={t('correctDescription')}
          footer={
            <>
              <Button onClick={() => setCorrecting(false)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                loading={correct.isPending}
                onClick={() =>
                  correct.mutate(
                    { weekId: week.weekId!, reason },
                    {
                      onSuccess: (next) => {
                        setCorrecting(false);
                        show(next);
                      },
                    },
                  )
                }
              >
                {t('startCorrection')}
              </Button>
            </>
          }
        >
          <Field label={t('reason')} error={correcting && problem ? problem : undefined}>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
          </Field>
        </DialogContent>
      </Dialog>
    </>
  );
}

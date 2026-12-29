'use client';

import {
  Badge,
  Button,
  Card,
  CardHeader,
  DatePicker,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { extraWorkState } from './extra-work-state';
import { ProposeWork } from './propose-work';
import { RestDays } from './rest-days-card';
import { formatDay, formatMinutes, useAccess, useClock, useErrorText } from './hooks';
import { AttendanceSectionNav } from './section-nav';

type Kind = 'overtime' | 'off_day';

/** The date so many days before a date (both YYYY-MM-DD). */
const daysBefore = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

/**
 * Asking before extra work: overtime on a working day, or duty on a weekly off or holiday. The
 * reporting manager approves it before the work; one asked after the work began also goes to HR.
 */
export function ExtraWorkPage() {
  const t = useTranslations('attendance.extraWork');
  const locale = useLocale();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const clock = useClock();
  const access = useAccess();
  // Requests are one's own: asked for only by those who punch.
  const mine = trpc.attendance.duty.mine.useQuery(undefined, {
    retry: false,
    enabled: access.punch,
  });
  const unapproved = trpc.attendance.duty.unapproved.useQuery(
    { from: clock.today ? daysBefore(clock.today, 60) : '', to: clock.today ?? '' },
    { enabled: Boolean(clock.today) && access.record, retry: false },
  );
  const [workDate, setWorkDate] = useState<string | null>(null);
  const [kind, setKind] = useState<Kind>('off_day');
  const [hours, setHours] = useState('');
  const [reason, setReason] = useState('');
  const ask = trpc.attendance.duty.request.useMutation({
    onSuccess: () => {
      toast({ title: t('sent'), tone: 'positive' });
      setReason('');
      setHours('');
      void utils.attendance.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const answer = trpc.attendance.duty.answer.useMutation({
    onSuccess: (_result, input) => {
      toast({ title: t(input.accept ? 'accepted' : 'declined'), tone: 'positive' });
      void utils.attendance.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const minutes = Math.round(Number(hours) * 60);
  const minimum = trpc.attendance.duty.minimum.useQuery(
    { date: workDate ?? '' },
    { enabled: access.punch && kind === 'overtime' && workDate !== null, retry: false },
  );
  const least = kind === 'overtime' ? (minimum.data?.minutes ?? 0) : 0;
  const underMinimum = minutes > 0 && minutes < least;
  const ready = workDate !== null && minutes >= 1 && minutes <= 1440 && reason.trim().length >= 3;
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<AttendanceSectionNav inHeader />}
      />
      {access.punch && (
        <Card>
          <CardHeader title={t('askTitle')} subtitle={t('askNote')} />
          <form
            className="flex flex-col gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (ready)
                ask.mutate({ workDate, kind, plannedMinutes: minutes, reason: reason.trim() });
            }}
          >
            <Field label={t('kind')}>
              <Select
                aria-label={t('kind')}
                value={kind}
                onValueChange={(v) => setKind(v as Kind)}
                options={(['off_day', 'overtime'] as const).map((v) => ({ value: v, label: t(v) }))}
              />
            </Field>
            <Field label={t('date')}>
              <DatePicker value={workDate} onValueChange={setWorkDate} />
            </Field>
            <Field label={t('hours')}>
              <Input
                inputMode="decimal"
                value={hours}
                onChange={(e) => setHours(e.target.value.replace(/[^0-9.]/g, ''))}
                aria-label={t('hours')}
              />
            </Field>
            {underMinimum && (
              <p className="text-callout text-text-2" data-testid="under-minimum">
                {t('underMinimum', { minutes: least })}
              </p>
            )}
            <Field label={t('reason')}>
              <Input
                value={reason}
                maxLength={1000}
                onChange={(e) => setReason(e.target.value)}
                aria-label={t('reason')}
              />
            </Field>
            <div>
              <Button variant="primary" type="submit" disabled={!ready} loading={ask.isPending}>
                {t('ask')}
              </Button>
            </div>
          </form>
        </Card>
      )}
      {access.punch && <ProposeWork />}
      {access.dutyClose && <SentBack />}
      {access.restRead && <RestDays mayRecord={access.restRecord} />}
      {clock.failed && <LoadError query={clock} title={errorText(clock.error)} />}
      {unapproved.isLoadingError && (
        <LoadError query={unapproved} title={errorText(unapproved.error)} />
      )}
      {access.record && !clock.failed && unapproved.isPending && (
        <Skeleton className="mt-6 h-24" rounded="card" />
      )}
      {unapproved.data && unapproved.data.items.length + Number(unapproved.data.truncated) > 0 && (
        <Card className="mt-6">
          <CardHeader title={t('unapprovedTitle')} subtitle={t('unapprovedNote')} />
          {unapproved.data.truncated && (
            <p className="mb-2 text-callout text-text-2" data-testid="unapproved-truncated">
              {t('unapprovedTruncated')}
            </p>
          )}
          <ul className="flex flex-col divide-y divide-border" data-testid="unapproved-work">
            {unapproved.data.items.map((work) => (
              <li
                key={`${work.personId}:${work.date}:${work.kind}`}
                className="flex flex-wrap items-center gap-2 py-3"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-body">{work.name}</span>
                  <span className="block text-callout text-text-2">
                    {formatDay(work.date, locale)} · {t(work.kind)} · {formatMinutes(work.minutes)}
                    {work.week
                      ? ` · ${t('weekTotal', { total: formatMinutes(work.week.workedMinutes) })}`
                      : ''}
                  </span>
                </span>
                {work.week?.pastStatutory && <Badge tone="negative">{t('pastStatutory')}</Badge>}
                <Badge tone="warning">
                  {work.why
                    ? t(`unapprovedWhy.${work.why}`)
                    : t(work.beyondApproved ? 'beyondApproved' : 'notApproved')}
                </Badge>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <div className="mt-6">
        {mine.isLoadingError && <LoadError query={mine} title={errorText(mine.error)} />}
        {access.punch && mine.isLoading && <Skeleton className="h-32" rounded="card" />}
        {mine.data && mine.data.length === 0 && (
          <EmptyState illustration="inbox" title={t('emptyTitle')} description={t('emptyText')} />
        )}
        {mine.data && mine.data.length > 0 && (
          <ul className="flex flex-col divide-y divide-border" data-testid="extra-work">
            {mine.data.map((request) => (
              <li key={request.id} className="flex flex-wrap items-center gap-2 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block text-body">
                    {formatDay(request.workDate, locale)} · {t(request.kind as Kind)}
                  </span>
                  <span className="block text-callout text-text-2">{request.reason}</span>
                </span>
                {request.late && <Badge tone="warning">{t('late')}</Badge>}
                <RequestState request={request} />
                {request.status === 'proposed' && (
                  <span className="flex w-full flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 text-callout text-text-2">
                      {t('proposedByManager', {
                        hours: formatMinutes(request.plannedMinutes),
                      })}
                    </span>
                    <Button
                      variant="primary"
                      disabled={answer.isPending}
                      onClick={() => answer.mutate({ id: request.id, accept: true })}
                    >
                      {t('accept')}
                    </Button>
                    <Button
                      disabled={answer.isPending}
                      onClick={() => answer.mutate({ id: request.id, accept: false })}
                    >
                      {t('decline')}
                    </Button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Page>
  );
}

/** Where a request stands. "Approved" is said only of one the work can rest on. */
function RequestState({
  request,
}: {
  request: {
    status: string;
    waitingFor: 'manager' | 'hr' | null;
    counts: boolean;
    askedBy: string;
    consentAt: Date | string | null;
  };
}) {
  const t = useTranslations('attendance.extraWork');
  const state = extraWorkState(request);
  if (state === 'approvedNotCounting')
    return <Badge tone="warning">{t('approvedNotCounting')}</Badge>;
  if (state === 'waitingHr') return <Badge tone="neutral">{t('waitingHr')}</Badge>;
  if (state === 'lapsed') return <Badge tone="neutral">{t('status.lapsed')}</Badge>;
  return (
    <Badge tone={request.status === 'approved' ? 'positive' : 'neutral'}>
      {t(`status.${request.status as 'pending'}`)}
    </Badge>
  );
}

/** For HR: requests sent back and never asked again, each closed with its reason. */
function SentBack() {
  const t = useTranslations('attendance.extraWork');
  const locale = useLocale();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const list = trpc.attendance.duty.sentBack.useQuery(undefined, { retry: false });
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const close = trpc.attendance.duty.closeSentBack.useMutation({
    onSuccess: () => {
      toast({ title: t('closed'), tone: 'positive' });
      void utils.attendance.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  // A failed refresh is said above what is already loaded, which stays.
  const error = list.isError && <LoadError query={list} title={errorText(list.error)} />;
  if (!list.data || list.data.length === 0) return <>{error}</>;
  return (
    <Card className="mt-6">
      {error}
      <CardHeader title={t('sentBackTitle')} subtitle={t('sentBackNote')} />
      <ul className="flex flex-col divide-y divide-border" data-testid="sent-back">
        {list.data.map((request) => {
          const reason = reasons[request.id] ?? '';
          return (
            <li key={request.id} className="flex flex-col gap-2 py-3">
              <span className="block text-body">{request.name}</span>
              <span className="block text-callout text-text-2">
                {formatDay(request.workDate, locale)} · {t(request.kind)} · {request.reason}
              </span>
              <Field label={t('closeReason')}>
                <Input
                  aria-label={t('closeReason')}
                  value={reason}
                  maxLength={500}
                  onChange={(e) => setReasons({ ...reasons, [request.id]: e.target.value })}
                />
              </Field>
              <div>
                <Button
                  disabled={reason.trim().length < 3}
                  loading={close.isPending}
                  onClick={() => close.mutate({ id: request.id, reason: reason.trim() })}
                >
                  {t('closeRequest')}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

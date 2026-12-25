'use client';

import {
  Avatar,
  Badge,
  Button,
  Field,
  Sheet,
  SheetContent,
  Skeleton,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { formatClock, STATUS_TONE, useClock } from '../attendance/hooks';
import { LoadError } from '../load-error';
import { formatDay, formatMinutes, MEMBER_TONE, useErrorText } from './hooks';

/** The days of one person in the period, with what is unresolved on each, and a way to send them back. */
export function PersonDaysSheet({
  periodId,
  personId,
  canSendBack,
  onClose,
}: {
  periodId: string;
  personId: string;
  canSendBack: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('periodClose.days');
  const ts = useTranslations('attendance.day.status');
  const tf = useTranslations('attendance.day.flag');
  const tv = useTranslations('periodClose.verification');
  const locale = useLocale();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const data = trpc.periodClose.team.days.useQuery({ periodId, personId }, { retry: false });
  const { timeZone: zone } = useClock();
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState('');
  const send = trpc.periodClose.team.sendBack.useMutation({
    onSuccess: () => {
      toast({ title: tv('sentBackToast'), tone: 'positive' });
      setSending(false);
      setNote('');
      void utils.periodClose.team.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const person = data.data?.person;
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        width="lg"
        title={person?.fullName ?? t('title')}
        description={
          person ? [person.employeeCode, person.title].filter(Boolean).join(' · ') : undefined
        }
        footer={
          canSendBack && data.data ? (
            sending ? (
              <>
                <Button onClick={() => setSending(false)}>{t('cancel')}</Button>
                <Button
                  variant="primary"
                  loading={send.isPending}
                  disabled={note.trim().length < 5}
                  onClick={() => send.mutate({ periodId, personId, note: note.trim() })}
                >
                  {t('sendBackConfirm')}
                </Button>
              </>
            ) : (
              <Button onClick={() => setSending(true)}>{t('sendBack')}</Button>
            )
          ) : undefined
        }
      >
        {data.isLoading && <Skeleton className="h-64" rounded="card" />}
        {data.isError && <LoadError query={data} title={errorText(data.error)} />}
        {data.data && (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
              {person && <Avatar name={person.fullName} size="lg" decorative />}
              <Badge tone={MEMBER_TONE[data.data.state]}>{tv(`member.${data.data.state}`)}</Badge>
              <span className="num text-callout text-text-2">
                {t('counts', {
                  present: data.data.summary.present,
                  leave: data.data.summary.leaveDays,
                  absent: data.data.summary.absent,
                  half: data.data.summary.halfDays,
                })}
              </span>
            </div>
            {sending && (
              <Field label={t('sendBackLabel')} hint={t('sendBackHint')}>
                <Textarea
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  rows={3}
                  maxLength={500}
                />
              </Field>
            )}
            {/* Focusable, so the keyboard can scroll the sheet when nothing in it takes focus. */}
            <div
              role="region"
              aria-label={t('listLabel')}
              tabIndex={0}
              className="rounded-card outline-none focus-visible:ring-3 focus-visible:ring-accent"
            >
              <ul
                className="divide-y divide-border rounded-card border border-border bg-surface"
                data-testid="person-days"
              >
                {data.data.days.map((day) => (
                  <li
                    key={day.date}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-callout"
                    data-testid="person-day"
                    data-date={day.date}
                  >
                    <span className="num w-24 shrink-0 text-text-2">
                      {formatDay(day.date, locale)}
                    </span>
                    <span className="w-24 shrink-0">
                      <Badge
                        tone={STATUS_TONE[day.status as keyof typeof STATUS_TONE] ?? 'neutral'}
                      >
                        {day.code ? `${day.code.code} · ${day.code.name}` : ts(day.status as never)}
                      </Badge>
                    </span>
                    <span className="num min-w-24 text-text-2">
                      {day.firstInAt && day.lastOutAt
                        ? `${formatClock(day.firstInAt, zone)} – ${formatClock(day.lastOutAt, zone)}`
                        : (day.holidayLabel ?? '')}
                    </span>
                    <span className="num text-text-2">
                      {day.workedMinutes > 0 ? formatMinutes(day.workedMinutes) : ''}
                    </span>
                    <span className="flex flex-wrap gap-1">
                      {day.flags
                        .filter((f) => tf.has(f as never))
                        .slice(0, 3)
                        .map((f) => (
                          <Badge key={f} tone="neutral" icon={false}>
                            {tf(f as never)}
                          </Badge>
                        ))}
                      {day.lopMilli > 0 && <Badge tone="warning">{t('lossOfPay')}</Badge>}
                      {day.issues.map((i) => (
                        <Badge key={`${i.kind}-${i.refId ?? ''}`} tone="negative">
                          {t(`issue.${i.kind}`)}
                        </Badge>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

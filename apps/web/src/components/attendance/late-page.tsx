'use client';

import {
  Avatar,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Field,
  IconButton,
  Page,
  PageHeader,
  Sheet,
  SheetContent,
  Skeleton,
  Textarea,
  addMonths,
  monthLabel,
  toast,
} from '@solarhr/ui';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import {
  formatClock,
  formatDay,
  useAccess,
  useClock,
  useErrorText,
  useFocusReturn,
  monthOf,
} from './hooks';
import type { RouterOutputs } from './hooks';
import { AttendanceSectionNav } from './section-nav';

type PersonMonth = RouterOutputs['lateArrivals']['review']['people'][number];
type Deduction = PersonMonth['deductions'][number];

const STATE_TONE = {
  within_allowance: 'neutral',
  counted: 'warning',
  triggered: 'negative',
  not_counted: 'accent',
} as const;

const days = (milli: number) => milli / 1000;

/** Late arrivals by person for a month: what was allowed, what counted and what each group costs. */
export function LatePage() {
  const t = useTranslations('attendance.lateReview');
  const locale = useLocale();
  const clock = useClock();
  const access = useAccess();
  const errorText = useErrorText();
  const [picked, setPicked] = useState<string | null>(null);
  const month = picked ?? (clock.today ? monthOf(clock.today) : null);
  const review = trpc.lateArrivals.review.useQuery(
    { month: month ?? '2000-01' },
    { enabled: month !== null, retry: false },
  );
  const step = (by: number) => month && setPicked(monthOf(addMonths(`${month}-01`, by)));
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<AttendanceSectionNav inHeader />}
      />
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <IconButton
          size="sm"
          label={t('previous')}
          icon={<ChevronLeft />}
          disabled={month === null}
          onClick={() => step(-1)}
        />
        <h2 className="text-headline" aria-live="polite">
          {month ? monthLabel(`${month}-01`, locale) : ''}
        </h2>
        <IconButton
          size="sm"
          label={t('next')}
          icon={<ChevronRight />}
          disabled={month === null}
          onClick={() => step(1)}
        />
        {access.rules && (
          <Link
            href="/staff/settings/rules/attendance_late_policy"
            className="ml-auto text-callout text-accent-ink underline-offset-2 hover:underline"
          >
            {t('editRule')}
          </Link>
        )}
      </div>
      {review.isLoading && <Skeleton className="h-64" rounded="card" />}
      {review.isError && <LoadError query={review} title={errorText(review.error)} />}
      {review.data && review.data.people.length === 0 && (
        <EmptyState illustration="people" title={t('emptyTitle')} description={t('emptyText')} />
      )}
      {review.data?.canDecide && <ConfirmAll review={review.data} />}
      {review.data && review.data.people.length > 0 && (
        <ul className="flex flex-col gap-4" data-testid="late-people">
          {review.data.people.map((person) => (
            <PersonCard
              key={person.personId}
              person={person}
              month={review.data.month}
              canDecide={review.data.canDecide}
              canReverse={review.data.canReverse}
            />
          ))}
        </ul>
      )}
    </Page>
  );
}

/** Confirms every deduction of the month that can be confirmed, in one go. */
function ConfirmAll({ review }: { review: RouterOutputs['lateArrivals']['review'] }) {
  const t = useTranslations('attendance.lateReview');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [asking, setAsking] = useState(false);
  const decisions = review.people.flatMap((person) =>
    person.deductions
      .filter((d) => d.status === 'proposed' && d.blocked === null)
      .map((d) => ({ personId: person.personId, month: review.month, ordinal: d.ordinal })),
  );
  const confirm = trpc.lateArrivals.confirmMany.useMutation({
    onSuccess: (outcome) => {
      const left = outcome.filter((x) => x.refused !== null).length;
      toast({
        title: t('confirmedMany', { done: outcome.length - left, left }),
        tone: left ? 'negative' : 'positive',
      });
      void utils.lateArrivals.review.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  if (decisions.length < 2) return null;
  return (
    <div className="mb-4">
      <Button loading={confirm.isPending} onClick={() => setAsking(true)} data-testid="confirm-all">
        {t('confirmAll', { count: decisions.length })}
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('confirmAll', { count: decisions.length })}
        description={t('confirmAllText')}
        confirmLabel={t('confirm')}
        onConfirm={() => confirm.mutate({ decisions })}
      />
    </div>
  );
}

function PersonCard({
  person,
  month,
  canDecide,
  canReverse,
}: {
  person: PersonMonth;
  month: string;
  canDecide: boolean;
  canReverse: boolean;
}) {
  const t = useTranslations('attendance.lateReview');
  const locale = useLocale();
  const clock = useClock();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [dismissing, setDismissing] = useState<number | null>(null);
  const [reversing, setReversing] = useState<number | null>(null);
  const done = (title: string) => () => {
    toast({ title, tone: 'positive' });
    setDismissing(null);
    setReversing(null);
    void utils.lateArrivals.review.invalidate();
  };
  const failed = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const confirm = trpc.lateArrivals.confirm.useMutation({
    onSuccess: done(t('confirmed')),
    onError: failed,
  });
  const dismiss = trpc.lateArrivals.dismiss.useMutation({
    onSuccess: done(t('dismissed')),
    onError: failed,
  });
  const reverse = trpc.lateArrivals.reverse.useMutation({
    onSuccess: done(t('reversed')),
    onError: failed,
  });
  const listed = (dates: readonly string[]) => dates.map((x) => formatDay(x, locale)).join(', ');
  // An error code, `errors.<module>.<name>`, in the words of that module.
  const words = useTranslations();
  const refusalWords = (code: string) => {
    const [, module, name] = code.split('.');
    const key = `${module}.errors.${name}`;
    return words.has(key as never) ? words(key as never) : words('attendance.errors.generic');
  };
  const counted = person.arrivals.filter((a) => a.state !== 'not_counted').length;
  const split = (d: Deduction) =>
    [
      d.leaveMilli > 0
        ? t('fromLeave', { days: days(d.leaveMilli), type: d.leaveTypeCode ?? '' })
        : null,
      d.lopMilli > 0 ? t('asLossOfPay', { days: days(d.lopMilli) }) : null,
    ]
      .filter(Boolean)
      .join(' · ');
  const deduction = (d: Deduction) => (
    <li
      key={`${d.ordinal}-${d.status}`}
      className="flex flex-col gap-2 rounded-card border border-border p-3"
      data-testid="late-deduction"
      data-status={d.status}
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 basis-56 text-callout">
          <span className="font-medium">
            {t('deduction', { days: days(d.milliDays), date: formatDay(d.date, locale) })}
          </span>
          <span className="block text-text-2">
            {t('because', { dates: listed(d.arrivalDates) })}
          </span>
          <span className="block text-text-2">{split(d)}</span>
          {d.reason && <span className="block text-text-2">{d.reason}</span>}
        </p>
        <Badge
          tone={
            d.status === 'confirmed' ? 'positive' : d.status === 'proposed' ? 'warning' : 'neutral'
          }
        >
          {t(`status.${d.status}`)}
        </Badge>
        {d.status === 'confirmed' && d.leaveStatus === 'pending' && (
          <Badge tone="warning">{t('leaveWaiting')}</Badge>
        )}
        {d.status === 'reversed' && d.giveBackStatus === 'pending' && (
          <Badge tone="warning">{t('giveBackWaiting')}</Badge>
        )}
        {d.needsReview.length > 0 && <Badge tone="negative">{t('needsReview')}</Badge>}
      </div>
      {d.status === 'confirmed' && d.lopMilli > 0 && !d.lopRecorded && !d.lopRefusal && (
        <p className="text-callout text-text-2">{t('lopWaiting')}</p>
      )}
      {d.status === 'confirmed' && d.lopRefusal && (
        <p className="text-callout text-warning-ink" data-testid="lop-refused">
          {t('lopRefused', { reason: refusalWords(d.lopRefusal) })}
        </p>
      )}
      {d.needsReview.length > 0 && (
        <ul className="text-callout text-warning-ink" data-testid="deduction-changes">
          {d.needsReview.map((change) => (
            <li key={change.kind}>{t(`change.${change.kind}`, { dates: listed(change.dates) })}</li>
          ))}
        </ul>
      )}
      {d.status === 'confirmed' && canReverse && d.leaveStatus !== 'pending' && (
        <div>
          <Button size="sm" onClick={() => setReversing(d.ordinal)} data-testid="reverse-deduction">
            {t('reverse')}
          </Button>
        </div>
      )}
      {d.status === 'proposed' && d.blocked && (
        <p className="text-callout text-warning-ink">{t(`blocked.${d.blocked}`)}</p>
      )}
      {d.status === 'proposed' && canDecide && d.blocked !== 'own' && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            size="sm"
            disabled={d.blocked !== null}
            loading={confirm.isPending && confirm.variables?.ordinal === d.ordinal}
            onClick={() => confirm.mutate({ personId: person.personId, month, ordinal: d.ordinal })}
            data-testid="confirm-deduction"
          >
            {t('confirm')}
          </Button>
          <Button
            size="sm"
            onClick={() => setDismissing(d.ordinal)}
            data-testid="dismiss-deduction"
          >
            {t('dismiss')}
          </Button>
        </div>
      )}
    </li>
  );
  return (
    <Card as="li" padding="md" data-testid="late-person">
      <div className="flex flex-wrap items-center gap-3">
        <Avatar name={person.personName} decorative />
        <div className="min-w-0 flex-1 basis-48">
          <h3 className="text-headline">{person.personName}</h3>
          <p className="text-caption text-text-2">{person.employeeCode ?? ''}</p>
        </div>
        {person.rule && (
          <p className="text-callout text-text-2">
            {t('summary', {
              count: counted,
              allowance: person.rule.allowance,
              every: person.rule.every,
              days: days(person.rule.deductionMilli),
            })}
          </p>
        )}
      </div>
      <p className="mt-2 text-caption text-text-2">
        {person.rule ? t(`counting.${person.rule.counting}`) : t('ruleOff')}
      </p>
      <ul className="mt-3 divide-y divide-border">
        {person.arrivals.map((a) => (
          <li
            key={`${a.date}-${a.kind}`}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-callout"
            data-testid="late-arrival"
            data-date={a.date}
            data-state={a.state}
          >
            <span className="num w-28 shrink-0">{formatDay(a.date, locale)}</span>
            <span className="num w-40 shrink-0 text-text-2">
              {a.kind === 'late'
                ? t('arrived', {
                    time: a.firstInAt ? formatClock(a.firstInAt, clock.timeZone) : '—',
                    minutes: a.minutes,
                  })
                : t('left', {
                    time: a.lastOutAt ? formatClock(a.lastOutAt, clock.timeZone) : '—',
                    minutes: a.minutes,
                  })}
            </span>
            <Badge tone={STATE_TONE[a.state]}>{t(`state.${a.state}`)}</Badge>
            {a.reason && (
              <span className="text-caption text-text-2">{t(`reason.${a.reason}`)}</span>
            )}
            {a.correctionPending && <Badge tone="warning">{t('correctionPending')}</Badge>}
          </li>
        ))}
      </ul>
      {person.deductions.length > 0 && (
        <ul className="mt-3 flex flex-col gap-2">{person.deductions.map(deduction)}</ul>
      )}
      {person.ruleChanged && <p className="mt-2 text-caption text-text-2">{t('ruleChanged')}</p>}
      {reversing !== null && (
        <ReasonSheet
          title={t('reverseTitle')}
          description={person.personName}
          intro={t('reverseText')}
          label={t('reverseReason')}
          action={t('reverse')}
          testId="reverse-confirm"
          pending={reverse.isPending}
          onClose={() => setReversing(null)}
          onSubmit={(reason) =>
            reverse.mutate({
              personId: person.personId,
              month,
              ordinal: reversing,
              reason,
            })
          }
        />
      )}
      {dismissing !== null && (
        <ReasonSheet
          title={t('dismissTitle')}
          description={person.personName}
          label={t('dismissReason')}
          action={t('dismiss')}
          testId="dismiss-confirm"
          pending={dismiss.isPending}
          onClose={() => setDismissing(null)}
          onSubmit={(reason) =>
            dismiss.mutate({
              personId: person.personId,
              month,
              ordinal: dismissing,
              reason,
            })
          }
        />
      )}
    </Card>
  );
}

/** Asks why before a deduction is set aside or given back; focus goes back to what opened it. */
function ReasonSheet({
  title,
  description,
  intro,
  label,
  action,
  testId,
  pending,
  onSubmit,
  onClose,
}: {
  title: string;
  description: string;
  intro?: string;
  label: string;
  action: string;
  testId: string;
  pending: boolean;
  onSubmit: (reason: string) => void;
  onClose: () => void;
}) {
  const t = useTranslations('attendance.lateReview');
  const returnFocus = useFocusReturn();
  const [reason, setReason] = useState('');
  const close = () => {
    onClose();
    returnFocus();
  };
  return (
    <Sheet open onOpenChange={(open) => !open && close()}>
      <SheetContent
        title={title}
        description={description}
        footer={
          <>
            <Button onClick={close}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={pending}
              disabled={reason.trim().length < 5}
              onClick={() => onSubmit(reason.trim())}
              data-testid={testId}
            >
              {action}
            </Button>
          </>
        }
      >
        {intro && <p className="mb-3 text-callout text-text-2">{intro}</p>}
        <Field label={label}>
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            maxLength={500}
          />
        </Field>
      </SheetContent>
    </Sheet>
  );
}

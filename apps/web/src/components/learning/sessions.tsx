'use client';

import {
  Badge,
  Button,
  Card,
  Combobox,
  DatePicker,
  DescriptionList,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  PageSkeleton,
  SegmentedControl,
  Select,
  Sheet,
  SheetContent,
  Textarea,
  toast,
  ConfirmDialog,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useCan } from '../org/hooks';
import { useOrgToday } from '../org-today';
import { LoadError } from '../load-error';
import { dayFirst, useErrorText, useRefresh, type SessionDetail } from './hooks';
import { ErrorBanner, Note, Section, SessionCard } from './parts';
import { useAsk } from '../use-ask';

function shift(date: string, months: number): string {
  const [y, m] = date.split('-').map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}-01`;
}

function SessionSheet({
  open,
  onOpenChange,
  detail,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  detail: SessionDetail | null;
}) {
  const t = useTranslations('learning.session');
  const errorText = useErrorText();
  const refresh = useRefresh();
  const router = useRouter();
  const trainings = trpc.learning.catalogue.trainings.useQuery(undefined, { enabled: open });
  const trainers = trpc.learning.sessions.trainers.useQuery(undefined, { enabled: open });
  const [trainingId, setTrainingId] = useState('');
  const [mode, setMode] = useState<'classroom' | 'online'>('classroom');
  const today = useOrgToday();
  const [date, setDate] = useState<string | null>(null);
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [trainer, setTrainer] = useState<string | null>(null);
  const [trainerName, setTrainerName] = useState('');
  const [place, setPlace] = useState('');
  const [link, setLink] = useState('');
  const [seats, setSeats] = useState('20');
  const save = trpc.learning.sessions.save.useMutation({
    onSuccess: (made) => {
      void refresh();
      toast({ tone: 'positive', title: t('saved') });
      onOpenChange(false);
      if (!detail) router.push(`/staff/learning/sessions/${made.id}`);
    },
  });
  const { reset } = save;
  useEffect(() => {
    if (!open) return;
    setTrainingId(detail?.session.trainingId ?? '');
    setMode(detail?.session.mode ?? 'classroom');
    setDate(detail?.session.date ?? null);
    setStartTime(detail?.session.startTime ?? '');
    setEndTime(detail?.session.endTime ?? '');
    setTrainer(detail?.trainerPersonId ?? null);
    setTrainerName(detail && !detail.trainerPersonId ? detail.session.trainer : '');
    setPlace(detail?.session.place ?? '');
    setLink(detail?.session.link ?? '');
    setSeats(String(detail?.session.seats ?? 20));
    reset();
  }, [open, detail, reset]);
  const valid =
    trainingId !== '' &&
    date !== null &&
    startTime !== '' &&
    endTime > startTime &&
    (trainer !== null || trainerName.trim() !== '') &&
    (mode === 'classroom' ? place.trim() !== '' : link.trim() !== '') &&
    Number(seats) >= 1;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title={detail ? t('editTitle') : t('newTitle')}
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              type="submit"
              form="session-form"
              loading={save.isPending}
              disabled={!valid}
              data-testid="session-save"
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <form
          id="session-form"
          data-testid="session-sheet"
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid)
              save.mutate({
                ...(detail ? { id: detail.session.id } : {}),
                trainingId,
                mode,
                startsLocal: `${date}T${startTime}`,
                endsLocal: `${date}T${endTime}`,
                trainerPersonId: trainer,
                trainerName: trainerName.trim(),
                place: place.trim(),
                link: link.trim(),
                seats: Number(seats),
              });
          }}
        >
          <Field label={t('training')} required>
            <Select
              aria-label={t('training')}
              placeholder={t('choose')}
              value={trainingId}
              onValueChange={setTrainingId}
              options={(trainings.data ?? [])
                .filter((x) => x.active)
                .map((x) => ({ value: x.id, label: x.name }))}
            />
          </Field>
          <SegmentedControl
            aria-label={t('mode')}
            value={mode}
            onValueChange={setMode}
            options={[
              { value: 'classroom', label: t('classroom') },
              { value: 'online', label: t('online') },
            ]}
          />
          <Field label={t('date')} required>
            <DatePicker aria-label={t('date')} value={date} onValueChange={setDate} today={today} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('starts')} required>
              <Input
                type="time"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                data-testid="session-starts"
              />
            </Field>
            <Field label={t('ends')} required>
              <Input
                type="time"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                data-testid="session-ends"
              />
            </Field>
          </div>
          <Field label={t('trainer')}>
            <Combobox
              aria-label={t('trainer')}
              placeholder={t('choose')}
              value={trainer}
              onValueChange={setTrainer}
              options={(trainers.data ?? []).map((x) => ({ value: x.id, label: x.name }))}
            />
          </Field>
          {trainer === null && (
            <Field label={t('outsideTrainer')}>
              <Input
                value={trainerName}
                maxLength={200}
                onChange={(e) => setTrainerName(e.target.value)}
              />
            </Field>
          )}
          {mode === 'classroom' ? (
            <Field label={t('place')} required>
              <Input
                value={place}
                maxLength={200}
                onChange={(e) => setPlace(e.target.value)}
                data-testid="session-place"
              />
            </Field>
          ) : (
            <Field label={t('link')} required hint={t('linkHint')}>
              <Input
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                value={link}
                maxLength={500}
                onChange={(e) => setLink(e.target.value)}
              />
            </Field>
          )}
          <Field label={t('seatsLabel')} required>
            <Input
              inputMode="numeric"
              value={seats}
              onChange={(e) => setSeats(e.target.value)}
              data-testid="session-seats"
            />
          </Field>
          {save.isError && <ErrorBanner text={errorText(save.error)} testId="session-error" />}
        </form>
      </SheetContent>
    </Sheet>
  );
}

/** The training calendar, three months at a time. */
export function CalendarPage() {
  const t = useTranslations('learning.calendar');
  const today = useOrgToday();
  const { can } = useCan();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const to = shift(from, 3);
  const [open, setOpen] = useState(false);
  const sessions = trpc.learning.sessions.list.useQuery({ from, to }, { retry: false });
  const months = new Map<string, NonNullable<typeof sessions.data>>();
  for (const row of sessions.data ?? []) {
    const key = row.date.slice(0, 7);
    months.set(key, [...(months.get(key) ?? []), row]);
  }
  return (
    <Page width="reading">
      <div data-testid="calendar-page">
        <PageHeader
          title={t('title')}
          subtitle={t('range', { from: dayFirst(from), to: dayFirst(to) })}
          back={{ href: '/staff/learning', label: t('back') }}
          {...(can('learning.session.manage')
            ? {
                actions: (
                  <Button
                    variant="primary"
                    leading={<Plus />}
                    onClick={() => setOpen(true)}
                    data-testid="new-session"
                  >
                    {t('newSession')}
                  </Button>
                ),
              }
            : {})}
        />
        <div className="mb-6 flex gap-2">
          <Button onClick={() => setFrom(shift(from, -3))}>{t('earlier')}</Button>
          <Button onClick={() => setFrom(shift(from, 3))}>{t('later')}</Button>
        </div>
        {sessions.isError && !sessions.data ? (
          <LoadError query={sessions} />
        ) : sessions.isLoading ? (
          <Note>{t('loading')}</Note>
        ) : months.size === 0 ? (
          <EmptyState
            illustration="calendar"
            title={t('emptyTitle')}
            description={t('emptyText')}
          />
        ) : (
          [...months].map(([month, rows]) => (
            <Section key={month} title={dayFirst(`${month}-01`).replace(/^1 /, '')}>
              <ul className="flex flex-col gap-3">
                {rows.map((row) => (
                  <SessionCard key={row.id} session={row} />
                ))}
              </ul>
            </Section>
          ))
        )}
      </div>
      <SessionSheet open={open} onOpenChange={setOpen} detail={null} />
    </Page>
  );
}

export function SessionPage({ sessionId }: { sessionId: string }) {
  const t = useTranslations('learning.session');
  const errorText = useErrorText();
  const refresh = useRefresh();
  const query = trpc.learning.sessions.get.useQuery({ id: sessionId }, { retry: false });
  const [editing, setEditing] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [rating, setRating] = useState('');
  const [comment, setComment] = useState('');
  const cancelling = useAsk<true>();
  const unbooking = useAsk<{ personId: string; name: string }>();
  const after = (title: string) => () => {
    void refresh();
    toast({ tone: 'positive', title });
  };
  const fail = (error: unknown) => toast({ tone: 'negative', title: errorText(error) });
  const book = trpc.learning.sessions.nominate.useMutation({
    onSuccess: () => {
      setChosen([]);
      after(t('bookedToast'))();
    },
    onError: fail,
  });
  const withdraw = trpc.learning.sessions.withdraw.useMutation({
    onSuccess: after(t('withdrawn')),
    onError: fail,
  });
  const mark = trpc.learning.sessions.attendance.useMutation({
    onSuccess: after(t('marked')),
    onError: fail,
  });
  const cancel = trpc.learning.sessions.cancel.useMutation({
    onSuccess: after(t('cancelled')),
    onError: fail,
  });
  const credit = trpc.learning.assignments.creditAttendance.useMutation({
    onSuccess: after(t('counted')),
    onError: fail,
  });
  const feedback = trpc.learning.sessions.feedback.useMutation({
    onSuccess: after(t('thanks')),
    onError: fail,
  });
  if (query.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (!query.data) {
    return (
      <Page>
        <LoadError query={query} />
      </Page>
    );
  }
  const data = query.data;
  const s = data.session;
  const mine = s.myBooking;
  return (
    <Page width="reading">
      <div data-testid="session-page">
        <PageHeader
          title={s.trainingName}
          subtitle={`${dayFirst(s.date)}, ${s.startTime}–${s.endTime}`}
          back={{ href: '/staff/learning/calendar', label: t('back') }}
          meta={
            <Badge tone={s.status === 'cancelled' ? 'neutral' : 'accent'}>
              {t(`status.${s.status}`)}
            </Badge>
          }
          {...(data.canEdit
            ? {
                actions: (
                  <>
                    <Button onClick={() => setEditing(true)}>{t('edit')}</Button>
                    {data.canCancel && (
                      <Button onClick={() => cancelling.ask(true)}>{t('cancelSession')}</Button>
                    )}
                  </>
                ),
              }
            : {})}
        />
        <Card className="mb-8">
          <DescriptionList
            items={[
              { label: t('trainer'), value: s.trainer },
              s.mode === 'online'
                ? {
                    label: t('link'),
                    value: (
                      <a className="text-accent-ink" href={s.link} target="_blank" rel="noreferrer">
                        {t('join')}
                      </a>
                    ),
                  }
                : { label: t('place'), value: s.place },
              { label: t('seatsLabel'), value: t('seats', { taken: s.taken, seats: s.seats }) },
            ]}
          />
        </Card>

        {data.bookable.length > 0 && (
          <Section title={t('book')} testId="session-book">
            <Card className="flex flex-col gap-3">
              <Combobox
                multiple
                aria-label={t('people')}
                placeholder={t('choose')}
                value={chosen}
                onValueChange={setChosen}
                options={data.bookable.map((x) => ({ value: x.personId, label: x.name }))}
              />
              <Button
                variant="primary"
                disabled={chosen.length === 0}
                loading={book.isPending}
                onClick={() => book.mutate({ sessionId: s.id, personIds: chosen })}
                data-testid="session-book-button"
              >
                {t('bookButton')}
              </Button>
            </Card>
          </Section>
        )}

        <Section title={t('roster')} testId="session-roster">
          {data.roster.length === 0 ? (
            <Note>{t('nobody')}</Note>
          ) : (
            <ul className="flex flex-col gap-3">
              {data.roster.map((row) => (
                <li key={row.personId} data-testid="roster-row" data-name={row.personName}>
                  <Card className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex flex-col">
                      <span className="text-body text-text">{row.personName}</span>
                      {row.notCounted && <Note>{t('notCounted')}</Note>}
                    </span>
                    <span className="flex flex-wrap items-center gap-2">
                      {row.attendance && (
                        <Badge tone={row.attendance === 'attended' ? 'positive' : 'negative'}>
                          {t(row.attendance)}
                        </Badge>
                      )}
                      {data.canMark && (
                        <>
                          <Button
                            onClick={() =>
                              mark.mutate({
                                sessionId: s.id,
                                marks: [{ personId: row.personId, attendance: 'attended' }],
                              })
                            }
                            data-testid="mark-attended"
                          >
                            {t('markAttended')}
                          </Button>
                          <Button
                            onClick={() =>
                              mark.mutate({
                                sessionId: s.id,
                                marks: [{ personId: row.personId, attendance: 'absent' }],
                              })
                            }
                          >
                            {t('markAbsent')}
                          </Button>
                          {row.attendance && (
                            <Button
                              onClick={() =>
                                mark.mutate({
                                  sessionId: s.id,
                                  marks: [{ personId: row.personId, attendance: null }],
                                })
                              }
                              data-testid="mark-clear"
                            >
                              {t('markClear')}
                            </Button>
                          )}
                        </>
                      )}
                      {row.notCounted?.canCredit && (
                        <Button
                          onClick={() =>
                            credit.mutate({
                              assignmentId: row.notCounted!.assignmentId,
                              sessionId: s.id,
                            })
                          }
                          data-testid="attendance-credit"
                        >
                          {t('countIt')}
                        </Button>
                      )}
                      {row.canWithdraw && (
                        <Button
                          onClick={() =>
                            unbooking.ask({ personId: row.personId, name: row.personName })
                          }
                        >
                          {t('withdraw')}
                        </Button>
                      )}
                    </span>
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </Section>

        {mine?.attendance === 'attended' && !mine.feedbackGiven && (
          <Section title={t('feedbackTitle')} testId="session-feedback">
            <Card className="flex flex-col gap-4">
              <Field label={t('rating')} required>
                <Select
                  aria-label={t('rating')}
                  placeholder={t('choose')}
                  value={rating}
                  onValueChange={setRating}
                  options={[5, 4, 3, 2, 1].map((n) => ({
                    value: String(n),
                    label: t(`ratings.${n}` as never),
                  }))}
                />
              </Field>
              <Field label={t('comment')}>
                <Textarea
                  value={comment}
                  maxLength={1000}
                  onChange={(e) => setComment(e.target.value)}
                />
              </Field>
              <Button
                variant="primary"
                disabled={rating === ''}
                loading={feedback.isPending}
                onClick={() =>
                  feedback.mutate({ sessionId: s.id, rating: Number(rating), comment })
                }
                data-testid="feedback-send"
              >
                {t('send')}
              </Button>
            </Card>
          </Section>
        )}

        {data.feedback && data.feedback.count > 0 && (
          <Section title={t('feedbackSummary')}>
            <Card className="flex flex-col gap-2">
              <p className="text-body text-text">
                {t('average', {
                  average: (data.feedback.averageTenths / 10).toFixed(1),
                  count: data.feedback.count,
                })}
              </p>
              {data.feedback.comments.map((line, i) => (
                <Note key={i}>“{line}”</Note>
              ))}
            </Card>
          </Section>
        )}
      </div>
      <SessionSheet open={editing} onOpenChange={setEditing} detail={data} />
      <ConfirmDialog
        open={cancelling.asked !== null}
        onOpenChange={cancelling.onOpenChange}
        title={t('cancelTitle')}
        description={t('cancelText')}
        confirmLabel={t('cancelSession')}
        cancelLabel={t('keepSession')}
        destructive
        onConfirm={() => cancel.mutate({ id: s.id })}
      />
      <ConfirmDialog
        open={unbooking.asked !== null}
        onOpenChange={unbooking.onOpenChange}
        title={t('withdrawTitle', { name: unbooking.asked?.name ?? '' })}
        description={t('withdrawText')}
        confirmLabel={t('withdraw')}
        cancelLabel={t('keepBooking')}
        destructive
        onConfirm={() => withdraw.mutate({ sessionId: s.id, personId: unbooking.asked!.personId })}
      />
    </Page>
  );
}

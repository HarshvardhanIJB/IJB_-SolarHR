'use client';

import {
  addDays,
  addMonths,
  AvatarStack,
  Button,
  Calendar,
  ConfirmDialog,
  DescriptionList,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  IconButton,
  Input,
  monthLabel,
  Page,
  PageHeader,
  SegmentedControl,
  Sheet,
  SheetContent,
  Skeleton,
  toast,
  type CalendarEvent,
} from '@solarhr/ui';
import { CalendarPlus, ChevronLeft, ChevronRight, Download, ExternalLink } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { LoadError } from '../load-error';
import { RecordSection } from '../org/record-section';
import { trpc } from '../../trpc/client';
import { useEscapeClose } from '../org-chart/use-escape';
import { NoAccess } from './no-access';
import { PIPELINE_PATHS } from './pipeline-hooks';
import {
  clock,
  INTERVIEW_PATHS,
  minutesOf,
  ModeBadge,
  ResponseBadge,
  shortDate,
  StatusBadge,
  useOrgToday,
  useCan,
  useInterviewErrorText,
  type RouterOutputs,
} from './interviews-hooks';
import { ScheduleDialog } from './schedule-dialog';
import { HiringSectionNav } from './section-nav';

type View = RouterOutputs['interviews']['list']['items'][number];

/** Hiring → Interviews: the calendar of every interview in the viewer's scope, with the agenda beside it. */
export function InterviewsCalendarPage() {
  const t = useTranslations('interviews.calendar');
  const { can } = useCan();
  const [view, setView] = useState<'month' | 'week'>('month');
  // The day is the organisation's, from the server.
  const today = useOrgToday();
  // `?date=YYYY-MM-DD` opens the calendar on that day (a link to a day).
  const linked = useSearchParams().get('date');
  const [picked, setDate] = useState<string | null>(
    linked && /^\d{4}-\d{2}-\d{2}$/.test(linked) ? linked : null,
  );
  const date = picked ?? today;
  const [open, setOpen] = useState<string | null>(null);
  const [scheduling, setScheduling] = useState(false);

  // A little more than the grid shows, so week and month moves feel instant.
  const range = useMemo(() => ({ from: addDays(date, -40), to: addDays(date, 40) }), [date]);
  const list = trpc.interviews.list.useQuery(range, {
    retry: false,
    placeholderData: (prev) => prev,
  });

  const items = useMemo(
    () => (list.data?.items ?? []).filter((i) => i.status !== 'cancelled'),
    [list.data],
  );
  const events: CalendarEvent[] = items.map((i) => ({
    id: i.id,
    title: `${clock(i.localTime)} · ${i.candidateName}`,
    start: i.localDate,
    end: i.localDate,
    startMinute: minutesOf(i.localTime),
    endMinute: minutesOf(i.localEndTime),
    tentative: i.candidateResponse !== 'confirmed',
  }));
  const selected = list.data?.items.find((i) => i.id === open) ?? null;
  const month = date.slice(0, 7);
  const agenda = items.filter((i) =>
    view === 'month'
      ? i.localDate.startsWith(month)
      : i.localDate >= date && i.localDate <= addDays(date, 6),
  );

  // No access replaces the page; a refresh that merely failed keeps the calendar on screen.
  if (list.isError && ['FORBIDDEN', 'NOT_FOUND'].includes(list.error.data?.code ?? '')) {
    return (
      <Page>
        <NoAccess />
      </Page>
    );
  }
  // Any other first-load failure says what happened and offers a retry, not "no access".
  if (list.isLoadingError) {
    return (
      <Page>
        <LoadError query={list} />
      </Page>
    );
  }
  const shift = (dir: 1 | -1) =>
    setDate(view === 'month' ? addMonths(date, dir) : addDays(date, dir * 7));

  return (
    <>
      <Page>
        <PageHeader
          title={t('title')}
          subtitle={t('subtitle')}
          actions={
            can('recruitment.interview.manage') ? (
              <Button
                variant="primary"
                leading={<CalendarPlus />}
                onClick={() => setScheduling(true)}
              >
                {t('schedule')}
              </Button>
            ) : undefined
          }
          tabs={<HiringSectionNav inHeader />}
        />
        {list.isError && <LoadError query={list} />}
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <h2 className="mr-2 text-title-2" aria-live="polite">
            {monthLabel(date, 'en-IN')}
          </h2>
          <IconButton
            size="sm"
            label={view === 'month' ? t('previousMonth') : t('previousWeek')}
            icon={<ChevronLeft />}
            onClick={() => shift(-1)}
          />
          <Button size="sm" onClick={() => setDate(today)}>
            {t('today')}
          </Button>
          <IconButton
            size="sm"
            label={view === 'month' ? t('nextMonth') : t('nextWeek')}
            icon={<ChevronRight />}
            onClick={() => shift(1)}
          />
          <div className="ml-auto flex items-center gap-3">
            <SegmentedControl
              aria-label={t('view')}
              size="sm"
              value={view}
              onValueChange={setView}
              options={[
                { value: 'month', label: t('month') },
                { value: 'week', label: t('week') },
              ]}
            />
          </div>
        </div>
        <Calendar
          view={view}
          date={date}
          today={today}
          events={events}
          onEventOpen={(e) => setOpen(e.id)}
          label={t('label')}
          dayStartHour={8}
          dayEndHour={20}
        />
        <RecordSection
          className="mt-6"
          data-testid="interview-agenda"
          title={view === 'month' ? t('agendaMonth') : t('agendaWeek')}
        >
          {list.isLoading ? (
            <Skeleton className="h-24" />
          ) : agenda.length === 0 ? (
            <EmptyState
              compact
              illustration="calendar"
              title={t('emptyTitle')}
              description={t('emptyBody')}
            />
          ) : (
            <ul className="flex flex-col divide-y divide-border">
              {agenda.map((i) => (
                <li key={i.id}>
                  <button
                    type="button"
                    onClick={() => setOpen(i.id)}
                    className="flex w-full min-w-0 flex-wrap items-center gap-x-4 gap-y-1 rounded-control px-1 py-2 text-left hover:bg-hover"
                  >
                    <span className="w-28 shrink-0 text-callout text-text-2 num">
                      {shortDate(i.localDate)}
                      <br />
                      {clock(i.localTime)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-medium">
                        {i.candidateName}
                      </span>
                      <span className="block truncate text-callout text-text-2">
                        {i.openingTitle} · {i.roundName}
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-wrap items-center gap-2">
                      <ModeBadge mode={i.mode} />
                      <ResponseBadge response={i.candidateResponse} />
                      <AvatarStack
                        people={i.panel.map((m) => ({ name: m.name }))}
                        label={t('panelOf', { names: i.panel.map((m) => m.name).join(', ') })}
                      />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </RecordSection>
      </Page>
      <InterviewSheet interview={selected} onClose={() => setOpen(null)} />
      <ScheduleDialog open={scheduling} onOpenChange={setScheduling} />
    </>
  );
}

/** One interview: when and where, the panel, the candidate's answer, and the actions HR has on it. */
export function InterviewSheet({
  interview,
  onClose,
}: {
  interview: View | null;
  onClose: () => void;
}) {
  const t = useTranslations('interviews.sheet');
  const tc = useTranslations('interviews.common');
  const errorText = useInterviewErrorText();
  const utils = trpc.useUtils();
  const { can } = useCan();
  useEscapeClose(interview !== null, onClose);
  const [moving, setMoving] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [noShow, setNoShow] = useState(false);
  const [reason, setReason] = useState('');
  const detail = trpc.interviews.get.useQuery(
    { id: interview?.id ?? '' },
    { enabled: Boolean(interview), retry: false },
  );
  const refresh = () => {
    void utils.interviews.invalidate();
    void utils.pipeline.invalidate();
  };
  const cancel = trpc.interviews.cancel.useMutation({
    onSuccess: (result) => {
      // Not told: the invitation they were sent is still in their calendar.
      const stale = Boolean(i?.candidateInvited) && result.candidateNotice !== 'sent';
      toast({
        title: t('cancelled'),
        ...(stale ? { description: t('cancelledNotTold') } : {}),
        tone: stale ? 'warning' : 'positive',
      });
      setCancelling(false);
      setReason('');
      refresh();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const missed = trpc.interviews.noShow.useMutation({
    onSuccess: () => {
      toast({ title: t('noShowRecorded'), tone: 'positive' });
      refresh();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const manage = can('recruitment.interview.manage') && (detail.data?.can.manage ?? false);
  const i = detail.data ?? interview;

  return (
    <>
      <Sheet open={interview !== null} onOpenChange={(o) => !o && onClose()}>
        <SheetContent
          title={i ? i.candidateName : ''}
          description={i ? `${i.openingTitle} · ${i.roundName}` : undefined}
          footer={
            i && manage ? (
              <>
                {i.actions.includes('cancel') && (
                  <Button variant="destructive-quiet" onClick={() => setCancelling(true)}>
                    {t('cancel')}
                  </Button>
                )}
                {i.actions.includes('no_show') && (
                  <Button onClick={() => setNoShow(true)}>{t('noShow')}</Button>
                )}
                {i.actions.includes('reschedule') && (
                  <Button variant="primary" onClick={() => setMoving(true)}>
                    {t('reschedule')}
                  </Button>
                )}
              </>
            ) : undefined
          }
        >
          {!i ? (
            <Skeleton className="h-40" />
          ) : (
            <div className="flex flex-col gap-5">
              <div className="flex flex-wrap gap-2">
                <StatusBadge status={i.status} />
                <ModeBadge mode={i.mode} />
                <ResponseBadge response={i.candidateResponse} />
              </div>
              <DescriptionList
                items={[
                  {
                    label: t('when'),
                    value: `${shortDate(i.localDate)}, ${clock(i.localTime)} – ${clock(i.localEndTime)}`,
                  },
                  ...(i.mode === 'in_person' && i.location
                    ? [{ label: t('where'), value: i.location }]
                    : []),
                  ...(i.mode === 'video' && i.videoLink
                    ? [
                        {
                          label: t('link'),
                          value: (
                            <a
                              className="break-all text-accent-ink underline underline-offset-2"
                              href={i.videoLink}
                              target="_blank"
                              rel="noreferrer noopener"
                            >
                              {i.videoLink}
                            </a>
                          ),
                        },
                      ]
                    : []),
                  {
                    label: t('panel'),
                    value: (
                      <ul className="flex flex-col gap-0.5">
                        {i.panel.map((m) => (
                          <li key={m.userId}>
                            {m.name}
                            {m.isLead && (
                              <span className="ml-2 text-callout text-text-2">{t('lead')}</span>
                            )}
                          </li>
                        ))}
                      </ul>
                    ),
                  },
                  {
                    label: t('feedback'),
                    value: t('feedbackCount', {
                      done: i.scorecards.submitted,
                      total: i.scorecards.total,
                    }),
                  },
                  ...(i.candidateResponseNote
                    ? [{ label: t('candidateNote'), value: i.candidateResponseNote }]
                    : []),
                  ...(detail.data?.notes ? [{ label: t('notes'), value: detail.data.notes }] : []),
                ]}
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="ghost"
                  leading={<Download />}
                  onClick={() => {
                    window.location.href = INTERVIEW_PATHS.inviteFile(i.id);
                  }}
                >
                  {t('invite')}
                </Button>
                <Button variant="ghost" leading={<ExternalLink />} asChild>
                  <Link href={PIPELINE_PATHS.candidate(i.candidateId, i.applicationId)}>
                    {t('openCandidate')}
                  </Link>
                </Button>
                <Button variant="ghost" asChild>
                  <Link href={INTERVIEW_PATHS.workspace(i.id)}>{t('openWorkspace')}</Link>
                </Button>
              </div>
              {detail.data && detail.data.history.length > 0 && (
                <section aria-label={t('history')}>
                  <h3 className="mb-2 text-headline">{t('history')}</h3>
                  <ul className="flex flex-col gap-1.5 text-callout text-text-2">
                    {detail.data.history.map((h) => (
                      <li key={h.id}>
                        {t(`event.${h.kind as 'scheduled'}`)}
                        {h.actorName ? ` · ${h.actorName}` : ''} ·{' '}
                        {new Date(h.at).toLocaleDateString('en-IN', {
                          day: 'numeric',
                          month: 'short',
                        })}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}
        </SheetContent>
      </Sheet>
      {i && (
        <ScheduleDialog
          open={moving}
          onOpenChange={setMoving}
          interview={i as View}
          onDone={() => void utils.interviews.get.invalidate({ id: i.id })}
        />
      )}
      <Dialog open={cancelling} onOpenChange={setCancelling}>
        <DialogContent
          title={t('cancelTitle')}
          description={t('cancelBody')}
          size="sm"
          footer={
            <>
              <Button onClick={() => setCancelling(false)}>{tc('back')}</Button>
              <Button
                variant="destructive"
                loading={cancel.isPending}
                disabled={reason.trim().length < 3}
                onClick={() =>
                  i &&
                  cancel.mutate({ interviewId: i.id, reason: reason.trim(), notifyCandidate: true })
                }
              >
                {t('cancelConfirm')}
              </Button>
            </>
          }
        >
          <Field label={t('cancelReason')} required>
            <Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={noShow}
        onOpenChange={setNoShow}
        title={t('noShowTitle')}
        description={t('noShowBody')}
        confirmLabel={t('noShow')}
        onConfirm={() => i && missed.mutate({ id: i.id })}
      />
    </>
  );
}

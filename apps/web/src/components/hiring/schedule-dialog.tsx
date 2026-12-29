'use client';

import {
  Banner,
  Button,
  Combobox,
  DatePicker,
  Field,
  Input,
  SegmentedControl,
  Sheet,
  SheetContent,
  Select,
  Switch,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useEscapeClose } from '../org-chart/use-escape';
import { useOrgToday } from '../org-today';
import {
  clock,
  shortDate,
  useInterviewErrorText,
  useRefusalText,
  type Mode,
  type RouterOutputs,
} from './interviews-hooks';

type View = RouterOutputs['interviews']['list']['items'][number];
type Conflicts = RouterOutputs['interviews']['conflicts'];

export interface ScheduleTarget {
  applicationId: string;
  openingId: string;
  label: string;
}

/**
 * Schedules an interview (or moves one). Conflicts with other interviews of the panel or the
 * candidate show as a warning while the form is filled in; the person can go ahead anyway.
 */
export function ScheduleDialog({
  open,
  onOpenChange,
  target,
  interview,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Fixed application (from a candidate); without it the dialog asks which one. */
  target?: ScheduleTarget | undefined;
  /** Moving this interview instead of making a new one. */
  interview?: View | undefined;
  onDone?: () => void;
}) {
  useEscapeClose(open, () => onOpenChange(false));
  const t = useTranslations('interviews.schedule');
  const tm = useTranslations('interviews.mode');
  const tc = useTranslations('interviews.common');
  const errorText = useInterviewErrorText();
  const refusalText = useRefusalText();
  const utils = trpc.useUtils();
  const moving = Boolean(interview);
  const today = useOrgToday();

  const apps = trpc.interviews.schedulable.useQuery(
    {},
    { enabled: open && !target && !interview, retry: false },
  );
  const [pickedId, setPickedId] = useState<string | null>(null);
  const picked = apps.data?.find((a) => a.applicationId === pickedId);
  const applicationId = interview?.applicationId ?? target?.applicationId ?? pickedId ?? '';
  const openingId = interview?.openingId ?? target?.openingId ?? picked?.openingId ?? '';

  const rounds = trpc.interviews.rounds.list.useQuery(
    { openingId },
    { enabled: open && !moving && Boolean(openingId), retry: false },
  );
  const people = trpc.interviews.panelOptions.useQuery(undefined, { enabled: open, retry: false });

  const [roundId, setRoundId] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('10:00');
  const [duration, setDuration] = useState('45');
  const [mode, setMode] = useState<Mode>('video');
  const [location, setLocation] = useState('');
  const [link, setLink] = useState('');
  const [panel, setPanel] = useState<string[]>([]);
  const [lead, setLead] = useState('');
  const [notes, setNotes] = useState('');
  const [reason, setReason] = useState('');
  const [notify, setNotify] = useState(true);
  const [warned, setWarned] = useState<Conflicts>([]);

  useEffect(() => {
    if (!open) return;
    setWarned([]);
    if (interview) {
      setDate(interview.localDate);
      setTime(interview.localTime);
      setDuration(String(interview.durationMinutes));
      setMode(interview.mode);
      setLocation(interview.location ?? '');
      setLink(interview.videoLink ?? '');
      setPanel(interview.panel.map((m) => m.userId));
      setLead(interview.panel.find((m) => m.isLead)?.userId ?? '');
      setReason('');
    } else {
      setRoundId('');
      setDate('');
      setTime('10:00');
      setDuration('45');
      setMode('video');
      setLocation('');
      setLink('');
      setPanel([]);
      setLead('');
      setNotes('');
      setPickedId(null);
    }
    setNotify(true);
  }, [open, interview]);

  // Choosing a round fills in its duration and mode (the person may still change them).
  const round = rounds.data?.find((r) => r.id === roundId);
  useEffect(() => {
    if (!round) return;
    setDuration(String(round.durationMinutes));
    setMode(round.mode);
  }, [round]);

  const durationMinutes = Number(duration) || 0;
  const ready = Boolean(applicationId && date && time && durationMinutes >= 10 && panel.length > 0);
  const conflicts = trpc.interviews.conflicts.useQuery(
    {
      applicationId,
      date,
      time,
      durationMinutes: Math.max(10, durationMinutes),
      panelUserIds: panel,
      ...(interview ? { ignoreInterviewId: interview.id } : {}),
    },
    { enabled: open && ready, retry: false },
  );
  const found = conflicts.data?.length ? conflicts.data : warned;

  const done = (result: {
    done: boolean;
    conflicts: Conflicts;
    candidateNotice?: string;
    candidateReason?: string | null;
  }) => {
    if (!result.done) {
      setWarned(result.conflicts);
      return;
    }
    const notice = result.candidateNotice;
    // A refusal says why, in the message service's own words, when it gave a reason.
    const why = notice === 'refused' ? refusalText(result.candidateReason) : null;
    const told =
      notice === 'sent'
        ? t('candidateNotified')
        : why
          ? t('notice.refusedWhy', { reason: why })
          : notice && notice !== 'off'
            ? t(`notice.${notice as 'no_template'}`)
            : undefined;
    // Moved without a message reaching them: their calendar still shows the old time.
    const stale = Boolean(interview?.candidateInvited) && notice !== 'sent';
    toast({
      title: moving ? t('moved') : t('scheduled'),
      description: stale ? [told, t('calendarStays')].filter(Boolean).join(' ') : told,
      tone: stale || (notice && notice !== 'sent' && notice !== 'off') ? 'warning' : 'positive',
    });
    void utils.interviews.invalidate();
    void utils.pipeline.invalidate();
    onDone?.();
    onOpenChange(false);
  };
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const schedule = trpc.interviews.schedule.useMutation({ onSuccess: done, onError: fail });
  const reschedule = trpc.interviews.reschedule.useMutation({ onSuccess: done, onError: fail });
  const pending = schedule.isPending || reschedule.isPending;

  const place = {
    location: mode === 'in_person' ? location.trim() || null : null,
    videoLink: mode === 'video' ? link.trim() || null : null,
  };
  const members = panel.map((userId) => ({ userId, isLead: userId === (lead || panel[0]) }));
  const submit = () => {
    if (interview) {
      reschedule.mutate({
        interviewId: interview.id,
        date,
        time,
        durationMinutes,
        mode,
        ...place,
        panel: members,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
        acknowledgeConflicts: found.length > 0,
        notifyCandidate: notify,
      });
      return;
    }
    schedule.mutate({
      applicationId,
      ...(roundId ? { roundId } : { roundName: t('oneOff') }),
      date,
      time,
      durationMinutes,
      mode,
      ...place,
      ...(notes.trim() ? { notes: notes.trim() } : {}),
      panel: members,
      acknowledgeConflicts: found.length > 0,
      notifyCandidate: notify,
    });
  };

  const personOptions = useMemo(
    () => (people.data ?? []).map((p) => ({ value: p.id, label: p.name })),
    [people.data],
  );
  const needsPlace =
    (mode === 'in_person' && !location.trim()) || (mode === 'video' && !link.trim());

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title={moving ? t('titleMove') : t('title')}
        description={moving ? t('bodyMove') : t('body')}
        size="lg"
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={pending}
              disabled={!ready || needsPlace}
              onClick={submit}
            >
              {found.length > 0 ? t('goAhead') : moving ? t('confirmMove') : t('confirm')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {!target && !interview && (
            <Field label={t('application')} required>
              <Combobox
                value={pickedId}
                onValueChange={setPickedId}
                placeholder={t('applicationPlaceholder')}
                searchPlaceholder={t('applicationSearch')}
                emptyText={t('applicationEmpty')}
                options={(apps.data ?? []).map((a) => ({
                  value: a.applicationId,
                  label: `${a.candidateName} · ${a.openingTitle}`,
                  hint: a.stageName,
                }))}
                aria-label={t('application')}
              />
            </Field>
          )}
          {(target || interview) && (
            <p className="text-callout text-text-2">
              {interview
                ? `${interview.candidateName} · ${interview.openingTitle} · ${interview.roundName}`
                : target!.label}
            </p>
          )}
          {!moving && (
            <Field label={t('round')} hint={t('roundHint')}>
              <Select
                aria-label={t('round')}
                value={roundId}
                onValueChange={setRoundId}
                placeholder={t('oneOff')}
                options={(rounds.data ?? []).map((r) => ({ value: r.id, label: r.name }))}
              />
            </Field>
          )}
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label={t('date')} required>
              <DatePicker
                min={today}
                value={date || null}
                onValueChange={(d) => setDate(d ?? '')}
              />
            </Field>
            <Field label={t('time')} required hint={t('timeHint')}>
              <Input
                type="time"
                step={300}
                value={time}
                onChange={(e) => setTime(e.target.value)}
              />
            </Field>
            <Field label={t('duration')} required>
              <Input
                type="number"
                inputMode="numeric"
                min={10}
                max={480}
                step={5}
                value={duration}
                onChange={(e) => setDuration(e.target.value)}
              />
            </Field>
          </div>
          <Field label={t('mode')} required>
            <SegmentedControl
              aria-label={t('mode')}
              value={mode}
              onValueChange={setMode}
              options={(['in_person', 'video', 'phone'] as const).map((m) => ({
                value: m,
                label: tm(m),
              }))}
            />
          </Field>
          {mode === 'in_person' && (
            <Field label={t('location')} required hint={t('locationHint')}>
              <Input
                value={location}
                maxLength={200}
                onChange={(e) => setLocation(e.target.value)}
              />
            </Field>
          )}
          {mode === 'video' && (
            <Field label={t('link')} required hint={t('linkHint')}>
              <Input
                type="url"
                inputMode="url"
                placeholder={tc('urlPlaceholder')}
                value={link}
                maxLength={500}
                onChange={(e) => setLink(e.target.value)}
              />
            </Field>
          )}
          {mode === 'phone' && <p className="text-callout text-text-2">{t('phoneHint')}</p>}
          <Field label={t('panel')} required hint={t('panelHint')}>
            <Combobox
              multiple
              value={panel}
              onValueChange={(next) => {
                setPanel(next);
                if (lead && !next.includes(lead)) setLead('');
              }}
              placeholder={t('panelPlaceholder')}
              searchPlaceholder={t('panelSearch')}
              emptyText={t('panelEmpty')}
              options={personOptions}
              aria-label={t('panel')}
            />
          </Field>
          {panel.length > 1 && (
            <Field label={t('lead')}>
              <Select
                aria-label={t('lead')}
                value={lead || panel[0]!}
                onValueChange={setLead}
                options={panel.map((id) => ({
                  value: id,
                  label: personOptions.find((p) => p.value === id)?.label ?? id,
                }))}
              />
            </Field>
          )}
          {found.length > 0 && (
            <Banner tone="warning" title={t('conflictTitle')}>
              <ul className="mt-1 list-disc pl-5">
                {found.map((c, i) => (
                  <li key={`${c.interviewId}-${c.userId ?? 'c'}-${i}`}>
                    {c.kind === 'candidate'
                      ? t('conflictCandidate', {
                          round: c.roundName,
                          date: shortDate(c.localDate),
                          from: clock(c.localTime),
                          to: clock(c.localEndTime),
                        })
                      : t('conflictPanel', {
                          name: c.personName ?? '',
                          round: c.roundName,
                          date: shortDate(c.localDate),
                          from: clock(c.localTime),
                          to: clock(c.localEndTime),
                        })}
                  </li>
                ))}
              </ul>
            </Banner>
          )}
          {moving ? (
            <Field label={t('reason')} optionalLabel={tc('optional')}>
              <Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
            </Field>
          ) : (
            <Field label={t('notes')} optionalLabel={tc('optional')} hint={t('notesHint')}>
              <Textarea
                rows={2}
                maxLength={1000}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </Field>
          )}
          <Switch
            checked={notify}
            onCheckedChange={setNotify}
            label={t('notify')}
            description={t('notifyHint')}
          />
          {interview?.candidateInvited && !notify && (
            <Banner tone="warning" title={t('calendarStays')} />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

'use client';

import { Banner, Button, Card, Dialog, DialogContent, Field, Textarea, toast } from '@solarhr/ui';
import { CalendarCheck, Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import {
  clock,
  INTERVIEW_PATHS,
  ModeBadge,
  ResponseBadge,
  shortDate,
  type RouterOutputs,
} from './interviews-hooks';

type Mine = RouterOutputs['interviews']['candidate']['list'][number];

/**
 * On the candidate's applications page: their interviews with the time, how, and where or the
 * link. They can confirm or ask for another time (HR then decides); they never see the panel or
 * internal notes.
 */
export function CandidateInterviews() {
  const t = useTranslations('interviews.portal');
  const utils = trpc.useUtils();
  const list = trpc.interviews.candidate.list.useQuery(undefined, { retry: false });
  const [asking, setAsking] = useState<Mine | null>(null);
  const [note, setNote] = useState('');
  const respond = trpc.interviews.candidate.respond.useMutation({
    onSuccess: (_r, vars) => {
      toast({
        title: vars.response === 'confirmed' ? t('confirmedToast') : t('askedToast'),
        tone: 'positive',
      });
      setAsking(null);
      setNote('');
      void utils.interviews.candidate.invalidate();
    },
    onError: () => toast({ title: t('failed'), tone: 'negative' }),
  });
  const items = (list.data ?? []).filter(
    (i) => i.status === 'scheduled' || i.status === 'cancelled',
  );
  const live = items.filter((i) => i.status === 'scheduled');
  const cancelled = items.filter((i) => i.status === 'cancelled');
  // A failed read must not look like "no interviews"; a refresh that fails keeps what was loaded.
  if (list.isLoadingError) {
    return (
      <section
        className="flex flex-col gap-3"
        aria-labelledby="my-interviews-title"
        data-testid="candidate-interviews"
      >
        <h2 id="my-interviews-title" className="text-title-2">
          {t('title')}
        </h2>
        <LoadError query={list} />
      </section>
    );
  }
  if (live.length === 0 && cancelled.length === 0) return null;
  return (
    <section
      className="flex flex-col gap-3"
      aria-labelledby="my-interviews-title"
      data-testid="candidate-interviews"
    >
      <h2 id="my-interviews-title" className="text-title-2">
        {t('title')}
      </h2>
      {list.isError && <LoadError query={list} />}
      {cancelled.map((i) => (
        <Banner key={i.id} tone="warning" title={t('cancelledTitle', { title: i.openingTitle })}>
          {t('cancelledBody', { date: shortDate(i.localDate), time: clock(i.localTime) })}
        </Banner>
      ))}
      <ul className="flex flex-col gap-3">
        {live.map((i) => (
          <li key={i.id}>
            <Card className="flex flex-col gap-3" data-testid="candidate-interview">
              <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-accent-soft text-accent-ink">
                  <CalendarCheck aria-hidden="true" className="size-5" />
                </span>
                <span className="min-w-0 flex-1 basis-48">
                  <span className="block text-headline">
                    {shortDate(i.localDate)}, {clock(i.localTime)} – {clock(i.localEndTime)}
                  </span>
                  <span className="block text-callout text-text-2">
                    {i.openingTitle} · {i.roundName}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  <ModeBadge mode={i.mode} />
                  <ResponseBadge response={i.response} />
                </span>
              </div>
              <p className="text-body">
                {i.mode === 'in_person' && i.location && t('placeIn', { place: i.location })}
                {i.mode === 'video' && i.videoLink && (
                  <>
                    {t('joinHere')}{' '}
                    <a
                      className="break-all text-accent-ink underline underline-offset-2"
                      href={i.videoLink}
                      target="_blank"
                      rel="noreferrer noopener"
                    >
                      {i.videoLink}
                    </a>
                  </>
                )}
                {i.mode === 'phone' && t('phoneNote')}
              </p>
              {i.response === 'reschedule_requested' && (
                <p className="text-callout text-text-2">{t('askedNote')}</p>
              )}
              <div className="flex flex-wrap gap-2">
                {i.response !== 'confirmed' && (
                  <Button
                    variant="primary"
                    loading={respond.isPending}
                    onClick={() => respond.mutate({ interviewId: i.id, response: 'confirmed' })}
                  >
                    {t('confirm')}
                  </Button>
                )}
                {i.response !== 'reschedule_requested' && (
                  <Button onClick={() => setAsking(i)}>{t('another')}</Button>
                )}
                <Button variant="ghost" leading={<Download />} asChild>
                  <a href={INTERVIEW_PATHS.candidateInviteFile(i.id)}>{t('calendar')}</a>
                </Button>
              </div>
            </Card>
          </li>
        ))}
      </ul>
      <Dialog open={asking !== null} onOpenChange={(o) => !o && setAsking(null)}>
        <DialogContent
          title={t('anotherTitle')}
          description={t('anotherBody')}
          size="sm"
          footer={
            <>
              <Button onClick={() => setAsking(null)}>{t('back')}</Button>
              <Button
                variant="primary"
                loading={respond.isPending}
                onClick={() =>
                  asking &&
                  respond.mutate({
                    interviewId: asking.id,
                    response: 'reschedule_requested',
                    ...(note.trim() ? { note: note.trim() } : {}),
                  })
                }
              >
                {t('send')}
              </Button>
            </>
          }
        >
          <Field label={t('note')} optionalLabel={t('optional')} hint={t('noteHint')}>
            <Textarea
              rows={3}
              maxLength={300}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
        </DialogContent>
      </Dialog>
    </section>
  );
}

'use client';

import {
  Avatar,
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Dialog,
  DialogContent,
  Field,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useInterviewErrorText, type RouterOutputs } from './interviews-hooks';

export type InterviewFeedback =
  RouterOutputs['interviews']['scorecard']['feedback']['interviews'][number];

const recommendationTone = {
  strong_hire: 'positive',
  hire: 'positive',
  no_hire: 'negative',
  strong_no_hire: 'negative',
} as const;

/** One scorecard recommendation as a badge: the words say it, the colour only helps. */
export function RecommendationBadge({ value }: { value: keyof typeof recommendationTone }) {
  const t = useTranslations('interviews.recommendation');
  return <Badge tone={recommendationTone[value]}>{t(value)}</Badge>;
}

/**
 * The feedback of one interview: ratings side by side per competency with the spread, then each
 * interviewer's recommendation, summary, evidence and amendments. Only what the viewer may read is
 * in `feedback`; the server applies the blind-until-submitted rule.
 */
export function FeedbackPanel({ feedback }: { feedback: InterviewFeedback }) {
  const t = useTranslations('interviews.feedback');
  const submitted = feedback.cards.filter((c) => c.status === 'submitted');
  const c = feedback.consolidated;
  const [amending, setAmending] = useState<string | null>(null);
  const snapshot = feedback.snapshot;
  const people = submitted.map((card) => ({ id: card.interviewerId, name: card.interviewerName }));

  return (
    <Card data-testid="feedback-panel">
      <CardHeader
        title={feedback.interview.roundName}
        subtitle={t('count', {
          done: feedback.interview.scorecards.submitted,
          total: feedback.interview.scorecards.total,
        })}
      />
      {feedback.hiddenUntilSubmitted && (
        <Banner tone="info" title={t('hiddenTitle')}>
          {t('hiddenBody')}
        </Banner>
      )}
      {c && c.total > 0 && (
        <div className="mt-2 flex flex-col gap-5">
          <div className="flex flex-wrap items-center gap-2" aria-label={t('tally')}>
            {(['strong_hire', 'hire', 'no_hire', 'strong_no_hire'] as const)
              .filter((k) => c.tally[k] > 0)
              .map((k) => (
                <span key={k} className="inline-flex items-center gap-1.5">
                  <RecommendationBadge value={k} />
                  <span className="num text-callout text-text-2">× {c.tally[k]}</span>
                </span>
              ))}
            <Badge
              tone={
                c.leaning === 'split' ? 'warning' : c.leaning === 'hire' ? 'positive' : 'neutral'
              }
              icon={false}
            >
              {t(`leaning.${c.leaning}`)}
            </Badge>
            {c.average !== null && (
              <span className="text-callout text-text-2">
                {t('average', { value: c.average.toFixed(1) })}
              </span>
            )}
          </div>

          {/* Wide screens: one table, ratings side by side. */}
          <div className="hidden sm:block">
            <table className="w-full table-fixed border-collapse text-left">
              <caption className="sr-only">
                {t('tableCaption', { round: feedback.interview.roundName })}
              </caption>
              <thead>
                <tr className="border-b border-border text-callout text-text-2">
                  <th scope="col" className="w-[30%] py-2 pr-3 font-medium">
                    {t('competency')}
                  </th>
                  {people.map((p) => (
                    <th key={p.id} scope="col" className="py-2 pr-3 font-medium">
                      <span className="block truncate">{p.name}</span>
                    </th>
                  ))}
                  <th scope="col" className="w-20 py-2 pr-3 font-medium">
                    {t('averageShort')}
                  </th>
                  <th scope="col" className="w-28 py-2 font-medium">
                    {t('spread')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {c.competencies.map((row) => (
                  <tr key={row.key} className="border-b border-border last:border-0">
                    <th scope="row" className="py-3 pr-3 align-top font-medium">
                      {row.name}
                      {row.description && (
                        <span className="mt-0.5 block text-callout font-normal text-text-2">
                          {row.description}
                        </span>
                      )}
                    </th>
                    {people.map((p) => {
                      const rating = row.ratings.find((r) => r.interviewerId === p.id);
                      return (
                        <td key={p.id} className="py-3 pr-3 align-top num">
                          {rating ? (
                            <span
                              title={snapshot?.scaleLabels[rating.rating - snapshot.scaleMin] ?? ''}
                            >
                              {rating.rating}
                              <span className="text-text-2"> / {snapshot?.scaleMax}</span>
                            </span>
                          ) : (
                            <span className="text-text-2">–</span>
                          )}
                        </td>
                      );
                    })}
                    <td className="py-3 pr-3 align-top num">{row.average ?? '–'}</td>
                    <td className="py-3 align-top">
                      {row.disagreement ? (
                        <Badge tone="warning">{t('differentViews')}</Badge>
                      ) : (
                        <span className="num text-callout text-text-2">{row.spread}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* Phones: one block per competency. */}
          <ul className="flex flex-col gap-3 sm:hidden">
            {c.competencies.map((row) => (
              <li key={row.key} className="rounded-control border border-border p-3">
                <p className="font-medium">{row.name}</p>
                <ul className="mt-1.5 flex flex-col gap-0.5 text-callout">
                  {row.ratings.map((r) => (
                    <li key={r.interviewerId} className="flex justify-between gap-3">
                      <span className="min-w-0 truncate text-text-2">
                        {people.find((p) => p.id === r.interviewerId)?.name}
                      </span>
                      <span className="num">
                        {r.rating} / {snapshot?.scaleMax}
                      </span>
                    </li>
                  ))}
                </ul>
                {row.disagreement && (
                  <div className="mt-2">
                    <Badge tone="warning">{t('differentViews')}</Badge>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <ul className="mt-6 flex flex-col gap-4">
        {feedback.cards
          .filter((card) => card.status === 'submitted')
          .map((card) => (
            <li
              key={card.scorecardId}
              className="rounded-card border border-border p-4"
              data-testid="scorecard"
            >
              <div className="flex flex-wrap items-center gap-3">
                <Avatar name={card.interviewerName} size="sm" />
                <span className="min-w-0 flex-1 truncate font-medium">
                  {card.interviewerName}
                  {card.mine && (
                    <span className="ml-2 text-callout font-normal text-text-2">{t('you')}</span>
                  )}
                </span>
                {card.recommendation && <RecommendationBadge value={card.recommendation} />}
              </div>
              {card.summary && <p className="mt-3 whitespace-pre-wrap text-body">{card.summary}</p>}
              <ul className="mt-3 flex flex-col gap-1.5 text-callout">
                {(snapshot?.competencies ?? [])
                  .filter((comp) => card.ratings[comp.key]?.note)
                  .map((comp) => (
                    <li key={comp.key}>
                      <span className="font-medium">{comp.name}: </span>
                      <span className="text-text-2">{card.ratings[comp.key]!.note}</span>
                    </li>
                  ))}
              </ul>
              {card.amendments.length > 0 && (
                <ul
                  className="mt-3 flex flex-col gap-2 border-t border-border pt-3"
                  aria-label={t('amendments')}
                >
                  {card.amendments.map((a) => (
                    <li key={a.id} className="text-callout">
                      <Badge tone="accent" icon={false}>
                        {t('addedNote')}
                      </Badge>{' '}
                      <span className="text-text-2">
                        {new Date(a.at).toLocaleDateString('en-IN', {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                        })}
                      </span>
                      <p className="mt-1 whitespace-pre-wrap">{a.note}</p>
                    </li>
                  ))}
                </ul>
              )}
              {card.mine && (
                <div className="mt-3">
                  <Button size="sm" onClick={() => setAmending(card.scorecardId)}>
                    {t('addNote')}
                  </Button>
                </div>
              )}
            </li>
          ))}
      </ul>
      <AmendDialog scorecardId={amending} onClose={() => setAmending(null)} />
    </Card>
  );
}

function AmendDialog({
  scorecardId,
  onClose,
}: {
  scorecardId: string | null;
  onClose: () => void;
}) {
  const t = useTranslations('interviews.feedback');
  const tc = useTranslations('interviews.common');
  const errorText = useInterviewErrorText();
  const utils = trpc.useUtils();
  const [note, setNote] = useState('');
  const amend = trpc.interviews.scorecard.amend.useMutation({
    onSuccess: () => {
      toast({ title: t('noteAdded'), tone: 'positive' });
      setNote('');
      void utils.interviews.scorecard.feedback.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open={scorecardId !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={t('addNote')}
        description={t('addNoteBody')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={amend.isPending}
              disabled={note.trim().length < 3}
              onClick={() => scorecardId && amend.mutate({ scorecardId, note: note.trim() })}
            >
              {t('saveNote')}
            </Button>
          </>
        }
      >
        <Field label={t('noteLabel')} required>
          <Textarea
            rows={4}
            maxLength={2000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
      </DialogContent>
    </Dialog>
  );
}

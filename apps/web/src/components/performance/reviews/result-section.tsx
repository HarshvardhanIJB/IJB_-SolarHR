'use client';

import {
  Banner,
  Button,
  Card,
  Field,
  Textarea,
  Timeline,
  toast,
  type TimelineItem,
} from '@solarhr/ui';
import { Lock, PencilLine } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../../trpc/client';
import { useDay, useErrorText } from '../hooks';
import type { ReviewView } from '../hooks';
import { AnswerBlock, PeerAnswerList, RatingSteps, ratingText, useInstantDay } from './common';

/** A value of an amendment as words: a rating by its step, text as it is. */
function amendedValue(field: string, value: unknown, scale: ReviewView['template']['ratingScale']) {
  if (value === null || value === undefined) return '—';
  if (field === 'rating' && typeof value === 'number') return ratingText(scale, value);
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  return JSON.stringify(value);
}

/** What the person reads about their manager's review: locked until HR releases, then the result. */
export function ResultSection({ review }: { review: ReviewView }) {
  const t = useTranslations('performanceReviews.result');
  const day = useDay();
  if (!review.released) {
    return (
      <Card padding="md" data-testid="result-locked">
        <div className="flex items-start gap-3">
          <Lock aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-text-2" />
          <div className="min-w-0">
            <h3 className="text-headline">{t('lockedTitle')}</h3>
            <p className="mt-1 text-callout text-text-2">
              {t('lockedText', { date: day(review.cycle.plannedReleaseOn) })}
            </p>
          </div>
        </div>
      </Card>
    );
  }
  return <Released review={review} />;
}

function Released({ review }: { review: ReviewView }) {
  const t = useTranslations('performanceReviews.result');
  const instant = useInstantDay();
  const { questions, ratingScale } = review.template;
  const managerAnswers = review.manager;

  const amendments: TimelineItem[] = [...review.amendments].reverse().map((a, index) => ({
    id: String(index),
    title: t('amended'),
    time: instant(a.at),
    dateTime: a.at,
    ...(a.byName ? { actor: a.byName } : {}),
    tone: 'accent' as const,
    body: (
      <>
        <span className="block">
          {t('amendChange', {
            field: a.field === 'rating' ? t('fieldRating') : t('fieldComment'),
            before: amendedValue(a.field, a.before, ratingScale),
            after: amendedValue(a.field, a.after, ratingScale),
          })}
        </span>
        <span className="mt-1 block text-text-2">{t('amendReason', { reason: a.reason })}</span>
      </>
    ),
  }));

  return (
    <div className="flex flex-col gap-4" data-testid="result">
      <Card padding="md" data-testid="result-rating">
        <h3 className="text-headline">{t('ratingTitle')}</h3>
        {review.releasedAt && (
          <p className="mt-0.5 text-callout text-text-2">
            {t('releasedOn', { date: instant(review.releasedAt) })}
          </p>
        )}
        {review.finalRating !== null ? (
          <>
            <p className="mt-3 text-title-2" data-testid="final-rating">
              <span className="num">{review.finalRating}</span>
              {review.finalLabel ? <span> · {review.finalLabel}</span> : null}
            </p>
            <div className="mt-3">
              <RatingSteps scale={ratingScale} value={review.finalRating} />
            </div>
          </>
        ) : (
          <p className="mt-3 text-body text-text-2">{t('noRating')}</p>
        )}
      </Card>

      <Card padding="md" data-testid="result-manager">
        <h3 className="mb-3 text-headline">{t('managerTitle')}</h3>
        {managerAnswers ? (
          <div className="flex flex-col gap-4">
            {questions
              .filter((q) => q.section === 'manager' && q.kind === 'text')
              .map((q) => (
                <AnswerBlock
                  key={q.key}
                  prompt={q.prompt}
                  text={managerAnswers.answers[q.key] ?? ''}
                  testId={`manager-answer-${q.key}`}
                />
              ))}
          </div>
        ) : (
          <p className="text-body text-text-2">{t('noManagerReview')}</p>
        )}
      </Card>

      <section className="flex flex-col gap-3" aria-labelledby="result-peers-title">
        <h3 id="result-peers-title" className="text-headline">
          {t('peersTitle')}
        </h3>
        <p className="text-callout text-text-2">
          {review.template.peersNamed ? t('peersNamed') : t('peersAnonymous')}
        </p>
        {review.peersTooFew ? (
          <p className="text-body text-text-2" data-testid="peers-too-few">
            {t('peersTooFew', { count: review.template.anonymousMin })}
          </p>
        ) : review.peerAnswers.length === 0 ? (
          <p className="text-body text-text-2" data-testid="peers-none">
            {t('peersNone')}
          </p>
        ) : (
          <PeerAnswerList peers={review.peerAnswers} questions={questions} scale={ratingScale} />
        )}
      </section>

      {amendments.length > 0 && (
        <Card padding="md" data-testid="amendments">
          <div className="mb-3 flex items-center gap-2">
            <PencilLine aria-hidden="true" className="size-4 text-text-2" />
            <h3 className="text-headline">{t('amendmentsTitle')}</h3>
          </div>
          <Timeline items={amendments} />
        </Card>
      )}

      <Acknowledge review={review} />
    </div>
  );
}

function Acknowledge({ review }: { review: ReviewView }) {
  const t = useTranslations('performanceReviews.result');
  const errorText = useErrorText();
  const instant = useInstantDay();
  const utils = trpc.useUtils();
  const [note, setNote] = useState('');
  const acknowledge = trpc.performance.reviews.acknowledge.useMutation({
    onSuccess: () => {
      toast({ title: t('acknowledgedToast'), tone: 'positive' });
      void utils.performance.reviews.mine.invalidate();
      void utils.performance.work.invalidate();
    },
  });

  if (review.acknowledgedAt) {
    return (
      <Card padding="md" data-testid="acknowledged">
        <h3 className="text-headline">{t('acknowledgedTitle')}</h3>
        <p className="mt-1 text-callout text-text-2">
          {t('acknowledgedOn', { date: instant(review.acknowledgedAt) })}
        </p>
        {review.acknowledgementNote && (
          <p className="mt-3 whitespace-pre-wrap rounded-control bg-surface-2 px-3 py-2 text-body">
            {review.acknowledgementNote}
          </p>
        )}
      </Card>
    );
  }
  if (!review.can.acknowledge) return null;
  return (
    <Card padding="md" data-testid="acknowledge-form">
      <h3 className="text-headline">{t('acknowledgeTitle')}</h3>
      <p className="mt-1 text-callout text-text-2">{t('acknowledgeText')}</p>
      <div className="mt-4 flex flex-col gap-3">
        <Field label={t('noteLabel')} optionalLabel={t('optional')}>
          <Textarea
            value={note}
            onChange={(event) => setNote(event.target.value)}
            maxLength={1000}
            rows={3}
            data-testid="acknowledge-note"
          />
        </Field>
        {acknowledge.isError && <Banner tone="negative" title={errorText(acknowledge.error)} />}
        <div>
          <Button
            variant="primary"
            loading={acknowledge.isPending}
            onClick={() =>
              acknowledge.mutate({
                reviewId: review.reviewId,
                note: note.trim() === '' ? null : note.trim(),
              })
            }
            data-testid="acknowledge"
          >
            {t('acknowledge')}
          </Button>
        </div>
      </div>
    </Card>
  );
}

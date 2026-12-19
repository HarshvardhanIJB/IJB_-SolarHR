'use client';

import { AutosaveStatus, Banner, Button, ConfirmDialog, toast } from '@solarhr/ui';
import { missingAnswers } from '@solarhr/module-performance/client';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../../trpc/client';
import { useErrorText } from '../hooks';
import type { ReviewView } from '../hooks';
import {
  AUTOSAVE_MS,
  AnswersReadOnly,
  GoalsContext,
  QuestionFields,
  useAutosave,
  useInstantDay,
} from './common';

/** The person's own review: goals as context, the questions, autosaved drafts and a deliberate submit. */
export function SelfSection({ review }: { review: ReviewView }) {
  const t = useTranslations('performanceReviews.self');
  const instant = useInstantDay();
  const { questions, ratingScale } = review.template;
  const submitted = review.self?.status === 'submitted';

  return (
    <div className="flex flex-col gap-6" data-testid="self-review">
      <section className="flex flex-col gap-3" aria-labelledby="self-goals-title">
        <h3 id="self-goals-title" className="text-headline">
          {t('goalsTitle')}
        </h3>
        <GoalsContext goals={review.goals} />
      </section>

      {review.can.editSelf ? (
        <SelfEditor key={review.reviewId} review={review} />
      ) : (
        <div className="flex flex-col gap-4">
          {submitted ? (
            <p className="text-callout text-positive-ink" data-testid="self-submitted">
              {t('submittedOn', { date: instant(review.self?.submittedAt) })}
            </p>
          ) : (
            <p className="text-callout text-text-2" data-testid="self-closed">
              {review.self ? t('closedWithDraft') : t('closedEmpty')}
            </p>
          )}
          {review.self && (
            <AnswersReadOnly
              questions={questions}
              section="self"
              scale={ratingScale}
              answers={review.self.answers}
              rating={review.self.rating}
              testPrefix="self-answer"
            />
          )}
        </div>
      )}
    </div>
  );
}

function SelfEditor({ review }: { review: ReviewView }) {
  const t = useTranslations('performanceReviews.self');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const { questions, ratingScale } = review.template;
  const [answers, setAnswers] = useState<Record<string, string>>(() => ({
    ...(review.self?.answers ?? {}),
  }));
  const [rating, setRating] = useState<number | null>(() => review.self?.rating ?? null);
  const [tried, setTried] = useState(false);
  const [confirm, setConfirm] = useState(false);

  const saveDraft = trpc.performance.reviews.saveSelf.useMutation();
  const submit = trpc.performance.reviews.saveSelf.useMutation({
    onSuccess: () => {
      setConfirm(false);
      toast({ title: t('submittedToast'), tone: 'positive' });
      void utils.performance.reviews.mine.invalidate();
      void utils.performance.work.invalidate();
    },
    onError: () => setConfirm(false),
  });

  const draft = useMemo(() => ({ answers, rating }), [answers, rating]);
  const autosave = useAutosave({
    value: draft,
    enabled: !submit.isPending && !submit.isSuccess,
    debounceMs: AUTOSAVE_MS,
    save: (value) =>
      saveDraft.mutateAsync({
        reviewId: review.reviewId,
        payload: { answers: value.answers, rating: value.rating },
        submit: false,
      }),
  });

  const missing = missingAnswers(questions, 'self', answers, rating);
  const onSubmitClick = () => {
    setTried(true);
    if (missing.length === 0) setConfirm(true);
  };

  return (
    <div className="flex flex-col gap-5" data-testid="self-editor">
      <QuestionFields
        questions={questions}
        section="self"
        scale={ratingScale}
        answers={answers}
        rating={rating}
        onAnswer={(key, value) => setAnswers((prev) => ({ ...prev, [key]: value }))}
        onRating={setRating}
        missing={tried ? missing : []}
        testPrefix="self-answer"
      />
      {autosave.state === 'error' && <Banner tone="negative" title={errorText(autosave.error)} />}
      {submit.isError && <Banner tone="negative" title={errorText(submit.error)} />}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span data-testid="self-autosave">
          <AutosaveStatus state={autosave.state} />
        </span>
        <Button
          variant="primary"
          loading={submit.isPending}
          onClick={onSubmitClick}
          data-testid="submit-self"
        >
          {t('submit')}
        </Button>
      </div>
      <p className="text-callout text-text-2">{t('submitHint')}</p>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('confirmTitle')}
        description={t('confirmText')}
        confirmLabel={t('confirmSubmit')}
        onConfirm={() =>
          submit.mutate({
            reviewId: review.reviewId,
            payload: { answers, rating },
            submit: true,
          })
        }
      />
    </div>
  );
}

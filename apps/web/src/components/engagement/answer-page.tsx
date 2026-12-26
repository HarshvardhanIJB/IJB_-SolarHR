'use client';

import {
  Banner,
  Button,
  Card,
  Checkbox,
  DescriptionList,
  EmptyState,
  Page,
  PageHeader,
  PageSkeleton,
  ProgressBar,
  RadioGroup,
  Textarea,
  toast,
} from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useErrorText, type SurveyForm } from './hooks';

type Answer = number | number[] | string;

/**
 * Answering a survey, one question a screen. Before the first question it says whether the answer is
 * anonymous, what is kept with it and who reads results. Answers live only in this page until sent.
 */
export function AnswerPage({ surveyId }: { surveyId: string }) {
  const t = useTranslations('engagement.answer');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const form = trpc.engagement.surveys.form.useQuery(
    { id: surveyId },
    // A refetch must never move somebody who is typing.
    { retry: false, refetchOnWindowFocus: false },
  );
  if (form.isLoadingError) {
    return (
      <Page width="reading">
        <PageHeader title={t('meta')} back={{ href: '/staff/surveys', label: t('toList') }} />
        <LoadError query={form} title={tc('loadFailed')}>
          {errorText(form.error)}
        </LoadError>
      </Page>
    );
  }
  if (!form.data) return <PageSkeleton kind="record" label={tc('loading')} />;
  return (
    <Page width="reading">
      <PageHeader title={form.data.title} back={{ href: '/staff/surveys', label: t('toList') }} />
      <Flow form={form.data} />
    </Page>
  );
}

function Flow({ form }: { form: SurveyForm }) {
  const t = useTranslations('engagement.answer');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  /** -1 is the notice before the first question. */
  const [step, setStep] = useState(-1);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [sent, setSent] = useState(false);
  // Each new question takes focus, so keyboard and screen-reader users land on it.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (step >= 0) heading.current?.focus();
  }, [step]);
  const submit = trpc.engagement.surveys.submit.useMutation({
    onSuccess: () => {
      setSent(true);
      setAnswers({});
      void utils.engagement.surveys.mine.invalidate();
      void utils.engagement.home.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });

  if (sent || form.answered) {
    return (
      <EmptyState
        illustration="done"
        title={sent ? t('doneTitle') : t('already')}
        description={form.anonymous ? t('doneBody') : t('doneNamedBody')}
        action={
          <Button asChild variant="secondary">
            <Link href="/staff/surveys">{t('toList')}</Link>
          </Button>
        }
      />
    );
  }

  if (step < 0) return <Notice form={form} onStart={() => setStep(0)} />;

  const question = form.questions[step]!;
  const value = answers[question.id];
  const empty =
    value === undefined ||
    (typeof value === 'string' && value.trim() === '') ||
    (Array.isArray(value) && value.length === 0);
  const last = step === form.questions.length - 1;
  const set = (next: Answer) => setAnswers((a) => ({ ...a, [question.id]: next }));
  const scale = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const points = question.kind === 'scale' ? scale(1, 5) : scale(0, 10);
  /** One tab stop for the scale; the arrows move and choose, as in a radio group. */
  const onScaleKey = (event: KeyboardEvent<HTMLElement>, index: number) => {
    const end = points.length - 1;
    let next: number;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown')
      next = index === end ? 0 : index + 1;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp')
      next = index === 0 ? end : index - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = end;
    else return;
    event.preventDefault();
    set(points[next]!);
    const radios =
      event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]');
    radios?.item(next).focus();
  };

  return (
    <Card data-testid="question">
      <ProgressBar
        value={Math.round((100 * (step + 1)) / form.questions.length)}
        label={t('progress', { current: step + 1, total: form.questions.length })}
      />
      <p className="mt-3 text-callout text-text-2" aria-hidden="true">
        {t('progress', { current: step + 1, total: form.questions.length })}
      </p>
      <h2
        ref={heading}
        tabIndex={-1}
        className="mb-4 mt-1 rounded-control text-title-2 outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
        id={`q-${question.id}`}
      >
        {question.prompt}
      </h2>
      {(question.kind === 'scale' || question.kind === 'nps') && (
        <div role="radiogroup" aria-labelledby={`q-${question.id}`}>
          <div
            className={
              question.kind === 'scale' ? 'grid grid-cols-5 gap-2' : 'grid grid-cols-6 gap-2'
            }
          >
            {points.map((n, index) => (
              <Button
                key={n}
                role="radio"
                aria-checked={value === n}
                tabIndex={(typeof value === 'number' ? value === n : index === 0) ? 0 : -1}
                onKeyDown={(e) => onScaleKey(e, index)}
                variant={value === n ? 'primary' : 'secondary'}
                size="lg"
                className="px-0"
                onClick={() => set(n)}
              >
                {n}
              </Button>
            ))}
          </div>
          <div className="mt-2 flex justify-between gap-4 text-callout text-text-2">
            <span>{question.kind === 'scale' ? t('low') : t('never')}</span>
            <span>{question.kind === 'scale' ? t('high') : t('always')}</span>
          </div>
        </div>
      )}
      {question.kind === 'single' && (
        <RadioGroup
          key={question.id}
          aria-labelledby={`q-${question.id}`}
          variant="cards"
          value={typeof value === 'number' ? String(value) : ''}
          onValueChange={(v) => set(Number(v))}
          options={question.options.map((label, i) => ({ value: String(i), label }))}
        />
      )}
      {question.kind === 'multiple' && (
        <div role="group" aria-labelledby={`q-${question.id}`} className="flex flex-col gap-3">
          {question.options.map((label, i) => {
            const chosen = Array.isArray(value) ? value : [];
            return (
              <Checkbox
                key={`${question.id}-${i}`}
                label={label}
                checked={chosen.includes(i)}
                onCheckedChange={(on) =>
                  set(on === true ? [...chosen, i] : chosen.filter((x) => x !== i))
                }
              />
            );
          })}
        </div>
      )}
      {question.kind === 'text' && (
        <Textarea
          key={question.id}
          aria-label={t('comment')}
          rows={5}
          maxLength={1000}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => set(e.target.value)}
        />
      )}
      {question.required && empty && (
        <p className="mt-3 text-callout text-text-2">{t('required')}</p>
      )}
      <div className="mt-6 flex justify-between gap-3">
        <Button variant="ghost" onClick={() => setStep(step - 1)}>
          {t('back')}
        </Button>
        {last ? (
          <Button
            variant="primary"
            loading={submit.isPending}
            disabled={question.required && empty}
            onClick={() => submit.mutate({ surveyId: form.id, answers })}
          >
            {t('send')}
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={question.required && empty}
            onClick={() => setStep(step + 1)}
          >
            {t('next')}
          </Button>
        )}
      </div>
    </Card>
  );
}

function Notice({ form, onStart }: { form: SurveyForm; onStart: () => void }) {
  const t = useTranslations('engagement.answer');
  const ta = useTranslations('engagement.attribute');
  return (
    <div className="flex flex-col gap-4" data-testid="survey-notice">
      {form.intro && <p className="whitespace-pre-wrap text-body">{form.intro}</p>}
      <Banner
        tone={form.anonymous ? 'info' : 'warning'}
        title={form.anonymous ? t('anonymousTitle') : t('namedTitle')}
      >
        {form.anonymous ? t('anonymousBody') : t('namedBody')}
      </Banner>
      <Card>
        {form.anonymous && (
          <>
            <h2 className="mb-2 text-headline">{t('kept')}</h2>
            {form.kept.length === 0 ? (
              <p className="text-body">{t('nothingKept')}</p>
            ) : (
              <DescriptionList
                items={form.kept.map((k) => ({
                  label: ta(k.attribute),
                  value: k.value ?? t('notKept'),
                }))}
              />
            )}
          </>
        )}
        <p className="mt-3 text-callout text-text-2">
          {form.anonymous ? t('who', { count: form.minGroupSize }) : t('whoNamed')}
        </p>
      </Card>
      <div>
        <Button variant="primary" size="lg" onClick={onStart}>
          {t('start')}
        </Button>
      </div>
    </div>
  );
}

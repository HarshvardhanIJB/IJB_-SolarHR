'use client';

import {
  Badge,
  Card,
  DescriptionList,
  Field,
  ProgressBar,
  RadioGroup,
  Textarea,
  cn,
  type AutosaveState,
  type Tone,
} from '@solarhr/ui';
import type { CycleStatus, RatingStep, TemplateQuestion } from '@solarhr/module-performance/client';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { dayFirst, useDay } from '../hooks';
import type { GoalView, ReviewView } from '../hooks';

/** How long the person stops typing before a draft is saved. */
export const AUTOSAVE_MS = 800;

/** "2026-09-30" of an instant, in the organisation's time zone (never the UTC date of the instant). */
export function instantDay(iso: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(iso));
}

/** "30 Sep 2026" of a stored instant (when something was submitted, decided or amended). */
export function useInstantDay() {
  return useCallback(
    (iso: string | null | undefined) => (iso ? dayFirst(instantDay(iso)) : '—'),
    [],
  );
}

export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * Saves a draft a moment after the last change (and not at all while nothing changed since the
 * last save). `save` must send the value as a draft; the Submit button is a separate action.
 */
export function useAutosave<T>({
  value,
  enabled,
  save,
  debounceMs,
}: {
  value: T;
  enabled: boolean;
  save: (value: T) => Promise<unknown>;
  debounceMs: number;
}): { state: AutosaveState; error: unknown } {
  const [state, setState] = useState<AutosaveState>('idle');
  const [error, setError] = useState<unknown>(null);
  const key = JSON.stringify(value);
  const baseline = useRef(key);
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });
  useEffect(() => {
    if (!enabled || key === baseline.current) return;
    const timer = setTimeout(() => {
      setState('saving');
      saveRef.current(JSON.parse(key) as T).then(
        () => {
          baseline.current = key;
          setError(null);
          setState('saved');
        },
        (failure: unknown) => {
          setError(failure);
          setState('error');
        },
      );
    }, debounceMs);
    return () => clearTimeout(timer);
  }, [key, enabled, debounceMs]);
  return { state, error };
}

const STATUS_TONE: Record<CycleStatus, Tone> = {
  draft: 'neutral',
  open: 'accent',
  calibration: 'warning',
  released: 'positive',
  closed: 'neutral',
};

export function CycleStatusBadge({ status }: { status: CycleStatus }) {
  const t = useTranslations('performance.common.status');
  return (
    <Badge tone={STATUS_TONE[status]}>
      <span data-testid="cycle-status" data-status={status}>
        {t(status)}
      </span>
    </Badge>
  );
}

/** The dates of the stages of a cycle. */
export function StageDates({ cycle }: { cycle: ReviewView['cycle'] }) {
  const t = useTranslations('performanceReviews.common');
  const day = useDay();
  return (
    <div data-testid="stage-dates">
      <DescriptionList
        columns={2}
        items={[
          { label: t('selfDue'), value: <span className="num">{day(cycle.selfDueOn)}</span> },
          { label: t('peersDue'), value: <span className="num">{day(cycle.peerDueOn)}</span> },
          { label: t('managerDue'), value: <span className="num">{day(cycle.managerDueOn)}</span> },
          {
            label: t('releasePlanned'),
            value: <span className="num">{day(cycle.plannedReleaseOn)}</span>,
          },
        ]}
      />
    </div>
  );
}

/** The rating scale as radio cards: one step chosen. */
export function RatingPicker({
  scale,
  value,
  onChange,
  label,
  testId,
  disabled = false,
}: {
  scale: RatingStep[];
  value: number | null;
  onChange: (value: number) => void;
  label: string;
  testId: string;
  disabled?: boolean;
}) {
  return (
    <RadioGroup
      aria-label={label}
      variant="cards"
      value={value === null ? '' : String(value)}
      onValueChange={(next) => onChange(Number(next))}
      disabled={disabled}
      data-testid={testId}
      options={scale.map((step) => ({
        value: String(step.value),
        label: (
          <>
            <span className="num">{step.value}</span> · {step.label}
          </>
        ),
        description: step.description,
      }))}
    />
  );
}

/** The rating scale shown as steps, the given one marked. */
export function RatingSteps({
  scale,
  value,
  testId = 'rating-steps',
}: {
  scale: RatingStep[];
  value: number | null;
  testId?: string;
}) {
  const t = useTranslations('performanceReviews.common');
  return (
    <ol aria-label={t('scale')} className="flex flex-wrap gap-2" data-testid={testId}>
      {scale.map((step) => {
        const on = step.value === value;
        return (
          <li
            key={step.value}
            aria-current={on ? 'step' : undefined}
            data-selected={on}
            className={cn(
              'flex min-h-10 items-center gap-2 rounded-control border px-3 py-1 text-callout',
              on
                ? 'border-transparent bg-accent-fill font-medium text-on-accent'
                : 'border-border text-text-2',
            )}
          >
            <span className="num font-medium">{step.value}</span>
            <span>{step.label}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** The questions of one section as textareas and a rating choice. */
export function QuestionFields({
  questions,
  section,
  scale,
  answers,
  rating,
  onAnswer,
  onRating,
  missing,
  testPrefix,
  disabled = false,
}: {
  questions: TemplateQuestion[];
  section: TemplateQuestion['section'];
  scale: RatingStep[];
  answers: Record<string, string>;
  rating: number | null;
  onAnswer: (key: string, value: string) => void;
  onRating: (value: number) => void;
  /** Keys of required questions to mark as still empty. */
  missing: readonly string[];
  testPrefix: string;
  disabled?: boolean;
}) {
  const t = useTranslations('performanceReviews.common');
  const own = questions.filter((q) => q.section === section);
  const mark = (q: TemplateQuestion) =>
    q.required ? (
      <>
        {q.prompt}
        <span className="ml-1 text-negative-ink" aria-hidden="true">
          *
        </span>
      </>
    ) : (
      q.prompt
    );
  return (
    <div className="flex flex-col gap-5">
      {own.some((q) => q.required) && (
        <p className="text-callout text-text-2">{t('requiredLegend')}</p>
      )}
      {own.map((q) =>
        q.kind === 'text' ? (
          <Field
            key={q.key}
            label={mark(q)}
            required={q.required}
            optionalLabel={t('optional')}
            error={missing.includes(q.key) ? t('requiredError') : undefined}
          >
            <Textarea
              value={answers[q.key] ?? ''}
              onChange={(event) => onAnswer(q.key, event.target.value)}
              disabled={disabled}
              maxLength={4000}
              rows={5}
              data-testid={`${testPrefix}-${q.key}`}
            />
          </Field>
        ) : (
          <fieldset key={q.key} className="flex min-w-0 flex-col gap-1.5">
            <legend className="mb-1.5 text-callout font-medium">
              {mark(q)}
              {!q.required && <span className="ml-1 font-normal text-text-2">{t('optional')}</span>}
            </legend>
            <RatingPicker
              scale={scale}
              value={rating}
              onChange={onRating}
              label={q.prompt}
              testId={`${testPrefix}-${q.key}`}
              disabled={disabled}
            />
            {missing.includes(q.key) && (
              <p role="alert" className="text-callout text-negative-ink">
                {t('requiredError')}
              </p>
            )}
          </fieldset>
        ),
      )}
    </div>
  );
}

export function AnswerBlock({
  prompt,
  text,
  testId,
}: {
  prompt: string;
  text: string;
  testId: string;
}) {
  const t = useTranslations('performanceReviews.common');
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      <h4 className="text-callout font-medium text-text-2">{prompt}</h4>
      {text.trim() === '' ? (
        <p className="text-body text-text-2">{t('noAnswer')}</p>
      ) : (
        <p className="whitespace-pre-wrap text-body">{text}</p>
      )}
    </div>
  );
}

/** The answers of one section, read-only (a submitted review, a peer's words). */
export function AnswersReadOnly({
  questions,
  section,
  scale,
  answers,
  rating,
  testPrefix,
}: {
  questions: TemplateQuestion[];
  section: TemplateQuestion['section'];
  scale: RatingStep[];
  answers: Record<string, string>;
  rating: number | null;
  testPrefix: string;
}) {
  const t = useTranslations('performanceReviews.common');
  return (
    <div className="flex flex-col gap-4">
      {questions
        .filter((q) => q.section === section)
        .map((q) =>
          q.kind === 'text' ? (
            <AnswerBlock
              key={q.key}
              prompt={q.prompt}
              text={answers[q.key] ?? ''}
              testId={`${testPrefix}-${q.key}`}
            />
          ) : (
            <div
              key={q.key}
              className="flex flex-col gap-1.5"
              data-testid={`${testPrefix}-${q.key}`}
            >
              <h4 className="text-callout font-medium text-text-2">{q.prompt}</h4>
              {rating === null ? (
                <p className="text-body text-text-2">{t('noRating')}</p>
              ) : (
                <RatingSteps scale={scale} value={rating} testId={`${testPrefix}-${q.key}-steps`} />
              )}
            </div>
          ),
        )}
    </div>
  );
}

/** What peers wrote, one card each. Anonymous peers have no name: they are "a colleague". */
export function PeerAnswerList({
  peers,
  questions,
  scale,
}: {
  peers: ReviewView['peerAnswers'];
  questions: TemplateQuestion[];
  scale: RatingStep[];
}) {
  const t = useTranslations('performanceReviews.common');
  return (
    <ul className="flex flex-col gap-3" data-testid="peer-answers">
      {peers.map((peer, index) => (
        <li key={index}>
          <Card padding="md" data-testid="peer-answer">
            <h4 className="mb-3 text-headline" data-testid="peer-author">
              {peer.authorName ?? t('aColleague')}
            </h4>
            <AnswersReadOnly
              questions={questions}
              section="peer"
              scale={scale}
              answers={peer.answers}
              rating={peer.rating}
              testPrefix={`peer-${index}`}
            />
          </Card>
        </li>
      ))}
    </ul>
  );
}

/** The person's goals in the cycle, as context for the review. */
export function GoalsContext({ goals }: { goals: GoalView[] }) {
  const t = useTranslations('performanceReviews.common');
  const tc = useTranslations('performance.common');
  if (goals.length === 0) {
    return (
      <p className="text-callout text-text-2" data-testid="goals-empty">
        {t('goalsEmpty')}
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-3" data-testid="review-goals">
      {goals.map((goal) => (
        <li
          key={goal.id}
          className="flex flex-col gap-1.5 rounded-card border border-border bg-surface p-3"
          data-testid="review-goal"
          data-id={goal.id}
        >
          <div className="flex items-start justify-between gap-3">
            <Link
              href={`/staff/performance/goals/${goal.id}`}
              className="min-w-0 rounded-control text-body font-medium text-accent-ink hover:underline focus-visible:outline-2 focus-visible:outline-accent"
            >
              {goal.title}
            </Link>
            <span className="num shrink-0 text-callout text-text-2">
              {tc('progress', { pct: goal.progressPct })}
            </span>
          </div>
          <ProgressBar value={goal.progressPct / 100} label={goal.title} />
        </li>
      ))}
    </ul>
  );
}

/** A rating as "4 · Exceeds" (or the bare number when the scale does not name it). */
export function ratingText(scale: RatingStep[], value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  const label = scale.find((step) => step.value === value)?.label;
  return label ? `${value} · ${label}` : String(value);
}

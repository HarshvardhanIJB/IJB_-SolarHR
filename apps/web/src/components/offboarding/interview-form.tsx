'use client';

import { Button, Field, SegmentedControl, Textarea, toast } from '@solarhr/ui';
import type { InterviewQuestion } from '@solarhr/module-offboarding/pure';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useNs } from '../records/shared';
import { useExitFail } from './shared';

/** The exit interview's questions, from the policy; the person answers, or HR for them. */
export function InterviewForm({
  caseId,
  questions,
  onBehalf = false,
}: {
  caseId: string;
  questions: InterviewQuestion[];
  onBehalf?: boolean;
}) {
  const t = useNs('offboarding.interview');
  const fail = useExitFail();
  const utils = trpc.useUtils();
  const answer = trpc.offboarding.mine.answer.useMutation();
  const record = trpc.offboarding.interview.record.useMutation();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const set = (key: string, value: string) => setAnswers((a) => ({ ...a, [key]: value }));
  const complete = questions.every((q) => (answers[q.key] ?? '').trim().length > 0);
  const mutation = onBehalf ? record : answer;
  return (
    <div className="flex flex-col gap-4" data-testid="interview-form">
      {onBehalf && <p className="text-callout text-text-2">{t('recordHint')}</p>}
      {questions.map((q) => (
        <Field key={q.key} label={q.text}>
          {q.kind === 'text' ? (
            <Textarea
              value={answers[q.key] ?? ''}
              onChange={(e) => set(q.key, e.target.value)}
              maxLength={2000}
              data-testid={`answer-${q.key}`}
            />
          ) : (
            <SegmentedControl
              aria-label={q.text}
              value={answers[q.key] ?? ''}
              onValueChange={(v) => set(q.key, v)}
              options={
                q.kind === 'yes_no'
                  ? [
                      { value: 'yes', label: t('yes') },
                      { value: 'no', label: t('no') },
                    ]
                  : ['1', '2', '3', '4', '5'].map((n) => ({ value: n, label: n }))
              }
            />
          )}
        </Field>
      ))}
      <div>
        <Button
          variant="primary"
          disabled={!complete}
          loading={mutation.isPending}
          onClick={() =>
            mutation.mutate(
              { caseId, answers },
              {
                onSuccess: () => {
                  toast({ title: t('thanks'), tone: 'positive' });
                  void utils.offboarding.invalidate();
                  void utils.home.invalidate();
                },
                onError: fail,
              },
            )
          }
          data-testid="interview-send"
        >
          {t('send')}
        </Button>
      </div>
    </div>
  );
}

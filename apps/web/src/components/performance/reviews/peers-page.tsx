'use client';

import {
  AutosaveStatus,
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Page,
  PageHeader,
  Skeleton,
  toast,
  type Tone,
} from '@solarhr/ui';
import { missingAnswers } from '@solarhr/module-performance/client';
import { ChevronDown } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useMemo, useState, type ReactNode } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useDay, useErrorText } from '../hooks';
import type { PeerRequest } from '../hooks';
import { AUTOSAVE_MS, AnswersReadOnly, QuestionFields, useAutosave } from './common';

/*
 * TESTIDS: peer-feedback-page, peer-requests, peer-empty, peer-request (data-status), peer-toggle,
 * peer-status, peer-visibility, peer-answer-<key>, peer-autosave, submit-peer, peer-submitted
 */

const STATUS_TONE: Record<PeerRequest['status'], Tone> = {
  todo: 'neutral',
  draft: 'accent',
  submitted: 'positive',
};

/** Feedback asked of the signed-in person about colleagues: one card per request. */
export function PeersPage() {
  const t = useTranslations('performanceReviews.peerFeedback');
  const errorText = useErrorText();
  const list = trpc.performance.reviews.peers.list.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
  });

  let body: ReactNode;
  if (list.isLoading) {
    body = (
      <div className="flex flex-col gap-3">
        <Skeleton className="h-24" rounded="card" />
        <Skeleton className="h-24" rounded="card" />
      </div>
    );
  } else if (!list.data) {
    body = <LoadError query={list} title={errorText(list.error)} />;
  } else if (list.data.length === 0) {
    body = (
      <div data-testid="peer-empty">
        <EmptyState illustration="people" title={t('emptyTitle')} description={t('emptyText')} />
      </div>
    );
  } else {
    body = (
      <ul className="flex flex-col gap-4" data-testid="peer-requests">
        {list.data.map((request, index) => (
          <li key={request.nominationId}>
            <PeerCard request={request} startOpen={index === 0 && request.status !== 'submitted'} />
          </li>
        ))}
      </ul>
    );
  }

  return (
    <Page width="reading">
      <div data-testid="peer-feedback-page">
        <PageHeader title={t('title')} subtitle={t('subtitle')} />
        {list.isError && list.data && (
          <div className="mb-4">
            <LoadError query={list} title={errorText(list.error)} />
          </div>
        )}
        {body}
      </div>
    </Page>
  );
}

function PeerCard({ request, startOpen }: { request: PeerRequest; startOpen: boolean }) {
  const t = useTranslations('performanceReviews.peerFeedback');
  const status = useTranslations('performanceReviews.peerFeedback.status');
  const day = useDay();
  const [open, setOpen] = useState(startOpen);
  const panelId = useId();
  return (
    <Card padding="none" data-testid="peer-request" data-status={request.status}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-14 w-full items-start justify-between gap-3 rounded-card p-5 text-left outline-none focus-visible:outline-2 focus-visible:outline-accent"
        data-testid="peer-toggle"
      >
        <span className="min-w-0">
          <span className="block text-headline">{t('about', { name: request.subjectName })}</span>
          <span className="block text-callout text-text-2">
            {request.cycleName} · {t('dueOn', { date: day(request.dueOn) })}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <Badge tone={STATUS_TONE[request.status]}>
            <span data-testid="peer-status">{status(request.status)}</span>
          </Badge>
          <ChevronDown
            aria-hidden="true"
            className={open ? 'size-4 rotate-180 text-text-2' : 'size-4 text-text-2'}
          />
        </span>
      </button>
      {open && (
        <div id={panelId} className="flex flex-col gap-4 border-t border-border p-5">
          <p className="text-callout text-text-2" data-testid="peer-visibility">
            {request.named ? t('named', { name: request.subjectName }) : t('anonymous')}{' '}
            {t('afterRelease')}
          </p>
          {request.status === 'submitted' ? (
            <>
              <p className="text-callout text-positive-ink" data-testid="peer-submitted">
                {t('submittedNote')}
              </p>
              <AnswersReadOnly
                questions={request.questions}
                section="peer"
                scale={request.ratingScale}
                answers={request.answers}
                rating={request.rating}
                testPrefix="peer-answer"
              />
            </>
          ) : (
            <PeerEditor request={request} />
          )}
        </div>
      )}
    </Card>
  );
}

function PeerEditor({ request }: { request: PeerRequest }) {
  const t = useTranslations('performanceReviews.peerFeedback');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [answers, setAnswers] = useState<Record<string, string>>(() => ({ ...request.answers }));
  const [rating, setRating] = useState<number | null>(() => request.rating);
  const [tried, setTried] = useState(false);
  const [confirm, setConfirm] = useState(false);

  const saveDraft = trpc.performance.reviews.peers.save.useMutation();
  const submit = trpc.performance.reviews.peers.save.useMutation({
    onSuccess: () => {
      setConfirm(false);
      toast({ title: t('submittedToast'), tone: 'positive' });
      void utils.performance.reviews.peers.list.invalidate();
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
        nominationId: request.nominationId,
        payload: { answers: value.answers, rating: value.rating },
        submit: false,
      }),
  });

  const missing = missingAnswers(request.questions, 'peer', answers, rating);
  return (
    <div className="flex flex-col gap-5">
      <QuestionFields
        questions={request.questions}
        section="peer"
        scale={request.ratingScale}
        answers={answers}
        rating={rating}
        onAnswer={(key, value) => setAnswers((prev) => ({ ...prev, [key]: value }))}
        onRating={setRating}
        missing={tried ? missing : []}
        testPrefix="peer-answer"
      />
      {autosave.state === 'error' && <Banner tone="negative" title={errorText(autosave.error)} />}
      {submit.isError && <Banner tone="negative" title={errorText(submit.error)} />}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span data-testid="peer-autosave">
          <AutosaveStatus state={autosave.state} />
        </span>
        <Button
          variant="primary"
          loading={submit.isPending}
          onClick={() => {
            setTried(true);
            if (missing.length === 0) setConfirm(true);
          }}
          data-testid="submit-peer"
        >
          {t('submit')}
        </Button>
      </div>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('confirmTitle', { name: request.subjectName })}
        description={request.named ? t('confirmNamed') : t('confirmAnonymous')}
        confirmLabel={t('confirmSubmit')}
        onConfirm={() =>
          submit.mutate({
            nominationId: request.nominationId,
            payload: { answers, rating },
            submit: true,
          })
        }
      />
    </div>
  );
}

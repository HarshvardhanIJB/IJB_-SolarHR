'use client';

import {
  AutosaveStatus,
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  DescriptionList,
  Field,
  Input,
  PageSkeleton,
  RecordPage,
  TabPanel,
  Timeline,
  toast,
  type TimelineItem,
} from '@solarhr/ui';
import { missingAnswers } from '@solarhr/module-performance/client';
import { Check, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../../trpc/client';
import { useErrorText } from '../hooks';
import type { ReviewView } from '../hooks';
import {
  AUTOSAVE_MS,
  AnswersReadOnly,
  CycleStatusBadge,
  GoalsContext,
  PeerAnswerList,
  QuestionFields,
  StageDates,
  ratingText,
  useAutosave,
  useInstantDay,
} from './common';
import { LoadError } from '../../load-error';

/*
 * TESTIDS: review-record, record-banner-manager-changed, record-excluded, tab-panel-self,
 * tab-panel-goals, tab-panel-peers, tab-panel-review, tab-panel-calibration, record-self,
 * record-self-missing, review-goals, peer-decisions, nomination (data-status), approve-peer,
 * decline-peer, decline-reason, confirm-decline, cancel-decline, peer-answers, manager-editor,
 * manager-answer-<key>, manager-autosave, submit-manager, manager-submitted, manager-not-written,
 * manager-hr-readonly, calibration-trail, record-aside
 */

/** One review as the manager (or HR, read-only) reads and writes it. */
export function ReviewRecord({ reviewId }: { reviewId: string }) {
  const t = useTranslations('performanceReviews.record');
  const tc = useTranslations('performance.common');
  const errorText = useErrorText();
  const query = trpc.performance.reviews.get.useQuery(
    { reviewId },
    { retry: false, refetchOnWindowFocus: false },
  );

  if (query.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (!query.data) {
    return (
      <div className="p-6">
        <LoadError query={query} title={errorText(query.error)} />
      </div>
    );
  }
  const review = query.data;
  const { person } = review;
  const subtitle = [person.departmentName, person.gradeLabel].filter(Boolean).join(' · ');
  const tabs = [
    { value: 'self', label: t('tabSelf') },
    { value: 'goals', label: t('tabGoals'), count: review.goals.length },
    { value: 'peers', label: t('tabPeers'), count: review.nominations.length },
    { value: 'review', label: t('tabReview') },
    ...(review.calibrations.length > 0
      ? [{ value: 'calibration', label: t('tabCalibration'), count: review.calibrations.length }]
      : []),
  ];
  const managerNames = [
    ...(review.managerName ? [{ label: t('managerOnCutOff'), value: review.managerName }] : []),
    ...(review.managerChanged && review.currentManagerName
      ? [{ label: t('managerNow'), value: review.currentManagerName }]
      : []),
  ];

  return (
    <div data-testid="review-record">
      <RecordPage
        notice={query.isError && <LoadError query={query} title={errorText(query.error)} />}
        header={{
          title: person.name,
          subtitle: subtitle || review.cycle.name,
          back: { href: '/staff/performance/team', label: t('back') },
          meta: (
            <>
              <CycleStatusBadge status={review.cycle.status} />
              <Badge tone="neutral" icon={false}>
                {review.cycle.name}
              </Badge>
              {review.managerChanged && (
                <div className="basis-full" data-testid="record-banner-manager-changed">
                  <Banner
                    tone="info"
                    title={tc('managerChangedForManager', {
                      person: person.name,
                      manager: review.managerName ?? '—',
                      current: review.currentManagerName ?? '—',
                    })}
                  />
                </div>
              )}
              {review.state === 'excluded' && (
                <div className="basis-full" data-testid="record-excluded">
                  <Banner tone="warning" title={t('excludedTitle')}>
                    {review.excludedReason ?? t('excludedNoReason')}
                  </Banner>
                </div>
              )}
            </>
          ),
        }}
        tabs={tabs}
        aside={
          <Card padding="md" data-testid="record-aside">
            <h2 className="mb-3 text-headline">{t('cycleTitle')}</h2>
            <StageDates cycle={review.cycle} />
            {managerNames.length > 0 && (
              <div className="mt-4 border-t border-border pt-4">
                <DescriptionList items={managerNames} />
              </div>
            )}
          </Card>
        }
      >
        <TabPanel value="self" data-testid="tab-panel-self">
          <SelfPanel review={review} />
        </TabPanel>
        <TabPanel value="goals" data-testid="tab-panel-goals">
          <GoalsContext goals={review.goals} />
        </TabPanel>
        <TabPanel value="peers" data-testid="tab-panel-peers">
          <PeersPanel review={review} />
        </TabPanel>
        <TabPanel value="review" data-testid="tab-panel-review">
          <ManagerPanel review={review} />
        </TabPanel>
        {review.calibrations.length > 0 && (
          <TabPanel value="calibration" data-testid="tab-panel-calibration">
            <CalibrationPanel review={review} />
          </TabPanel>
        )}
      </RecordPage>
    </div>
  );
}

function SelfPanel({ review }: { review: ReviewView }) {
  const t = useTranslations('performanceReviews.record');
  const instant = useInstantDay();
  if (review.self?.status !== 'submitted') {
    return (
      <p className="text-body text-text-2" data-testid="record-self-missing">
        {t('selfNotSubmitted', { name: review.person.name })}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-4" data-testid="record-self">
      <p className="text-callout text-text-2">
        {t('selfSubmittedOn', { date: instant(review.self.submittedAt) })}
      </p>
      <AnswersReadOnly
        questions={review.template.questions}
        section="self"
        scale={review.template.ratingScale}
        answers={review.self.answers}
        rating={review.self.rating}
        testPrefix="self-answer"
      />
    </div>
  );
}

function PeersPanel({ review }: { review: ReviewView }) {
  const t = useTranslations('performanceReviews.record');
  const status = useTranslations('performance.common.nominationStatus');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [declining, setDeclining] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);

  const decide = trpc.performance.reviews.decidePeer.useMutation({
    onSuccess: (_data, variables) => {
      toast({
        title: variables.decision === 'approved' ? t('approvedToast') : t('declinedToast'),
        tone: 'positive',
      });
      setDeclining(null);
      setReason('');
      setTried(false);
      void utils.performance.reviews.get.invalidate({ reviewId: review.reviewId });
      void utils.performance.reviews.team.invalidate();
      void utils.performance.work.invalidate();
    },
  });

  const approved = review.nominations.filter((n) => n.status === 'approved').length;
  const pending = review.nominations.filter((n) => n.status === 'nominated').length;
  const submitted = review.nominations.filter((n) => n.submitted === true).length;
  const reasonShort = reason.trim().length < 5;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1 text-callout text-text-2">
        <p data-testid="peers-summary">{t('peersSummary', { approved, pending, submitted })}</p>
        <p>
          {review.template.peersNamed
            ? t('personSeesNamed', { name: review.person.name })
            : t('personSeesAnonymous', { name: review.person.name })}
        </p>
        <p>{t('peersRule', { min: review.template.peersMin, max: review.template.peersMax })}</p>
      </div>

      {decide.isError && <Banner tone="negative" title={errorText(decide.error)} />}

      {review.nominations.length === 0 ? (
        <p className="text-body text-text-2" data-testid="nominations-empty">
          {t('noNominations', { name: review.person.name })}
        </p>
      ) : (
        <ul
          className="flex flex-col gap-2"
          aria-label={t('nominationsLabel')}
          data-testid="peer-decisions"
        >
          {review.nominations.map((n) => (
            <li
              key={n.id}
              className="flex flex-col gap-3 rounded-card border border-border bg-surface p-3"
              data-testid="nomination"
              data-status={n.status}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-body font-medium">{n.peerName}</p>
                  {n.status === 'declined' && n.reason && (
                    <p className="text-callout text-text-2">
                      {t('declinedReason', { reason: n.reason })}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    tone={
                      n.status === 'approved'
                        ? 'positive'
                        : n.status === 'declined'
                          ? 'negative'
                          : 'accent'
                    }
                  >
                    {status(n.status)}
                  </Badge>
                  {n.status === 'approved' && n.submitted !== null && (
                    <Badge tone={n.submitted ? 'positive' : 'neutral'}>
                      {n.submitted ? t('feedbackIn') : t('feedbackWaiting')}
                    </Badge>
                  )}
                  {n.status === 'nominated' && review.can.decidePeers && declining !== n.id && (
                    <>
                      <Button
                        size="sm"
                        leading={<Check />}
                        loading={
                          decide.isPending &&
                          decide.variables?.nominationId === n.id &&
                          decide.variables.decision === 'approved'
                        }
                        onClick={() => decide.mutate({ nominationId: n.id, decision: 'approved' })}
                        aria-label={t('approveLabel', { name: n.peerName })}
                        data-testid="approve-peer"
                      >
                        {t('approve')}
                      </Button>
                      <Button
                        size="sm"
                        variant="destructive"
                        leading={<X />}
                        onClick={() => {
                          setDeclining(n.id);
                          setReason('');
                          setTried(false);
                        }}
                        aria-label={t('declineLabel', { name: n.peerName })}
                        data-testid="decline-peer"
                      >
                        {t('decline')}
                      </Button>
                    </>
                  )}
                </div>
              </div>
              {declining === n.id && (
                <div className="flex flex-col gap-3 border-t border-border pt-3">
                  <Field
                    label={t('declineReason')}
                    hint={t('declineHint')}
                    required
                    error={tried && reasonShort ? t('declineReasonShort') : undefined}
                  >
                    <Input
                      value={reason}
                      onChange={(event) => setReason(event.target.value)}
                      maxLength={500}
                      data-testid="decline-reason"
                    />
                  </Field>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="destructive"
                      loading={decide.isPending}
                      onClick={() => {
                        setTried(true);
                        if (!reasonShort)
                          decide.mutate({
                            nominationId: n.id,
                            decision: 'declined',
                            reason: reason.trim(),
                          });
                      }}
                      data-testid="confirm-decline"
                    >
                      {t('confirmDecline')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setDeclining(null)}
                      data-testid="cancel-decline"
                    >
                      {t('cancelDecline')}
                    </Button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <section className="flex flex-col gap-3" aria-labelledby="peer-answers-title">
        <h3 id="peer-answers-title" className="text-headline">
          {t('peerAnswersTitle')}
        </h3>
        {review.peerAnswers.length === 0 ? (
          <p className="text-body text-text-2" data-testid="peer-answers-none">
            {t('peerAnswersNone')}
          </p>
        ) : (
          <PeerAnswerList
            peers={review.peerAnswers}
            questions={review.template.questions}
            scale={review.template.ratingScale}
          />
        )}
      </section>
    </div>
  );
}

function ManagerPanel({ review }: { review: ReviewView }) {
  const t = useTranslations('performanceReviews.record');
  const instant = useInstantDay();
  if (review.can.writeManager) return <ManagerEditor key={review.reviewId} review={review} />;

  const hrReadOnly = review.relations.includes('hr');
  const { questions, ratingScale } = review.template;
  const manager = review.manager;
  return (
    <div className="flex flex-col gap-4">
      {hrReadOnly && (
        <p className="text-callout text-text-2" data-testid="manager-hr-readonly">
          {t('hrReadOnly')}
        </p>
      )}
      {manager?.status === 'submitted' ? (
        <>
          <p className="text-callout text-positive-ink" data-testid="manager-submitted">
            {t('managerSubmittedOn', { date: instant(manager.submittedAt) })}
          </p>
          <AnswersReadOnly
            questions={questions}
            section="manager"
            scale={ratingScale}
            answers={manager.answers}
            rating={manager.rating ?? review.managerRating}
            testPrefix="manager-answer"
          />
          {review.finalRating !== null && review.finalRating !== review.managerRating && (
            <p className="text-callout text-text-2" data-testid="final-rating">
              {t('finalRating', { rating: ratingText(ratingScale, review.finalRating) })}
            </p>
          )}
        </>
      ) : (
        <p className="text-body text-text-2" data-testid="manager-not-written">
          {t('managerNotWritten', { name: review.person.name })}
        </p>
      )}
    </div>
  );
}

function ManagerEditor({ review }: { review: ReviewView }) {
  const t = useTranslations('performanceReviews.record');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const { questions, ratingScale } = review.template;
  const [answers, setAnswers] = useState<Record<string, string>>(() => ({
    ...(review.manager?.answers ?? {}),
  }));
  const [rating, setRating] = useState<number | null>(() => review.manager?.rating ?? null);
  const [tried, setTried] = useState(false);
  const [confirm, setConfirm] = useState(false);

  const saveDraft = trpc.performance.reviews.saveManager.useMutation();
  const submit = trpc.performance.reviews.saveManager.useMutation({
    onSuccess: () => {
      setConfirm(false);
      toast({ title: t('submittedToast'), tone: 'positive' });
      void utils.performance.reviews.get.invalidate({ reviewId: review.reviewId });
      void utils.performance.reviews.team.invalidate();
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
  const missing = missingAnswers(questions, 'manager', answers, rating);

  return (
    <div className="flex flex-col gap-5" data-testid="manager-editor">
      <p className="text-callout text-text-2">{t('writeIntro', { name: review.person.name })}</p>
      <QuestionFields
        questions={questions}
        section="manager"
        scale={ratingScale}
        answers={answers}
        rating={rating}
        onAnswer={(key, value) => setAnswers((prev) => ({ ...prev, [key]: value }))}
        onRating={setRating}
        missing={tried ? missing : []}
        testPrefix="manager-answer"
      />
      {autosave.state === 'error' && <Banner tone="negative" title={errorText(autosave.error)} />}
      {submit.isError && <Banner tone="negative" title={errorText(submit.error)} />}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span data-testid="manager-autosave">
          <AutosaveStatus state={autosave.state} />
        </span>
        <Button
          variant="primary"
          loading={submit.isPending}
          onClick={() => {
            setTried(true);
            if (missing.length === 0) setConfirm(true);
          }}
          data-testid="submit-manager"
        >
          {t('submit')}
        </Button>
      </div>
      <p className="text-callout text-text-2">{t('submitHint', { name: review.person.name })}</p>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('confirmTitle')}
        description={t('confirmText', { name: review.person.name })}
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

function CalibrationPanel({ review }: { review: ReviewView }) {
  const t = useTranslations('performanceReviews.record');
  const instant = useInstantDay();
  const scale = review.template.ratingScale;
  const items: TimelineItem[] = [...review.calibrations].reverse().map((c, index) => ({
    id: String(index),
    title:
      c.fromRating === null
        ? t('calibrationSet', { to: ratingText(scale, c.toRating) })
        : t('calibrationMoved', {
            from: ratingText(scale, c.fromRating),
            to: ratingText(scale, c.toRating),
          }),
    time: instant(c.at),
    dateTime: c.at,
    ...(c.byName ? { actor: c.byName } : {}),
    body: t('calibrationReason', { reason: c.reason }),
  }));
  return (
    <div className="flex flex-col gap-4" data-testid="calibration-trail">
      <p className="text-callout text-text-2">{t('calibrationIntro')}</p>
      {review.finalRating !== null && (
        <p className="text-body font-medium">
          {t('ratingNow', { rating: ratingText(scale, review.finalRating) })}
        </p>
      )}
      <Timeline items={items} />
    </div>
  );
}

'use client';

/*
 * TESTIDS: goal-change-page (page root), change-goal (link to the goal), change-requested-by,
 * change-reason, change-fields / change-field (data-field) / change-before / change-after,
 * change-status (data-status), change-decided, change-waiting, change-comment (decision comment
 * field), change-agree, change-send-back, change-decline.
 */

import {
  Banner,
  Button,
  Card,
  DecisionBar,
  Input,
  Page,
  PageHeader,
  PageSkeleton,
  toast,
} from '@solarhr/ui';
import { Check, Undo2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../../trpc/client';
import { loadErrorKind } from '../../../lib/load-error-kind';
import { LoadError } from '../../load-error';
import { useErrorText } from '../hooks';
import { ChangeTable } from './change-table';
import { ChangeStatusBadge, whenText } from './goal-parts';

/**
 * A change to a goal after its cycle's lock date, as the manager decides it (and as the person who
 * asked reads its status): what the goal was, what it would become, why, and who asked. The
 * decision is the approval's: agree, send back or decline, the last two with a comment.
 */
export function GoalChangePage({ changeId }: { changeId: string }) {
  const t = useTranslations('performanceGoals.change');
  const tc = useTranslations('performance.common');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [comment, setComment] = useState('');

  const change = trpc.performance.goals.change.useQuery(
    { id: changeId },
    { retry: false, refetchOnWindowFocus: false },
  );
  const goalId = change.data?.goalId ?? '';
  const goal = trpc.performance.goals.get.useQuery(
    { id: goalId },
    { enabled: goalId !== '', retry: false, refetchOnWindowFocus: false },
  );
  const requestId = change.data?.requestId ?? '';
  const approval = trpc.approvals.request.get.useQuery(
    { id: requestId },
    {
      enabled: requestId !== '' && change.data?.status === 'pending',
      retry: false,
      refetchOnWindowFocus: false,
    },
  );

  const refresh = () => {
    setComment('');
    void utils.performance.goals.change.invalidate({ id: changeId });
    void utils.performance.goals.get.invalidate();
    void utils.performance.goals.list.invalidate();
    void utils.performance.goals.tree.invalidate();
    void utils.approvals.request.get.invalidate();
    void utils.approvals.inbox.counts.invalidate();
  };
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const approve = trpc.approvals.request.approve.useMutation({
    onSuccess: () => {
      toast({ title: t('agreedToast'), tone: 'positive' });
      refresh();
    },
    onError: fail,
  });
  const sendBack = trpc.approvals.request.sendBack.useMutation({
    onSuccess: () => {
      toast({ title: t('sentBackToast'), tone: 'positive' });
      refresh();
    },
    onError: fail,
  });
  const reject = trpc.approvals.request.reject.useMutation({
    onSuccess: () => {
      toast({ title: t('declinedToast'), tone: 'positive' });
      refresh();
    },
    onError: fail,
  });

  if (change.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (!change.data) {
    return (
      <div className="p-6">
        <LoadError query={change} title={errorText(change.error)} />
      </div>
    );
  }
  const c = change.data;
  const unit = goal.data?.goal.unit ?? null;
  const deciding = c.status === 'pending' && (approval.data?.can.decide ?? false);
  const commentReady = comment.trim().length >= 3;

  return (
    <Page className={deciding ? 'pb-32' : undefined}>
      <div data-testid="goal-change-page">
        <PageHeader
          title={t('title')}
          subtitle={c.goalTitle}
          back={{ href: `/staff/performance/goals/${c.goalId}`, label: t('backToGoal') }}
          meta={<ChangeStatusBadge status={c.status} />}
        />
        <div className="flex flex-col gap-6">
          {change.isError && <LoadError query={change} title={errorText(change.error)} />}
          {goal.isError && <LoadError query={goal} title={errorText(goal.error)} />}
          {approval.isError && loadErrorKind(approval.error) === 'failed' && (
            <LoadError query={approval} title={errorText(approval.error)} />
          )}
          <Card padding="md">
            <p className="text-callout text-text-2" data-testid="change-requested-by">
              {t(c.added ? 'addedBy' : 'requestedBy', {
                name: c.requestedByName ?? '—',
                when: whenText(c.createdAt),
              })}
            </p>
            <p className="mt-2 text-callout">
              <Link
                href={`/staff/performance/goals/${c.goalId}`}
                data-testid="change-goal"
                className="text-accent-ink hover:underline focus-visible:outline-2 focus-visible:outline-accent"
              >
                {t('openGoal', { title: c.goalTitle })}
              </Link>
            </p>
          </Card>

          <section className="flex flex-col gap-3" aria-labelledby="change-what">
            <h2 id="change-what" className="text-headline">
              {t('what')}
            </h2>
            <ChangeTable unit={unit} before={c.before} patch={c.patch} />
          </section>

          <Card padding="md">
            <h2 className="text-headline">{t('why')}</h2>
            <p
              className="mt-1 whitespace-pre-wrap break-words text-body"
              data-testid="change-reason"
            >
              {c.reason}
            </p>
          </Card>

          {c.decidedAt && (
            <Card padding="md" data-testid="change-decided">
              <h2 className="text-headline">{t('decision')}</h2>
              <p className="mt-1 text-callout text-text-2">
                {t('decidedOn', { when: whenText(c.decidedAt) })}
              </p>
              {c.decisionComment && (
                <p className="mt-2 whitespace-pre-wrap break-words text-body">
                  {c.decisionComment}
                </p>
              )}
            </Card>
          )}

          {c.status === 'pending' && !deciding && (
            <div data-testid="change-waiting">
              <Banner tone="info" title={t('waiting')}>
                {t('waitingText')}
              </Banner>
            </div>
          )}
        </div>
      </div>
      {deciding && (
        <DecisionBar>
          <div className="flex w-full flex-wrap items-center gap-2">
            <Input
              aria-label={tc('reason')}
              placeholder={t('commentPlaceholder')}
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              boxClassName="min-w-0 basis-full sm:flex-1 sm:basis-0"
              data-testid="change-comment"
            />
            <Button
              variant="primary"
              leading={<Check />}
              loading={approve.isPending}
              data-testid="change-agree"
              onClick={() =>
                approve.mutate({
                  id: requestId,
                  ...(comment.trim() ? { comment: comment.trim() } : {}),
                })
              }
            >
              {t('agree')}
            </Button>
            <Button
              leading={<Undo2 />}
              disabled={!commentReady}
              loading={sendBack.isPending}
              data-testid="change-send-back"
              onClick={() => sendBack.mutate({ id: requestId, comment: comment.trim() })}
            >
              {t('sendBack')}
            </Button>
            <Button
              variant="destructive"
              leading={<X />}
              disabled={!commentReady}
              loading={reject.isPending}
              data-testid="change-decline"
              onClick={() => reject.mutate({ id: requestId, comment: comment.trim() })}
            >
              {t('decline')}
            </Button>
          </div>
        </DecisionBar>
      )}
    </Page>
  );
}

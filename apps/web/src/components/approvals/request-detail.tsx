'use client';

import {
  ApprovalTrail,
  Banner,
  Button,
  Field,
  Skeleton,
  Textarea,
  cn,
  formatDate,
  toast,
} from '@solarhr/ui';
import { ExternalLink } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useHomeErrorText } from '../home/hooks';
import { LoadError } from '../load-error';
import { decidesInline, kindKey, moduleKey, screenFor } from './kinds';
import { FactsBlock } from './facts-block';
import { RequestStatus } from './status';
import { usePlainTitle } from './use-plain-title';

type Mode = 'approve' | 'sendBack' | 'reject' | 'withdraw';

/** The decision stays at the bottom of the drawer, in view, while the facts above it scroll. */
const DECISION_BAR =
  'material sticky bottom-0 z-10 -mx-5 -mb-5 mt-auto flex flex-col gap-3 border-t border-border px-5 py-3';

/**
 * One request in the inbox: what is asked and by whom, the steps and the trail, and the decision.
 * A kind that the module decides on its own screen shows the trail and a link there; the generic
 * buttons never appear for it. A request the person made says so: someone else decides.
 */
export function RequestDetail({
  requestId,
  delegatedBy,
  onDone,
}: {
  requestId: string;
  delegatedBy?: string | null;
  onDone: () => void;
}) {
  const t = useTranslations('home.inbox.detail');
  const tk = useTranslations('home.inbox.kinds');
  const tm = useTranslations('home.inbox.modules');
  const tt = useTranslations('home.inbox.trail');
  const errorText = useHomeErrorText();
  const plain = usePlainTitle();
  const utils = trpc.useUtils();
  const detail = trpc.home.inbox.detail.useQuery({ id: requestId }, { retry: false });
  const [comment, setComment] = useState('');
  const [mode, setMode] = useState<Mode | null>(null);

  const finished = (message: string) => {
    toast({ tone: 'positive', title: message });
    setComment('');
    setMode(null);
    void utils.approvals.invalidate();
    void utils.home.invalidate();
    onDone();
  };
  const failed = (error: unknown) => toast({ tone: 'negative', title: errorText(error) });
  const approve = trpc.approvals.request.approve.useMutation({
    onSuccess: () => finished(t('approved')),
    onError: failed,
  });
  const reject = trpc.approvals.request.reject.useMutation({
    onSuccess: () => finished(t('rejected')),
    onError: failed,
  });
  const sendBack = trpc.approvals.request.sendBack.useMutation({
    onSuccess: () => finished(t('sentBack')),
    onError: failed,
  });
  const withdraw = trpc.approvals.request.withdraw.useMutation({
    onSuccess: () => finished(t('withdrawn')),
    onError: failed,
  });

  if (detail.isLoading) return <Skeleton className="h-56" rounded="card" />;
  if (detail.isLoadingError || !detail.data) {
    return (
      <LoadError query={detail} title={t('loadFailed')}>
        {errorText(detail.error)}
      </LoadError>
    );
  }
  const { request, steps, assignments, trail, can, facts, noOtherApprover } = detail.data;
  const type = request.entityType;
  const moduleId = moduleKey(type);
  const screen = screenFor(type, request.entityId);
  const moduleName = moduleId ? tm(moduleId as never) : null;
  const round = Math.max(...steps.map((s) => s.round), 1);
  const current = steps.filter((s) => s.round === round && s.status !== 'skipped');
  const stateOf = (status: string) =>
    status === 'approved'
      ? 'approved'
      : status === 'rejected' || status === 'sent_back'
        ? 'rejected'
        : status === 'active'
          ? 'pending'
          : 'waiting';
  const activeStep = current.find((s) => s.status === 'active');
  const open = request.status === 'pending';
  const lastComment = [...trail].reverse().find((item) => item.comment);
  const busy = approve.isPending || reject.isPending || sendBack.isPending || withdraw.isPending;
  const onBehalfOf = can.onBehalfOf[0];

  const submit = () => {
    const text = comment.trim();
    if (mode === 'approve') {
      approve.mutate({
        id: requestId,
        ...(text ? { comment: text } : {}),
        ...(onBehalfOf ? { onBehalfOf } : {}),
      });
    } else if (mode === 'reject' && text) {
      reject.mutate({ id: requestId, comment: text, ...(onBehalfOf ? { onBehalfOf } : {}) });
    } else if (mode === 'sendBack' && text) {
      sendBack.mutate({ id: requestId, comment: text, ...(onBehalfOf ? { onBehalfOf } : {}) });
    } else if (mode === 'withdraw') {
      withdraw.mutate({ id: requestId, ...(text ? { comment: text } : {}) });
    }
  };
  const needsComment = mode === 'reject' || mode === 'sendBack';

  return (
    <div className="flex min-h-full flex-col gap-5" data-testid="request-detail">
      {/* A refresh that failed keeps the request on screen, with the error above it. */}
      {detail.isError && (
        <LoadError query={detail} title={t('loadFailed')}>
          {errorText(detail.error)}
        </LoadError>
      )}
      <div className="flex flex-col gap-1">
        <h3 className="text-title-2">{plain(request.title)}</h3>
        <p className="text-callout text-text-2">
          {tk(`${kindKey(type)}.name` as never)}
          {' · '}
          {t('askedBy', {
            name: request.makerName ?? t('someone'),
            date: formatDate(request.submittedOn, 'en-IN', 'medium'),
          })}
        </p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <RequestStatus
            // A request HR closed by hand was not taken back by its maker, and says so.
            status={trail.some((item) => item.closedByHr) ? 'closed_by_hr' : request.status}
            stepName={activeStep?.name ?? null}
            className="max-w-full"
          />
          {delegatedBy && (
            <span className="text-callout text-text-2">
              {t('delegatedBy', { name: delegatedBy })}
            </span>
          )}
        </div>
      </div>

      {decidesInline(type) && <FactsBlock facts={facts} />}

      <section className="border-t border-border pt-4">
        <h3 className="mb-3 text-headline">{t('stepsTitle')}</h3>
        <ApprovalTrail
          label={t('stepsTitle')}
          steps={current.map((step) => {
            const names = assignments
              .filter((a) => a.requestStepId === step.id)
              .map((a) => a.approverName)
              .filter(Boolean);
            const state = stateOf(step.status);
            return {
              id: step.id,
              approver: names.length > 0 ? names.join(', ') : t('nobody'),
              role: step.name.startsWith('approvals.') ? t('fallbackStep') : step.name,
              state,
              stateLabel: t(`step.${state}`),
              ...(step.completedOn ? { time: formatDate(step.completedOn) } : {}),
            };
          })}
        />
      </section>

      {trail.length > 0 && (
        <section className="border-t border-border pt-4">
          <h3 className="mb-1 text-headline">{t('trailTitle')}</h3>
          <ol className="divide-y divide-border" data-testid="request-trail">
            {trail.map((item) => (
              <li key={item.seq} className="py-2 text-callout">
                {SYSTEM_ACTIONS.has(item.action) ? (
                  <span className="text-text-2">
                    {tt(`system.${item.action}` as never)}
                    {' · '}
                    {formatDate(item.occurredOn, 'en-IN', 'short')}
                  </span>
                ) : item.closedByHr ? (
                  <>
                    <span className="font-medium">{tt('closed_by_hr')}</span>{' '}
                    <span className="text-text-2">
                      · {formatDate(item.occurredOn, 'en-IN', 'short')}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="font-medium">
                      {item.actorName ?? t('system')}
                      {item.onBehalfOfName
                        ? ` ${t('onBehalf', { name: item.onBehalfOfName })}`
                        : ''}
                    </span>{' '}
                    <span className="text-text-2">
                      {tt((item.action in ACTIONS ? item.action : 'other') as never)}
                      {' · '}
                      {formatDate(item.occurredOn, 'en-IN', 'short')}
                    </span>
                  </>
                )}
                {item.comment && <p className="mt-1 text-body">{item.comment}</p>}
              </li>
            ))}
          </ol>
        </section>
      )}

      {request.status === 'sent_back' && lastComment?.comment && (
        <Banner tone="warning" title={t('sentBackTitle')}>
          {lastComment.comment}
        </Banner>
      )}

      {open && noOtherApprover && (
        <div data-testid="no-other-approver">
          <Banner tone="warning" title={t('noOtherApproverTitle')}>
            {t('noOtherApproverBody')}
          </Banner>
        </div>
      )}

      {open && can.withdraw && !can.decide && (
        <p className="text-callout text-text-2" data-testid="maker-cannot-approve">
          {t('makerCannotApprove')}
        </p>
      )}
      {open && !can.decide && !can.withdraw && (
        <p className="text-callout text-text-2">{t('waiting')}</p>
      )}

      {open && can.decide && !decidesInline(type) && (
        <Banner tone="info" title={t('decideInTitle', { module: moduleName ?? t('itsOwnScreen') })}>
          {t('decideInBody')}
        </Banner>
      )}

      {screen && (
        <Button
          asChild
          variant={open && can.decide && !decidesInline(type) ? 'primary' : 'secondary'}
          className="self-start"
          trailing={<ExternalLink />}
        >
          <Link href={screen} data-testid="open-in-module">
            {moduleName ? t('openIn', { module: moduleName }) : t('openScreen')}
          </Link>
        </Button>
      )}

      {open && can.decide && decidesInline(type) && (
        <div className={DECISION_BAR}>
          {mode === null ? null : (
            <Field
              label={needsComment ? t('commentRequired') : t('comment')}
              {...(needsComment ? {} : { optionalLabel: t('optional') })}
            >
              <Textarea
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                rows={3}
                autoFocus
                data-testid="decision-comment"
              />
            </Field>
          )}
          {mode === null ? (
            <>
              <Field label={t('comment')} optionalLabel={t('optional')}>
                <Textarea
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  rows={2}
                  data-testid="decision-comment"
                />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="primary"
                  loading={approve.isPending}
                  disabled={busy}
                  data-testid="decision-approve"
                  onClick={() =>
                    approve.mutate({
                      id: requestId,
                      ...(comment.trim() ? { comment: comment.trim() } : {}),
                      ...(onBehalfOf ? { onBehalfOf } : {}),
                    })
                  }
                >
                  {t('approve')}
                </Button>
                <Button
                  disabled={busy}
                  data-testid="decision-send-back"
                  onClick={() => setMode('sendBack')}
                >
                  {t('sendBack')}
                </Button>
                <Button
                  variant="destructive-quiet"
                  disabled={busy}
                  data-testid="decision-reject"
                  onClick={() => setMode('reject')}
                >
                  {t('reject')}
                </Button>
              </div>
            </>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy} onClick={() => setMode(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant={mode === 'reject' ? 'destructive' : 'primary'}
                loading={busy}
                disabled={needsComment && comment.trim().length === 0}
                data-testid="decision-confirm"
                onClick={submit}
              >
                {mode === 'reject' ? t('reject') : t('sendBack')}
              </Button>
            </div>
          )}
        </div>
      )}

      {open && can.withdraw && (
        <div
          className={cn(
            !(can.decide && decidesInline(type)) && DECISION_BAR,
            'flex flex-col gap-3',
          )}
        >
          {mode === 'withdraw' ? (
            <>
              <Field label={t('comment')} optionalLabel={t('optional')}>
                <Textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={2} />
              </Field>
              <div className="flex gap-2">
                <Button onClick={() => setMode(null)}>{t('cancel')}</Button>
                <Button variant="destructive" loading={withdraw.isPending} onClick={submit}>
                  {t('takeBack')}
                </Button>
              </div>
            </>
          ) : (
            <Button
              className="self-start"
              onClick={() => setMode('withdraw')}
              data-testid="take-back"
            >
              {t('takeBack')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** Things the engine does by itself: shown as the system, never as a person. */
const SYSTEM_ACTIONS = new Set(['step_skipped', 'step_unassigned', 'remind', 'escalate']);

const ACTIONS: Record<string, true> = {
  submit: true,
  resubmit: true,
  approve: true,
  reject: true,
  send_back: true,
  withdraw: true,
  reassign: true,
  remind: true,
  escalate: true,
  step_skipped: true,
  step_unassigned: true,
};

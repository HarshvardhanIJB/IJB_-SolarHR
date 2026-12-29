'use client';

import {
  ApprovalTrail,
  Button,
  Card,
  CardHeader,
  Dialog,
  DialogContent,
  Field,
  Skeleton,
  Textarea,
  formatDate,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useHiringErrorText } from './hooks';

type Decision = 'reject' | 'sendBack';

/** The approval trail of a requisition: who has to decide at each step, and who did. */
/** Words a record other than a requisition says for itself (the default is the requisition's). */
export interface ApprovalTexts {
  makerCannotApprove?: string;
  rejectTitle?: string;
  rejectBody?: string;
  sendBackTitle?: string;
  sendBackBody?: string;
}

export function ApprovalCard({ requestId, texts }: { requestId: string; texts?: ApprovalTexts }) {
  const t = useTranslations('hiring.approval');
  const errorText = useHiringErrorText();
  const detail = trpc.approvals.request.get.useQuery({ id: requestId }, { retry: false });
  if (detail.isLoading) return <Skeleton className="h-40" rounded="card" />;
  if (detail.isLoadingError || !detail.data) {
    return (
      <LoadError query={detail} title={t('loadFailed')}>
        {errorText(detail.error)}
      </LoadError>
    );
  }
  const { request, steps, assignments, trail, can } = detail.data;
  const round = Math.max(...steps.map((s) => s.round), 1);
  const current = steps.filter((s) => s.round === round);
  const stateOf = (status: string) =>
    status === 'approved'
      ? 'approved'
      : status === 'rejected' || status === 'sent_back'
        ? 'rejected'
        : status === 'active'
          ? 'pending'
          : 'waiting';
  const last = [...trail].reverse().find((item) => item.comment);
  const open = request.status === 'pending';
  return (
    <Card data-testid="requisition-approval">
      <CardHeader title={t('title')} subtitle={t(`status.${request.status}`)} />
      {/* A refresh that failed keeps the approval on screen, with the error above it. */}
      {detail.isError && (
        <div className="mb-4">
          <LoadError query={detail} title={t('loadFailed')}>
            {errorText(detail.error)}
          </LoadError>
        </div>
      )}
      <ApprovalTrail
        label={t('title')}
        steps={current
          .filter((step) => step.status !== 'skipped')
          .map((step) => {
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
              ...(step.completedAt ? { time: formatDate(String(step.completedAt)) } : {}),
            };
          })}
      />
      {last?.comment && (
        <p className="mt-3 rounded-control bg-surface-2 px-3 py-2 text-callout">{last.comment}</p>
      )}
      {open && !can.decide && !can.withdraw && (
        <p className="mt-3 text-callout text-text-2">{t('waiting')}</p>
      )}
      {open && can.withdraw && !can.decide && (
        <p className="mt-3 text-callout text-text-2" data-testid="maker-cannot-approve">
          {texts?.makerCannotApprove ?? t('makerCannotApprove')}
        </p>
      )}
    </Card>
  );
}

/**
 * The decision for the person whose turn it is (pinned at the bottom of the record): approve,
 * send back for changes (comment required) or reject. Renders nothing for anyone else.
 */
export function ApprovalDecisionBar({
  requestId,
  onDecided,
  texts,
  approveBlocked,
}: {
  requestId: string;
  onDecided: () => void;
  texts?: ApprovalTexts;
  /** What the approver must do first, in words; Approve stays off until then. */
  approveBlocked?: string | undefined;
}) {
  const t = useTranslations('hiring.approval');
  const errorText = useHiringErrorText();
  const utils = trpc.useUtils();
  const detail = trpc.approvals.request.get.useQuery({ id: requestId }, { retry: false });
  const [dialog, setDialog] = useState<Decision | null>(null);
  const [comment, setComment] = useState('');

  const done = () => {
    void utils.approvals.invalidate();
    void utils.hiring.invalidate();
    onDecided();
  };
  const onError = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const approve = trpc.approvals.request.approve.useMutation({
    onSuccess: () => {
      toast({ title: t('approved'), tone: 'positive' });
      done();
    },
    onError,
  });
  const reject = trpc.approvals.request.reject.useMutation({
    onSuccess: () => {
      setDialog(null);
      toast({ title: t('rejected') });
      done();
    },
    onError,
  });
  const sendBack = trpc.approvals.request.sendBack.useMutation({
    onSuccess: () => {
      setDialog(null);
      toast({ title: t('sentBack') });
      done();
    },
    onError,
  });
  if (!detail.data?.can.decide || detail.data.request.status !== 'pending') return null;
  return (
    <>
      {approveBlocked ? (
        <span className="mr-auto text-callout text-text-2" role="status">
          {approveBlocked}
        </span>
      ) : (
        <span className="mr-auto hidden text-callout text-text-2 sm:inline">{t('yourTurn')}</span>
      )}
      <Button onClick={() => setDialog('sendBack')}>{t('sendBack')}</Button>
      <Button variant="destructive-quiet" onClick={() => setDialog('reject')}>
        {t('reject')}
      </Button>
      <Button
        variant="primary"
        loading={approve.isPending}
        disabled={Boolean(approveBlocked)}
        onClick={() => approve.mutate({ id: requestId })}
      >
        {t('approve')}
      </Button>
      <Dialog open={dialog !== null} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent
          title={
            dialog === 'reject'
              ? (texts?.rejectTitle ?? t('rejectTitle'))
              : (texts?.sendBackTitle ?? t('sendBackTitle'))
          }
          description={
            dialog === 'reject'
              ? (texts?.rejectBody ?? t('rejectBody'))
              : (texts?.sendBackBody ?? t('sendBackBody'))
          }
          size="sm"
          footer={
            <>
              <Button onClick={() => setDialog(null)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                loading={reject.isPending || sendBack.isPending}
                disabled={dialog === 'sendBack' && comment.trim().length === 0}
                onClick={() => {
                  const input = { id: requestId, comment: comment.trim() };
                  if (dialog === 'reject') reject.mutate(input);
                  else sendBack.mutate(input);
                }}
              >
                {dialog === 'reject' ? t('reject') : t('sendBack')}
              </Button>
            </>
          }
        >
          <Field
            label={t('comment')}
            {...(dialog === 'reject' ? { optionalLabel: t('optional') } : {})}
          >
            <Textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={3} />
          </Field>
        </DialogContent>
      </Dialog>
    </>
  );
}

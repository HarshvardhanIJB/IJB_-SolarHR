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
import { useErrorText } from './hooks';

type Decision = 'reject' | 'sendBack';

/**
 * The approval of one request: its steps, who has to act, and the decision buttons for the person
 * whose turn it is. The maker sees why they cannot approve their own change.
 */
export function ApprovalPanel({
  requestId,
  onDecided,
  allowSendBack = true,
  rejectNeedsReason = false,
}: {
  requestId: string;
  /** Called after any decision, withdraw included (reload the record). */
  onDecided?: () => void;
  /** False where a change cannot be sent back (the second person rejects with a reason instead). */
  allowSendBack?: boolean;
  /** True where a rejection must say why. */
  rejectNeedsReason?: boolean;
}) {
  const t = useTranslations('org.approval');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const detail = trpc.approvals.request.get.useQuery({ id: requestId }, { retry: false });
  const [dialog, setDialog] = useState<Decision | null>(null);
  const [comment, setComment] = useState('');

  const done = () => {
    void utils.approvals.request.get.invalidate({ id: requestId });
    void utils.org.invalidate();
    onDecided?.();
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
  const withdraw = trpc.approvals.request.withdraw.useMutation({
    onSuccess: () => {
      toast({ title: t('withdrawn') });
      done();
    },
    onError,
  });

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
  // A step whose condition this request does not meet will never be asked of anyone: not listed.
  const current = steps.filter((s) => s.round === round && s.status !== 'skipped');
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
    <Card>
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
        <p className="mt-3 text-callout text-text-2">{t('makerCannotApprove')}</p>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {can.decide && open && (
          <>
            <Button
              variant="primary"
              loading={approve.isPending}
              onClick={() => approve.mutate({ id: requestId })}
            >
              {t('approve')}
            </Button>
            {allowSendBack && (
              <Button onClick={() => setDialog('sendBack')}>{t('sendBack')}</Button>
            )}
            <Button variant="destructive-quiet" onClick={() => setDialog('reject')}>
              {t('reject')}
            </Button>
          </>
        )}
        {can.withdraw && (
          <Button loading={withdraw.isPending} onClick={() => withdraw.mutate({ id: requestId })}>
            {t('withdraw')}
          </Button>
        )}
      </div>
      <Dialog open={dialog !== null} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent
          title={dialog === 'reject' ? t('rejectTitle') : t('sendBackTitle')}
          description={dialog === 'reject' ? t('rejectBody') : t('sendBackBody')}
          size="sm"
          footer={
            <>
              <Button onClick={() => setDialog(null)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                loading={reject.isPending || sendBack.isPending}
                disabled={
                  (dialog === 'sendBack' || (dialog === 'reject' && rejectNeedsReason)) &&
                  comment.trim().length === 0
                }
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
            {...(dialog === 'reject' && !rejectNeedsReason ? { optionalLabel: t('optional') } : {})}
          >
            <Textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={3} />
          </Field>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

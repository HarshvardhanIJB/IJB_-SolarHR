'use client';

import { Button, toast } from '@solarhr/ui';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { ReasonDialog } from '../joining/reason-dialog';
import { useFail, useNs } from './shared';

/**
 * Approve, reject or send back the request about one record, shown only when it waits for the
 * signed-in person (their own inbox says so; the server decides again on the action).
 */
export function ApprovalActions({
  entityType,
  entityId,
  sendBack = false,
  onApprove,
  approving = false,
}: {
  entityType: string;
  /** The module's record the approval is about. */
  entityId: string;
  sendBack?: boolean;
  /** A module's own approve, when approving may have to turn into something else. */
  onApprove?: () => void;
  approving?: boolean;
}) {
  const t = useNs('records.decide');
  const fail = useFail();
  const utils = trpc.useUtils();
  const inbox = trpc.approvals.inbox.list.useQuery({ entityType }, { retry: false });
  const approve = trpc.approvals.request.approve.useMutation();
  const reject = trpc.approvals.request.reject.useMutation();
  const back = trpc.approvals.request.sendBack.useMutation();
  const [asking, setAsking] = useState<'reject' | 'sendBack' | null>(null);
  const item = (inbox.data ?? []).find((i) => i.entityId === entityId);
  if (!item) return null;
  const done = () => {
    setAsking(null);
    toast({ title: t('decided'), tone: 'positive' });
    void utils.invalidate();
  };
  return (
    <>
      <Button
        variant="primary"
        loading={approve.isPending || approving}
        onClick={() =>
          onApprove
            ? onApprove()
            : approve.mutate({ id: item.requestId }, { onSuccess: done, onError: fail })
        }
        data-testid="approve"
      >
        {t('approve')}
      </Button>
      <Button onClick={() => setAsking('reject')} data-testid="reject">
        {t('reject')}
      </Button>
      {sendBack && <Button onClick={() => setAsking('sendBack')}>{t('sendBack')}</Button>}
      <ReasonDialog
        open={asking !== null}
        onOpenChange={(o) => !o && setAsking(null)}
        title={asking === 'sendBack' ? t('sendBackTitle') : t('rejectTitle')}
        label={t('comment')}
        confirm={asking === 'sendBack' ? t('sendBack') : t('reject')}
        loading={reject.isPending || back.isPending}
        onConfirm={(comment) =>
          (asking === 'sendBack' ? back : reject).mutate(
            { id: item.requestId, comment },
            { onSuccess: done, onError: fail },
          )
        }
      />
    </>
  );
}

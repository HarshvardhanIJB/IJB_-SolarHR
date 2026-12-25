'use client';

import {
  Banner,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  Field,
  Textarea,
  toast,
} from '@solarhr/ui';
import { Check, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useErrorText } from './hooks';

/** The approval requests of one entity type that the signed-in user may decide (their inbox). */
export function useDecidable(entityType: string): Set<string> {
  const inbox = trpc.approvals.inbox.list.useQuery(
    { entityType },
    { retry: false, staleTime: 5_000 },
  );
  return new Set((inbox.data ?? []).map((item) => item.requestId));
}

/** The requests the user may decide among the four routes a leave request can take. */
export function useDecidableRequests(): Set<string> {
  const plain = useDecidable('leave.request');
  const two = useDecidable('leave.request_two_step');
  const override = useDecidable('leave.override');
  const overrideTwo = useDecidable('leave.override_two_step');
  return new Set([...plain, ...two, ...override, ...overrideTwo]);
}

/** Approve and reject for one approval request. The engine refuses the maker; the buttons show only for deciders. */
export function DecisionButtons({
  requestId,
  subject,
  onDone,
}: {
  requestId: string;
  /** Names the record for assistive technology: "Approve Sameer, 9 to 12 Nov". */
  subject: string;
  onDone: () => void;
}) {
  const t = useTranslations('leave.decision');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const approve = trpc.approvals.request.approve.useMutation();
  const reject = trpc.approvals.request.reject.useMutation();
  const [rejecting, setRejecting] = useState(false);
  const [comment, setComment] = useState('');
  const [failure, setFailure] = useState<string | null>(null);

  const refresh = async () => {
    await Promise.all([
      utils.approvals.inbox.invalidate(),
      utils.leave.invalidate(),
      utils.attendance.invalidate(),
    ]);
    onDone();
  };

  return (
    <span className="inline-flex items-center gap-2">
      <Button
        size="sm"
        variant="primary"
        leading={<Check />}
        loading={approve.isPending}
        aria-label={t('approveFor', { subject })}
        onClick={async () => {
          try {
            await approve.mutateAsync({ id: requestId });
            toast({ tone: 'positive', title: t('approved') });
            await refresh();
          } catch (error) {
            toast({ tone: 'negative', title: errorText(error) });
          }
        }}
      >
        {t('approve')}
      </Button>
      <Button
        size="sm"
        leading={<X />}
        aria-label={t('rejectFor', { subject })}
        onClick={() => setRejecting(true)}
      >
        {t('reject')}
      </Button>
      <Dialog open={rejecting} onOpenChange={setRejecting}>
        <DialogContent
          title={t('rejectTitle')}
          description={t('rejectBody')}
          size="sm"
          footer={
            <>
              <DialogClose asChild>
                <Button>{t('cancel')}</Button>
              </DialogClose>
              <Button
                variant="destructive"
                loading={reject.isPending}
                disabled={comment.trim().length === 0}
                onClick={async () => {
                  setFailure(null);
                  try {
                    await reject.mutateAsync({ id: requestId, comment: comment.trim() });
                    toast({ tone: 'positive', title: t('rejected') });
                    setRejecting(false);
                    await refresh();
                  } catch (error) {
                    setFailure(errorText(error));
                  }
                }}
              >
                {t('rejectConfirm')}
              </Button>
            </>
          }
        >
          {failure && <Banner tone="negative" title={failure} />}
          <Field label={t('comment')} required>
            <Textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              rows={3}
              maxLength={500}
            />
          </Field>
        </DialogContent>
      </Dialog>
    </span>
  );
}

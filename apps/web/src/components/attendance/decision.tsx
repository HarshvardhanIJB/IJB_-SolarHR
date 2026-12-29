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

/** Approve and reject for one request. The engine refuses the maker; the buttons show only for deciders. */
export function DecisionButtons({
  requestId,
  subject,
  onDone,
  onRefused,
}: {
  requestId: string;
  /** Names the record for assistive technology: "Approve Sameer, 18 Nov". */
  subject: string;
  onDone: () => void;
  /** The approval was refused: a screen may show what stands now. */
  onRefused?: () => void;
}) {
  const t = useTranslations('attendance.decision');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const approve = trpc.approvals.request.approve.useMutation();
  const reject = trpc.approvals.request.reject.useMutation();
  const [rejecting, setRejecting] = useState(false);
  const [comment, setComment] = useState('');
  const [failure, setFailure] = useState<string | null>(null);

  const refresh = async () => {
    await Promise.all([utils.approvals.inbox.invalidate(), utils.attendance.invalidate()]);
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
            onRefused?.();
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
          description={subject}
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
                    setRejecting(false);
                    toast({ title: t('rejected') });
                    await refresh();
                  } catch (error) {
                    setFailure(errorText(error));
                  }
                }}
              >
                {t('reject')}
              </Button>
            </>
          }
        >
          {failure && <Banner tone="negative" title={failure} />}
          <Field label={t('reason')} required>
            <Textarea rows={3} value={comment} onChange={(e) => setComment(e.target.value)} />
          </Field>
        </DialogContent>
      </Dialog>
    </span>
  );
}

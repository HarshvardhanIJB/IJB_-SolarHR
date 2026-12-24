'use client';

import { Button, Dialog, DialogContent, Field, Textarea, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useOpeningError } from './hooks';

/** "There was no earlier pay this year" for the chosen people, with a reason, sent for approval. */
export function StatementDialog({
  personIds,
  onClose,
  onSent,
}: {
  /** Null: closed. */
  personIds: string[] | null;
  onClose: () => void;
  onSent?: () => void;
}) {
  const t = useTranslations('openingPay.list');
  const fail = useOpeningError();
  const utils = trpc.useUtils();
  const [reason, setReason] = useState('');
  const state = trpc.openingPay.noEarlierPay.useMutation({
    onSuccess: async () => {
      toast({ title: t('sent'), tone: 'positive' });
      setReason('');
      onSent?.();
      onClose();
      await utils.openingPay.invalidate();
    },
    onError: (error) => toast({ title: fail(error), tone: 'negative' }),
  });
  return (
    <Dialog open={personIds !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('statementTitle')}
        description={t('statementBody', { count: personIds?.length ?? 0 })}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={state.isPending}
              disabled={reason.trim().length < 5}
              onClick={() => state.mutate({ personIds: personIds!, reason: reason.trim() })}
            >
              {t('send')}
            </Button>
          </>
        }
      >
        <Field label={t('reason')}>
          <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </DialogContent>
    </Dialog>
  );
}

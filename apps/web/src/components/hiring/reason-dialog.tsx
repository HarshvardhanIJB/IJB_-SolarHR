'use client';

import { Button, Dialog, DialogContent, Field, Textarea } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

/** Asks for the reason behind an action that ends something (cancel, close). */
export function ReasonDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  destructive,
  pending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  pending?: boolean;
  onConfirm: (reason: string) => void;
}) {
  const t = useTranslations('hiring.common');
  const [reason, setReason] = useState('');
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setReason('');
      }}
    >
      <DialogContent
        title={title}
        description={description}
        size="sm"
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button
              variant={destructive ? 'destructive' : 'primary'}
              loading={pending ?? false}
              disabled={reason.trim().length < 3}
              onClick={() => onConfirm(reason.trim())}
            >
              {confirmLabel}
            </Button>
          </>
        }
      >
        <Field label={t('reason')} required>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} />
        </Field>
      </DialogContent>
    </Dialog>
  );
}

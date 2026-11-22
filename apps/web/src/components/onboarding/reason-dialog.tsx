'use client';

import { Button, Dialog, DialogContent, Field, Textarea } from '@solarhr/ui';
import { useState } from 'react';

/** The same dialog as the offers one, with the focus on the reason field so it can be typed at once (keyboard use of the desk).
 * Asks for a written reason (at least `min` characters) before an action that cannot be taken back lightly. */
export function ReasonDialog({
  open,
  onOpenChange,
  title,
  description,
  label,
  confirmLabel,
  cancelLabel,
  min = 10,
  destructive,
  pending,
  onConfirm,
  testId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  label: string;
  confirmLabel: string;
  cancelLabel: string;
  min?: number;
  destructive?: boolean;
  pending?: boolean;
  onConfirm: (reason: string) => void;
  testId?: string;
}) {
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
        {...(description ? { description } : {})}
        size="sm"
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{cancelLabel}</Button>
            <Button
              variant={destructive ? 'destructive' : 'primary'}
              loading={pending ?? false}
              disabled={reason.trim().length < min}
              onClick={() => onConfirm(reason.trim())}
              data-testid={testId ? `${testId}-confirm` : undefined}
            >
              {confirmLabel}
            </Button>
          </>
        }
      >
        <Field label={label} required>
          <Textarea
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            maxLength={300}
            data-testid={testId ? `${testId}-reason` : undefined}
          />
        </Field>
      </DialogContent>
    </Dialog>
  );
}

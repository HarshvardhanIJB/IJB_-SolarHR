'use client';

import { Button, Dialog, DialogContent, Field, Textarea } from '@solarhr/ui';
import { useState, type ReactNode } from 'react';

/**
 * The fewest characters the server takes for a written reason: most actions ask for `REASON_MIN`, the
 * hiring and exit ones that pass `SHORT_REASON_MIN` for less. A caller passes another `min` only where
 * its server asks for more, or where the field is not a reason at all.
 */
export const REASON_MIN = 5;
export const SHORT_REASON_MIN = 3;

/** Asks for a written reason or note before an action that needs one. */
export function ReasonDialog({
  open,
  onOpenChange,
  title,
  description,
  label,
  confirmLabel,
  cancelLabel,
  min = REASON_MIN,
  maxLength,
  optionalLabel,
  destructive,
  pending,
  extra,
  onConfirm,
  testId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string | undefined;
  label: string;
  confirmLabel: string;
  cancelLabel: string;
  min?: number | undefined;
  maxLength?: number | undefined;
  /** Given when the text may be left out; it is shown beside the label. */
  optionalLabel?: string | undefined;
  destructive?: boolean | undefined;
  pending?: boolean | undefined;
  extra?: ReactNode;
  onConfirm: (reason: string) => void;
  testId?: string | undefined;
}) {
  const [reason, setReason] = useState('');
  const optional = optionalLabel !== undefined;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setReason('');
        onOpenChange(next);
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
              disabled={!optional && reason.trim().length < min}
              onClick={() => onConfirm(reason.trim())}
              data-testid={testId ? `${testId}-confirm` : undefined}
            >
              {confirmLabel}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {extra}
          <Field
            label={label}
            {...(optionalLabel === undefined ? { required: true } : { optionalLabel })}
          >
            <Textarea
              // With something to fill in above it, the focus starts there instead.
              autoFocus={!extra}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={maxLength}
              data-testid={testId ? `${testId}-reason` : undefined}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

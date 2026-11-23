'use client';

import { Button, Dialog, DialogContent, Field, Textarea } from '@solarhr/ui';
import { useState, type ReactNode } from 'react';
import { useT } from './hooks';

/** Asks for a few words (a reason or a note) before an action that needs one. */
export function ReasonDialog({
  open,
  onOpenChange,
  title,
  description,
  label,
  confirm,
  minLength = 5,
  optional = false,
  loading = false,
  destructive = false,
  extra,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  label: string;
  confirm: string;
  minLength?: number;
  optional?: boolean;
  loading?: boolean;
  destructive?: boolean;
  extra?: ReactNode;
  onConfirm: (text: string) => void;
}) {
  const t = useT('dialog');
  const [text, setText] = useState('');
  const valid = optional || text.trim().length >= minLength;
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) setText('');
        onOpenChange(o);
      }}
    >
      <DialogContent
        title={title}
        {...(description ? { description } : {})}
        size="sm"
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button
              variant={destructive ? 'destructive' : 'primary'}
              loading={loading}
              disabled={!valid}
              onClick={() => onConfirm(text.trim())}
            >
              {confirm}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {extra}
          <Field label={label} {...(optional ? { optionalLabel: t('optional') } : {})}>
            <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
